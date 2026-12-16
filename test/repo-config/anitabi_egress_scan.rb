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
  UPSTREAM_REQUESTS = "workers/catalog/src/ingest/upstream-requests.ts"
  DIRECT_ANITABI_ORIGIN = %r{https?://(?:[\w-]+\.)*anitabi\.cn\.?(?![\w.-])}i
  DIRECT_EGRESS_ORIGIN = %r{https?://animichi-anitabi-egress\.fly\.dev\.?(?![\w.-])}i
  EGRESS_URL_BUILDERS = %w[ANITABI_EGRESS_BASE_URL egressPathFor].freeze

  CHOKEPOINT_DIRS = %w[workers/catalog/src/ingest workers/catalog/src/scheduled].freeze
  SCHEDULED_INGEST_PATHS = %w[
    workers/catalog/src/ingest/ingest-bangumi.ts
    workers/catalog/src/ingest/run-ingest.ts
  ].freeze
  KNOWN_ANITABI_FETCHERS = %w[fetchAnitabiPoints].freeze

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
      code = TypeScriptSource.strip_comments(read(relative))
      symbol_code = relative == EGRESS_CLIENT ? code.sub(/\bexport\s+function\s+signedEgressFetch\s*\(/, "export function _decl_(") : code
      clean = TypeScriptSource.strip_quoted_strings(symbol_code)
      hits = direct_origin_violations(relative, code, clean)
      return hits if relative == SOURCES

      hits += forbidden_symbol_violations(relative, clean)
      hits + (SCHEDULED_INGEST_PATHS.include?(relative) ? unattributed_scheduled_calls(relative, code, clean) : [])
    end

    def direct_origin_violations(relative, code, clean)
      hits = []
      hits << "#{relative}: direct Anitabi origin URL bypasses #{SOURCES}" if code.match?(DIRECT_ANITABI_ORIGIN)
      if relative != EGRESS_CLIENT && code.match?(DIRECT_EGRESS_ORIGIN)
        hits << "#{relative}: direct egress origin URL bypasses #{SOURCES}"
      end
      return hits if [EGRESS_CLIENT, UPSTREAM_REQUESTS].include?(relative)

      EGRESS_URL_BUILDERS.each do |symbol|
        hits << "#{relative}: forbidden reference to #{symbol}" if TypeScriptSource.identifier_count(clean, symbol).positive?
      end
      hits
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
      signed_allowed = plain_import_count(SOURCES, sources_code, EGRESS_CLIENT, "signedEgressFetch")
      fetch_allowed = source_functions.key?("fetchAnitabi") ? 1 : 0
      hits = [
        attribution_violation(SOURCES, clean, clean_source_bodies, "signedEgressFetch", signed_allowed),
        attribution_violation(SOURCES, clean, clean_source_bodies, "fetchAnitabi", fetch_allowed),
      ].compact
      egress_bearing_functions.each { |fn| hits << attribution_violation(SOURCES, clean, clean_source_bodies, fn, 1) }
      hits.compact
    end

    def egress_bearing_functions
      (source_functions.keys - ["fetchAnitabi"]).select { |name| resolve_function_cost(name).positive? }
    end

    def attribution_violation(relative, clean, bodies, symbol, allowed_non_calls)
      total = TypeScriptSource.identifier_count(clean, symbol)
      calls = bodies.values.sum { |body| TypeScriptSource.call_count(body, symbol) }
      expected = allowed_non_calls + calls
      return nil if total == expected

      "#{relative}: unattributed reference to #{symbol} (#{total} occurrences vs #{expected} accounted)"
    end

    def unattributed_scheduled_calls(relative, code, clean)
      imports = parse_sources_imports(relative, code)
      fetcher_hits = KNOWN_ANITABI_FETCHERS.filter_map { |fetcher| scheduled_fetcher_violation(relative, clean, imports, fetcher) }
      alias_hits = imports[:aliases].flat_map { |fetcher, names| alias_violations(relative, clean, fetcher, names) }
      ns_hits = imports[:namespaces].uniq.filter_map { |ns| namespace_bracket_violation(relative, clean, ns) }
      helper_hits = scheduled_helper_violations(relative, code, clean, imports)
      fetcher_hits + alias_hits + ns_hits + helper_hits
    end

    def scheduled_helper_violations(relative, code, clean, imports)
      bodies = clean_function_bodies(code)
      costs = resolve_graph_costs(bodies) { |body| direct_fetcher_cost(body, imports) }
      costs.select { |_, cost| cost.positive? }.keys.filter_map do |fn|
        attribution_violation(relative, clean, bodies, fn, 1)
      end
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

      "#{relative}: computed property access on #{SOURCES} namespace #{ns}"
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

    def clean_function_bodies(code)
      TypeScriptSource.functions(code).transform_values { |info| TypeScriptSource.strip_quoted_strings(info[:body]) }
    end

    def anitabi_fetcher?(name)
      name.match?(/Anitabi/i) || resolve_function_cost(name).positive?
    end

    def resolved_source_costs
      @resolved_source_costs ||= resolve_graph_costs(clean_source_bodies) do |body|
        transports = TypeScriptSource.call_count(body, "signedEgressFetch")
        next 0 if transports.zero?

        # One signed transport can serve multiple requests. Charge each dispatch
        # while retaining the conservative floor of one request per transport.
        [transports, TypeScriptSource.call_count(body, "fetchJson")].max
      end
    end

    def resolve_function_cost(name)
      raise Error, "#{SOURCES} does not define function #{name}" unless resolved_source_costs.key?(name)

      resolved_source_costs.fetch(name)
    end

    def resolve_graph_costs(bodies, &direct_cost)
      active = egress_reachable_functions(bodies, &direct_cost)
      memo = {}
      resolve = lambda do |name, stack|
        return 0 unless active.key?(name)
        return memo[name] if memo.key?(name)
        raise Error, "cyclic Anitabi fetcher call involving #{name}" if stack.include?(name)

        body = bodies.fetch(name)
        nested = active.each_key.sum do |other|
          count = TypeScriptSource.call_count(body, other)
          count.zero? ? 0 : count * resolve.call(other, stack + [name])
        end
        memo[name] = direct_cost.call(body) + nested
      end
      bodies.each_key.to_h { |name| [name, resolve.call(name, [])] }
    end

    def egress_reachable_functions(bodies, &direct_cost)
      active = bodies.select { |_, body| direct_cost.call(body).positive? }.transform_values { true }
      loop do
        added = bodies.select { |name, body| !active.key?(name) && active.each_key.any? { |other| TypeScriptSource.call_count(body, other).positive? } }
        break if added.empty?

        added.each_key { |name| active[name] = true }
      end
      active
    end

    def egress_calls_in(relative)
      code = TypeScriptSource.strip_comments(read(relative))
      clean = TypeScriptSource.strip_quoted_strings(code)
      imports = parse_sources_imports(relative, code)
      bodies = clean_function_bodies(code)
      graph_max = resolve_graph_costs(bodies) { |body| direct_fetcher_cost(body, imports) }.values.max || 0
      [direct_fetcher_cost(clean, imports), graph_max].max
    end

    def direct_fetcher_cost(snippet, imports)
      KNOWN_ANITABI_FETCHERS.sum do |fetcher|
        calls = TypeScriptSource.call_count(snippet, fetcher) +
                imports[:namespaces].sum { |ns| TypeScriptSource.member_call_count(snippet, ns, fetcher) } +
                imports[:aliases][fetcher].uniq.sum { |name| TypeScriptSource.call_count(snippet, name) }
        calls * fetcher_costs.fetch(fetcher, 0)
      end
    end

    def parse_sources_imports(relative, code)
      imported = Hash.new(0)
      aliases = Hash.new { |hash, key| hash[key] = [] }
      code.scan(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/m) do |clause, specifier|
        record_import_specifiers(clause, imported, aliases) if resolves_to_file?(relative, specifier, SOURCES)
      end
      namespaces = code.scan(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/)
                       .filter_map { |ns, specifier| ns if resolves_to_file?(relative, specifier, SOURCES) }.uniq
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

    def plain_import_count(relative, code, target_relative, symbol)
      code.scan(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/m).sum do |clause, specifier|
        next 0 unless resolves_to_file?(relative, specifier, target_relative)

        clause.split(",").count { |spec| spec.strip == symbol }
      end
    end

    def resolves_to_file?(importer_relative, specifier, target_relative)
      return false unless specifier.start_with?("./", "../")

      resolved = File.expand_path(specifier.sub(/\.[cm]?[jt]s\z/, ""), File.join("/", File.dirname(importer_relative)))
      resolved == File.expand_path(target_relative.sub(/\.ts\z/, ""), "/")
    end

    def read(relative)
      File.read(File.join(@root, relative))
    end
  end
end
