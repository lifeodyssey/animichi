# frozen_string_literal: true
# Ceiling audit coordinator for `test/repo-config/anitabi-egress-ceiling.test.rb`:
# binds the agreed rate, `wrangler.toml` triggers, `cron-config.ts` caps,
# rolling 60-minute peak, and code-derived per-work egress request cost.
require "json"
require_relative "anitabi_egress_schedule"
require_relative "anitabi_egress_scan"

module AnitabiEgressCeiling
  CAPTURE = "apps/anitabi-egress/anitabi-api-surface.json"
  FLY_CONFIG = "apps/anitabi-egress/fly.toml"
  CRON_CONFIG = "workers/catalog/src/cron-config.ts"
  SEED_LIST = "workers/catalog/src/ingest/seed-works.ts"
  LAUNCH_WORKS = "workers/catalog/src/ingest/launch-works.ts"
  DAILY_DISTINCT = "workers/catalog/src/ingest/daily-distinct.ts"
  CEILING_VAR = "UPSTREAM_REQUEST_CEILING_PER_HOUR"

  # Every cron constant declared in `cron-config.ts`, mapped to how many works
  # one firing may ingest against the shared egress ceiling. `DAILY_IMPORT_CRON`
  # imports snapshots from R2 and sends 0 egress requests.
  SCHEDULED_CALLERS = {
    "DAILY_IMPORT_CRON" => :none,
    "SEED_CRON" => :seed_list,
    "DAILY_DISCOVER_CRON" => %w[DAILY_WORK_CAP],
    "TTL_REFRESH_CRON" => %w[PENDING_DRAIN_BATCH_CAP TTL_BATCH_CAP],
    "PENDING_DRAIN_CRON" => %w[PENDING_DRAIN_BATCH_CAP],
  }.freeze

  # Coordinates config parsing, rolling-window evaluation, and egress scan.
  class BudgetAudit
    def initialize(root)
      @root = root
    end

    def egress_scan
      @egress_scan ||= IngestEgressScan.new(@root)
    end

    def agreed_rate
      JSON.parse(read(CAPTURE)).fetch("agreedUpstreamRequestsPerHour")
    end

    def configured_ceiling
      match = read(FLY_CONFIG).match(/^\s*#{CEILING_VAR}\s*=\s*"([^"]+)"/)
      raise Error, "#{FLY_CONFIG} does not set #{CEILING_VAR}" unless match

      match[1]
    end

    def declared_crons
      @declared_crons ||= begin
        names = cron_config_code.scan(/^export\s+const\s+(\w+_CRON)\b/).flatten
        crons = cron_config_code.scan(/^export\s+const\s+(\w+_CRON)(?:\s*:[^=;\n]+)?\s*=\s*["']([^"']+)["'];/).to_h
        unparsed = names - crons.keys
        raise Error, "#{CRON_CONFIG} declares non-literal cron constants: #{unparsed.join(', ')}" unless unparsed.empty?

        duplicates = crons.group_by { |_, expr| expr }.select { |_, pairs| pairs.length > 1 }
        raise Error, "#{CRON_CONFIG} declares duplicate cron expressions: #{duplicates.keys.join(', ')}" unless duplicates.empty?

        crons
      end
    end

    def declared_caps
      cron_config_code.scan(/^export\s+const\s+(\w*CAP\w*)\b/).flatten
    end

    def cap_of(name)
      match = cron_config_code.match(/^export\s+const\s+#{name}(?:\s*:[^=;\n]+)?\s*=\s*(\d+);/)
      raise Error, "#{CRON_CONFIG} no longer declares integer cap #{name}" unless match

      Integer(match[1], 10)
    end

    def placed_caps
      SCHEDULED_CALLERS.values.flat_map { |bound| bound.is_a?(Array) ? bound : [] }.uniq
    end

    def scheduled_entries
      @scheduled_entries ||= begin
        by_expression = declared_crons.invert
        WranglerTriggers.read(File.join(@root, WRANGLER_CONFIG)).map { |trigger| resolve_trigger(trigger, by_expression) }
      end
    end

    def worst_window
      @worst_window ||= RollingWindow.worst(firing_events)
    end

    def requests_per_work
      egress_scan.requests_per_work
    end

    def worst_requests
      worst_window.works * requests_per_work
    end

    # The launch first-fill manifest as checked in: one batch per constant,
    # slot letter from the constant name, works in source order.
    def launch_batches
      @launch_batches ||= begin
        code = TypeScriptSource.strip_comments(read(LAUNCH_WORKS))
        batches = {}
        code.scan(/^export\s+const\s+LAUNCH_BATCH_([ABC])\s*(?::[^=;\n]+)?=\s*\[([^\]]*)\]/) do |slot, body|
          batches[slot] = body.scan(/"(\d+)"/).flatten
        end
        missing = %w[A B C] - batches.keys
        raise Error, "#{LAUNCH_WORKS} no longer declares batches: #{missing.join(', ')}" unless missing.empty?

        batches
      end
    end

    def launch_work_ids
      launch_batches.values_at("A", "B", "C").flatten
    end

    # The batch hours the launch slots fire at, parsed from the manifest's own table.
    def launch_slot_hours
      @launch_slot_hours ||= begin
        code = TypeScriptSource.strip_comments(read(LAUNCH_WORKS))
        entries = code.scan(/\{\s*slot:\s*"(a|b|c)",\s*hourUtc:\s*(\d+)/).to_h
        missing = %w[a b c] - entries.keys
        raise Error, "#{LAUNCH_WORKS} no longer declares slot hours: #{missing.join(', ')}" unless missing.empty?

        entries.transform_values { |hour| Integer(hour, 10) }
      end
    end

    # The distinct-work UTC ledger cap the catalog coordinates under; must mirror the service's.
    def catalog_distinct_ledger_cap
      match = TypeScriptSource.strip_comments(read(DAILY_DISTINCT)).match(/^export\s+const\s+EGRESS_DISTINCT_WORKS_PER_UTC_DAY(?:\s*:[^=;\n]+)?\s*=\s*(\d+);/)
      raise Error, "#{DAILY_DISTINCT} no longer declares EGRESS_DISTINCT_WORKS_PER_UTC_DAY" unless match

      Integer(match[1], 10)
    end

    def summary
      peak = worst_window
      "anitabi-egress-ceiling: worst rolling 60m window #{peak.label} = " \
        "#{peak.works} works x #{requests_per_work} req/work = #{worst_requests}/#{agreed_rate} requests " \
        "(#{peak.breakdown})"
    end

    def ceiling_failure_message
      "#{summary} — exceeds the agreed ceiling of #{agreed_rate} requests per rolling 60 minutes " \
        "(#{CAPTURE} / #{FLY_CONFIG}). Lower a cap, space the crons, reduce per-work egress calls, or renegotiate."
    end

    private

    def resolve_trigger(trigger, by_expression)
      cron_name = by_expression[trigger[:expression]]
      raise Error, "unmapped cron #{trigger[:expression].inspect} in #{WRANGLER_CONFIG} [#{trigger[:section]}]" unless cron_name
      raise Error, "unclassified cron constant #{cron_name} in #{CRON_CONFIG}" unless SCHEDULED_CALLERS.key?(cron_name)

      trigger.merge(cron: cron_name, works: works_of(SCHEDULED_CALLERS[cron_name]))
    end

    def firing_events
      scheduled_entries.flat_map do |entry|
        minutes = CronExpression.minutes_of_day(entry[:expression])
        next [] if entry[:works].zero?

        minutes.map { |minute| { minute: minute, works: entry[:works], cron: entry[:cron], section: entry[:section] } }
      end
    end

    def works_of(bound)
      return 0 if bound == :none
      return seed_list_works if bound == :seed_list

      bound.sum { |name| cap_of(name) }
    end

    def seed_list_works
      works = TypeScriptSource.strip_comments(read(SEED_LIST)).scan(/bangumiId:\s*"\d+"/).length
      raise Error, "#{SEED_LIST} declares no seed works" if works < 1

      works
    end

    def cron_config_code
      @cron_config_code ||= TypeScriptSource.strip_comments(read(CRON_CONFIG))
    end

    def read(relative)
      File.read(File.join(@root, relative))
    end
  end
end
