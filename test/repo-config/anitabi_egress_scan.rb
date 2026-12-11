# frozen_string_literal: true
# Source scan for `test/repo-config/anitabi-egress-ceiling.test.rb`:
# parses TypeScript function bodies in `workers/catalog/src/ingest/sources.ts`,
# derives the scheduled per-work egress request cost across `ingest-bangumi.ts`
# and `run-ingest.ts`, and enforces the single choke-point invariant over
# `workers/catalog/src/ingest/` and `workers/catalog/src/scheduled/`.
require_relative "anitabi_egress_schedule"

module AnitabiEgressCeiling
  SOURCES = "workers/catalog/src/ingest/sources.ts"
  EGRESS_CLIENT = "workers/catalog/src/ingest/anitabi-egress.ts"

  CHOKEPOINT_DIRS = %w[workers/catalog/src/ingest workers/catalog/src/scheduled].freeze
  SCHEDULED_INGEST_PATHS = %w[
    workers/catalog/src/ingest/ingest-bangumi.ts
    workers/catalog/src/ingest/run-ingest.ts
  ].freeze
  KNOWN_ANITABI_FETCHERS = %w[fetchAnitabiPoints fetchAnitabiLite].freeze

  # Minimal comment-aware TypeScript scanner for function bodies and call counts.
  module TypeScriptSource
    TOKEN = %r{"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/}m

    module_function

    def strip_comments(source)
      source.gsub(TOKEN) { |match| match.start_with?("//", "/*") ? match.gsub(/[^\n]/, " ") : match }
    end

    def functions(code)
      found = {}
      offset = 0
      while (match = code.match(/^[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/, offset))
        paren_close = skip_balanced(code, match.end(0) - 1, "(", ")")
        body_open = find_body_open(code, paren_close + 1)
        body_close = skip_balanced(code, body_open, "{", "}")
        exported = code[match.begin(0)...match.end(0)].lstrip.start_with?("export")
        found[match[1]] = { exported: exported, body: code[(body_open + 1)...body_close] }
        offset = body_close + 1
      end
      found
    end

    def find_body_open(code, index)
      depth = 0
      while index < code.length
        index = skip_string(code, index) if %w[" ' `].include?(code[index])
        char = code[index]
        return index if char == "{" && depth.zero?

        depth += 1 if char == "<" || char == "(" || char == "["
        depth -= 1 if (char == ">" && code[index - 1] != "=") || char == ")" || char == "]"
        index += 1
      end
      raise Error, "unterminated TypeScript function signature"
    end

    def skip_balanced(code, index, open_char, close_char)
      depth = 0
      while index < code.length
        index = skip_string(code, index) if %w[" ' `].include?(code[index])
        depth += 1 if code[index] == open_char
        depth -= 1 if code[index] == close_char
        return index if depth.zero?

        index += 1
      end
      raise Error, "unbalanced #{open_char}#{close_char} in TypeScript source"
    end

    def skip_string(code, index)
      quote = code[index]
      index += 1
      while index < code.length
        if code[index] == "\\"
          index += 2
          next
        end
        return index if code[index] == quote

        index += 1
      end
      raise Error, "unterminated string literal in TypeScript source"
    end

    def call_count(code, identifier)
      code.scan(/(?<![A-Za-z0-9_$.])#{Regexp.escape(identifier)}\s*\(/).length
    end
  end

  # Scans `sources.ts`, `ingest-bangumi.ts`, `run-ingest.ts`, and every file
  # under `ingest/` + `scheduled/` to derive `requests_per_work` and enforce the
  # single-choke-point invariant on `sources.ts`.
  class IngestEgressScan
    def initialize(root)
      @root = root
    end

    def chokepoint_violations
      files = scoped_ts_files
      raise Error, "no TypeScript files found under #{CHOKEPOINT_DIRS.join(', ')}" if files.empty?

      files.flat_map { |relative| violations_in(relative) } + unattributed_sources_calls
    end

    def exported_anitabi_fetchers
      fn_names = source_functions.select { |name, info| info[:exported] && anitabi_fetcher?(name, info[:body]) }.keys
      const_names = sources_code.scan(/^export\s+(?:const|let|var|class)\s+(\w*Anitabi\w*)\b/i).flatten
      (fn_names + const_names).uniq.sort
    end

    def fetcher_costs
      @fetcher_costs ||= begin
        fetch_anitabi = source_functions["fetchAnitabi"]
        raise Error, "#{SOURCES} no longer defines fetchAnitabi" unless fetch_anitabi

        base = TypeScriptSource.call_count(fetch_anitabi[:body], "signedEgressFetch")
        raise Error, "#{SOURCES}:fetchAnitabi has #{base} signedEgressFetch calls" if base < 1

        exported_anitabi_fetchers.to_h { |name| [name, resolve_fetcher_cost(name, base, [])] }
      end
    end

    def path_costs
      @path_costs ||= SCHEDULED_INGEST_PATHS.to_h { |path| [path, egress_calls_in(path)] }
    end

    def requests_per_work
      path_costs.values.max || 0
    end

    private

    def scoped_ts_files
      CHOKEPOINT_DIRS.flat_map { |dir| Dir.glob(File.join(@root, dir, "**", "*.ts")) }
                     .map { |path| path.delete_prefix("#{@root}/") }.sort
    end

    def violations_in(relative)
      return [] if relative == SOURCES

      code = TypeScriptSource.strip_comments(read(relative))
      code = code.sub(/\bexport\s+function\s+signedEgressFetch\s*\(/, "export function _decl_(") if relative == EGRESS_CLIENT
      forbidden = %w[signedEgressFetch fetchAnitabi]
      forbidden += KNOWN_ANITABI_FETCHERS unless SCHEDULED_INGEST_PATHS.include?(relative)
      forbidden.each_with_object([]) do |symbol, hits|
        hits << "#{relative}: forbidden reference to #{symbol}" if code.match?(/(?<![A-Za-z0-9_$])#{symbol}(?![A-Za-z0-9_$])/)
      end
    end

    def unattributed_sources_calls
      total = TypeScriptSource.call_count(sources_code, "signedEgressFetch")
      attributed = (["fetchAnitabi"] + exported_anitabi_fetchers).sum do |name|
        body = source_functions[name]&.fetch(:body, "") || ""
        TypeScriptSource.call_count(body, "signedEgressFetch")
      end
      return [] if total == attributed

      ["#{SOURCES}: signedEgressFetch called outside fetchAnitabi or exported Anitabi fetchers (#{total} total vs #{attributed} attributed)"]
    end

    def sources_code
      @sources_code ||= TypeScriptSource.strip_comments(read(SOURCES))
    end

    def source_functions
      @source_functions ||= TypeScriptSource.functions(sources_code)
    end

    def anitabi_fetcher?(name, body)
      name.match?(/Anitabi/i) ||
        TypeScriptSource.call_count(body, "fetchAnitabi").positive? ||
        TypeScriptSource.call_count(body, "signedEgressFetch").positive?
    end

    def resolve_fetcher_cost(name, base, stack)
      raise Error, "cyclic Anitabi fetcher call involving #{name}" if stack.include?(name)

      info = source_functions[name]
      raise Error, "#{SOURCES} does not define function #{name}" unless info

      direct = TypeScriptSource.call_count(info[:body], "fetchAnitabi") * base +
               TypeScriptSource.call_count(info[:body], "signedEgressFetch")
      nested = (exported_anitabi_fetchers - [name]).sum do |other|
        count = TypeScriptSource.call_count(info[:body], other)
        count.zero? ? 0 : count * resolve_fetcher_cost(other, base, stack + [name])
      end
      direct + nested
    end

    def egress_calls_in(relative)
      code = TypeScriptSource.strip_comments(read(relative))
      aliases = aliased_source_imports(code)
      KNOWN_ANITABI_FETCHERS.sum do |fetcher|
        names = ([fetcher] + aliases.fetch(fetcher, [])).uniq
        names.sum { |local_name| TypeScriptSource.call_count(code, local_name) } * fetcher_costs.fetch(fetcher, 0)
      end
    end

    def aliased_source_imports(code)
      aliases = Hash.new { |hash, key| hash[key] = [] }
      code.scan(/import\s*\{([^}]+)\}\s*from\s*["']\.\/sources["']/m).flatten.each do |clause|
        clause.scan(/\b(#{KNOWN_ANITABI_FETCHERS.join('|')})\s+as\s+([A-Za-z_$][\w$]*)/).each do |orig, alias_name|
          aliases[orig] << alias_name
        end
      end
      aliases
    end

    def read(relative)
      File.read(File.join(@root, relative))
    end
  end
end
