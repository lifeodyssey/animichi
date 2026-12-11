# frozen_string_literal: true
# Source scan for `test/repo-config/anitabi-egress-ceiling.test.rb`:
# derives the scheduled per-work egress request cost across `ingest-bangumi.ts`
# and `run-ingest.ts` through `sources.ts` (including transitive module-private
# helpers, aliased imports, and namespace member calls), and enforces the single
# choke-point and fail-closed call-attribution invariants over `ingest/` and
# `scheduled/`.
require_relative "anitabi_egress_typescript"

module AnitabiEgressCeiling
  SOURCES = "workers/catalog/src/ingest/sources.ts"
  EGRESS_CLIENT = "workers/catalog/src/ingest/anitabi-egress.ts"

  CHOKEPOINT_DIRS = %w[workers/catalog/src/ingest workers/catalog/src/scheduled].freeze
  SCHEDULED_INGEST_PATHS = %w[
    workers/catalog/src/ingest/ingest-bangumi.ts
    workers/catalog/src/ingest/run-ingest.ts
  ].freeze
  KNOWN_ANITABI_FETCHERS = %w[fetchAnitabiPoints fetchAnitabiLite].freeze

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
      fn_names = source_functions.select { |name, info| info[:exported] && anitabi_fetcher?(name) }.keys
      const_names = sources_code.scan(/^export\s+(?:const|let|var|class)\s+(\w*Anitabi\w*)\b/i).flatten
      (fn_names + const_names).uniq.sort
    end

    def fetcher_costs
      @fetcher_costs ||= begin
        raise Error, "#{SOURCES} no longer defines fetchAnitabi" unless source_functions.key?("fetchAnitabi")

        base = resolve_function_cost("fetchAnitabi")
        raise Error, "#{SOURCES}:fetchAnitabi has #{base} signedEgressFetch calls" if base < 1

        exported_anitabi_fetchers.to_h { |name| [name, resolve_function_cost(name)] }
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
      clean = TypeScriptSource.strip_quoted_strings(code)
      hits = forbidden_symbol_violations(relative, clean)
      hits + (SCHEDULED_INGEST_PATHS.include?(relative) ? unattributed_scheduled_calls(relative, code, clean) : [])
    end

    def forbidden_symbol_violations(relative, clean)
      forbidden = %w[signedEgressFetch fetchAnitabi]
      forbidden += KNOWN_ANITABI_FETCHERS unless SCHEDULED_INGEST_PATHS.include?(relative)
      forbidden.each_with_object([]) do |symbol, hits|
        hits << "#{relative}: forbidden reference to #{symbol}" if TypeScriptSource.identifier_count(clean, symbol).positive?
      end
    end

    def unattributed_sources_calls
      clean = TypeScriptSource.strip_quoted_strings(sources_code)
      signed_allowed = plain_import_count(sources_code, "./anitabi-egress", "signedEgressFetch")
      fetch_allowed = source_functions.key?("fetchAnitabi") ? 1 : 0
      hits = [
        attribution_violation(SOURCES, clean, "signedEgressFetch", signed_allowed),
        attribution_violation(SOURCES, clean, "fetchAnitabi", fetch_allowed),
      ].compact
      egress_bearing_functions.each { |fn| hits << attribution_violation(SOURCES, clean, fn, 1) }
      hits.compact
    end

    def egress_bearing_functions
      (source_functions.keys - ["fetchAnitabi"]).select { |name| resolve_function_cost(name).positive? }
    end

    def attribution_violation(relative, clean, symbol, allowed_non_calls)
      total = TypeScriptSource.identifier_count(clean, symbol)
      calls = clean_source_bodies.values.sum { |body| TypeScriptSource.call_count(body, symbol) }
      expected = allowed_non_calls + calls
      return nil if total == expected

      "#{relative}: unattributed reference to #{symbol} (#{total} occurrences vs #{expected} accounted)"
    end

    def unattributed_scheduled_calls(relative, code, clean)
      imports = parse_sources_imports(code)
      fetcher_hits = KNOWN_ANITABI_FETCHERS.filter_map { |fetcher| scheduled_fetcher_violation(relative, clean, imports, fetcher) }
      alias_hits = imports[:aliases].flat_map { |fetcher, names| alias_violations(relative, clean, fetcher, names) }
      ns_hits = imports[:namespaces].uniq.filter_map { |ns| namespace_bracket_violation(relative, clean, ns) }
      fetcher_hits + alias_hits + ns_hits
    end

    def scheduled_fetcher_violation(relative, clean, imports, fetcher)
      direct = TypeScriptSource.call_count(clean, fetcher)
      member = imports[:namespaces].sum { |ns| TypeScriptSource.member_call_count(clean, ns, fetcher) }
      accounted = imports[:imported][fetcher] + direct + member
      total = TypeScriptSource.identifier_count(clean, fetcher)
      return nil if total == accounted

      "#{relative}: unattributed reference to #{fetcher} (#{total} occurrences vs #{accounted} accounted)"
    end

    def alias_violations(relative, clean, fetcher, names)
      names.uniq.filter_map do |alias_name|
        accounted = names.count(alias_name) + TypeScriptSource.call_count(clean, alias_name)
        total = TypeScriptSource.identifier_count(clean, alias_name)
        next if total == accounted

        "#{relative}: unattributed reference to alias #{alias_name} of #{fetcher} (#{total} occurrences vs #{accounted} accounted)"
      end
    end

    def namespace_bracket_violation(relative, clean, ns)
      return nil unless clean.match?(/(?<![A-Za-z0-9_$.])#{Regexp.escape(ns)}\s*(?:\?\.\s*)?\[/)

      "#{relative}: computed property access on ./sources namespace #{ns}"
    end

    def sources_code
      @sources_code ||= TypeScriptSource.strip_comments(read(SOURCES))
    end

    def source_functions
      @source_functions ||= TypeScriptSource.functions(sources_code)
    end

    def clean_source_bodies
      @clean_source_bodies ||= source_functions.transform_values { |info| TypeScriptSource.strip_quoted_strings(info[:body]) }
    end

    def anitabi_fetcher?(name)
      name.match?(/Anitabi/i) || resolve_function_cost(name).positive?
    end

    def resolve_function_cost(name, stack = [])
      return @resolved_costs[name] if @resolved_costs&.key?(name)
      raise Error, "cyclic Anitabi fetcher call involving #{name}" if stack.include?(name)

      body = clean_source_bodies[name]
      raise Error, "#{SOURCES} does not define function #{name}" unless body

      direct = TypeScriptSource.call_count(body, "signedEgressFetch")
      nested = source_functions.keys.sum do |other|
        count = TypeScriptSource.call_count(body, other)
        count.zero? ? 0 : count * resolve_function_cost(other, stack + [name])
      end
      (@resolved_costs ||= {})[name] = direct + nested
    end

    def egress_calls_in(relative)
      code = TypeScriptSource.strip_comments(read(relative))
      clean = TypeScriptSource.strip_quoted_strings(code)
      imports = parse_sources_imports(code)
      KNOWN_ANITABI_FETCHERS.sum do |fetcher|
        calls = TypeScriptSource.call_count(clean, fetcher) +
                imports[:namespaces].sum { |ns| TypeScriptSource.member_call_count(clean, ns, fetcher) } +
                imports[:aliases][fetcher].uniq.sum { |name| TypeScriptSource.call_count(clean, name) }
        calls * fetcher_costs.fetch(fetcher, 0)
      end
    end

    def parse_sources_imports(code)
      imported = Hash.new(0)
      aliases = Hash.new { |hash, key| hash[key] = [] }
      code.scan(/import\s*\{([^}]+)\}\s*from\s*["']\.\/sources(?:\.[jt]s)?["']/m).flatten.each do |clause|
        record_import_specifiers(clause, imported, aliases)
      end
      namespaces = code.scan(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']\.\/sources(?:\.[jt]s)?["']/).flatten.uniq
      { imported: imported, aliases: aliases, namespaces: namespaces }
    end

    def record_import_specifiers(clause, imported, aliases)
      clause.split(",").map(&:strip).each do |spec|
        if KNOWN_ANITABI_FETCHERS.include?(spec)
          imported[spec] += 1
        elsif (match = spec.match(/\A(#{KNOWN_ANITABI_FETCHERS.join('|')})\s+as\s+([A-Za-z_$][\w$]*)\z/))
          imported[match[1]] += 1
          aliases[match[1]] << match[2]
        end
      end
    end

    def plain_import_count(code, module_path, symbol)
      code.scan(/import\s*\{([^}]+)\}\s*from\s*["']#{Regexp.escape(module_path)}(?:\.[jt]s)?["']/m).flatten.sum do |clause|
        clause.split(",").count { |spec| spec.strip == symbol }
      end
    end

    def read(relative)
      File.read(File.join(@root, relative))
    end
  end
end
