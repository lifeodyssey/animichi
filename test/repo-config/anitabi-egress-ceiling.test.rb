# SUT: the agreed upstream rate ceiling (#1792) and the catalog Worker's
# scheduled ingest caps converted into the ceiling's unit over any rolling
# 60-minute window.
#
# The egress service enforces 100 upstream requests over ANY rolling 60 minutes,
# doubly closed (`[t, t + 3600s]`, `apps/anitabi-egress/src/rolling-window-script.ts`).
# Scheduled caps count WORKS, not requests, so this contract:
#   1. parses every trigger cron in `workers/catalog/wrangler.toml` and maps it
#      through `workers/catalog/src/cron-config.ts` (fail-closed on unmapped
#      crons, unsupported cron syntax, or unplaced `*CAP*` constants);
#   2. computes the worst doubly-closed rolling 60-minute window `[t, t + 60m]`
#      across the 24-hour UTC day with midnight wrap-around;
#   3. derives `requests_per_work` from the two scheduled ingest paths
#      (`ingest-bangumi.ts`, `run-ingest.ts`) through `sources.ts` as the
#      conservative maximum, guarded by a choke-point check over `ingest/` and
#      `scheduled/`.
require "minitest/autorun"
require_relative "anitabi_egress_ceiling"

class AnitabiEgressCeilingTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

  def test_the_service_reads_the_agreed_rate_from_configuration
    assert_equal audit.agreed_rate.to_s, audit.configured_ceiling,
                 "#{AnitabiEgressCeiling::FLY_CONFIG} must set #{AnitabiEgressCeiling::CEILING_VAR} to the agreed rate"
    assert_equal "100", audit.configured_ceiling,
                 "changing the ceiling means changing the agreement with the upstream, not a config edit"
  end

  def test_no_rolling_60_minute_window_exceeds_the_ceiling_in_requests
    peak = audit.worst_window
    refute_empty peak.events, "no scheduled caller resolved to a rolling window — this contract would pass vacuously"
    assert_operator audit.worst_requests, :<=, audit.agreed_rate, audit.ceiling_failure_message
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_every_declared_work_cap_bounds_a_scheduled_caller
    assert_equal audit.declared_caps.sort, audit.placed_caps.sort,
                 "#{AnitabiEgressCeiling::CRON_CONFIG} declares a work cap this contract does not convert: " \
                 "place it in SCHEDULED_CALLERS or delete the constant."
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_every_wrangler_trigger_cron_maps_to_a_classified_caller
    entries = audit.scheduled_entries
    refute_empty entries, "#{AnitabiEgressCeiling::WRANGLER_CONFIG} declared no scheduled crons"
    assert_equal audit.declared_crons.keys.sort, AnitabiEgressCeiling::SCHEDULED_CALLERS.keys.sort,
                 "#{AnitabiEgressCeiling::CRON_CONFIG} cron constants must match SCHEDULED_CALLERS"
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_only_sources_calls_egress_and_exports_known_anitabi_fetchers
    scan = audit.egress_scan
    assert_empty scan.chokepoint_violations,
                 "only #{AnitabiEgressCeiling::SOURCES} may call signedEgressFetch/fetchAnitabi under " \
                 "ingest/ and scheduled/:\n  #{scan.chokepoint_violations.join("\n  ")}"
    assert_equal AnitabiEgressCeiling::KNOWN_ANITABI_FETCHERS.sort, scan.exported_anitabi_fetchers.sort,
                 "#{AnitabiEgressCeiling::SOURCES} exported an unknown or missing Anitabi fetcher"
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_scheduled_ingest_derives_at_least_one_egress_request_per_work
    audit.egress_scan.path_costs.each do |path, cost|
      assert_operator cost, :>=, 1,
                      "#{path} resolved to #{cost} egress requests/work — scan failed or path dropped its egress call"
    end
    assert_operator audit.requests_per_work, :>=, 1, "requests_per_work must be at least 1 (fail closed on empty scan)"
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_rolling_window_includes_both_endpoints_of_60_minutes
    events = [
      { minute: 317, works: 20, cron: "A", section: "env.production.triggers" },
      { minute: 377, works: 20, cron: "A", section: "env.production.triggers" },
      { minute: 378, works: 10, cron: "B", section: "env.production.triggers" },
    ]
    peak = AnitabiEgressCeiling::RollingWindow.worst(events)
    assert_equal 40, peak.works
    assert_equal "05:17..06:17 UTC", peak.label
  end

  def test_rolling_window_wraps_across_midnight
    events = [
      { minute: 1410, works: 30, cron: "LATE", section: "env.production.triggers" },
      { minute: 30, works: 40, cron: "EARLY", section: "env.production.triggers" },
    ]
    peak = AnitabiEgressCeiling::RollingWindow.worst(events)
    assert_equal 70, peak.works
    assert_equal "23:30..00:30 UTC", peak.label
  end

  def test_cron_parser_rejects_unsupported_syntax
    ["@hourly", "0 6 * * 1", "60 * * * *", "0 24 * * *", "0 6 * *", "*/0 * * * *"].each do |expr|
      assert_raises(AnitabiEgressCeiling::Error, "expected unsupported cron to fail closed: #{expr}") do
        AnitabiEgressCeiling::CronExpression.minutes_of_day(expr)
      end
    end
  end

  private

  def audit
    @audit ||= AnitabiEgressCeiling::BudgetAudit.new(ROOT)
  end
end

Minitest.after_run do
  puts AnitabiEgressCeiling::BudgetAudit.new(AnitabiEgressCeilingTest::ROOT).summary
rescue AnitabiEgressCeiling::Error => error
  warn "anitabi-egress-ceiling: summary unavailable (#{error.message})"
end
