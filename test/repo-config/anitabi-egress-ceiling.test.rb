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
require "fileutils"
require "tmpdir"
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
    policy = JSON.parse(File.read(File.join(ROOT, AnitabiEgressCeiling::CAPTURE))).fetch("limits")
    assert_equal({ "dataPerHour" => 70, "thumbPerHour" => 30, "worksPerUtcDay" => 35 }, policy)
    assert_operator audit.worst_requests, :<=, policy.fetch("dataPerHour"),
                    "#{audit.summary} — exceeds the data pool of 70 requests per rolling 60 minutes"
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_launch_manifest_is_21_unique_works_in_three_batches_of_seven
    ids = audit.launch_work_ids
    assert_equal 21, ids.length, "launch first-fill is capped at 21 work attempts per UTC day"
    assert_equal ids.length, ids.uniq.length, "launch work ids must be unique across the three batches"
    audit.launch_batches.each do |slot, works|
      assert_equal 7, works.length, "launch batch #{slot} must hold exactly 7 works"
      works.each { |id| assert_match(/\A[1-9]\d*\z/, id, "launch work id must be a positive integer: #{id}") }
    end
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_launch_fill_fits_the_daily_ledger_and_a_batch_fits_the_hourly_pool
    policy = JSON.parse(File.read(File.join(ROOT, AnitabiEgressCeiling::CAPTURE))).fetch("limits")
    assert_operator audit.launch_work_ids.length, :<=, policy.fetch("worksPerUtcDay"),
                    "the 21-work launch fill must fit the service's #{policy.fetch('worksPerUtcDay')}-distinct-works UTC ledger"
    audit.launch_batches.each_value do |works|
      assert_operator works.length * audit.requests_per_work, :<=, policy.fetch("dataPerHour"),
                      "one launch batch in egress requests must fit the #{policy.fetch('dataPerHour')}-request hourly data pool"
    end
  end

  def test_launch_slots_fire_at_the_manifests_fixed_utc_hours
    assert_equal({ "a" => 8, "b" => 10, "c" => 12 }, audit.launch_slot_hours,
                 "launch batches are fixed to 08:17, 10:17 and 12:17 UTC")
  rescue AnitabiEgressCeiling::Error => error
    flunk error.message
  end

  def test_catalog_distinct_ledger_cap_mirrors_the_service
    policy = JSON.parse(File.read(File.join(ROOT, AnitabiEgressCeiling::CAPTURE))).fetch("limits")
    assert_equal policy.fetch("worksPerUtcDay"), audit.catalog_distinct_ledger_cap,
                 "#{AnitabiEgressCeiling::DAILY_DISTINCT} coordinates TTL and the daily run under the service's " \
                 "distinct-works-per-UTC-day ceiling — the two must name the same number"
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

  def test_typescript_scanner_parses_generic_inline_return_and_arrow_helpers
    code = <<~TS
      async function warmLite<T>(id: string): { ok: boolean } { await fetchAnitabi("lite", id, {}); return { ok: true }; }
      const fetchExtra = (id: string) => fetchAnitabi("lite", id, {});
      export const customArrow = async <T>(id: string): { ok: boolean } => { await fetchAnitabi("lite", id, {}); return { ok: true }; };
      const bag = { run() { const hidden = () => fetchAnitabi("lite", "1", {}); return hidden(); } };
    TS
    parsed = AnitabiEgressCeiling::TypeScriptSource.functions(code)
    assert_equal %w[customArrow fetchExtra warmLite], parsed.keys.sort
    assert parsed["customArrow"][:exported]
    parsed.each_value { |info| assert_includes info[:body], 'fetchAnitabi("lite"' }
  end

  def test_egress_scan_tracks_const_arrow_helpers_and_fails_closed_on_unattributed_refs
    with_synthetic_tree(
      AnitabiEgressCeiling::SOURCES => <<~TS,
        import { signedEgressFetch } from "./anitabi-egress";
        const warmLite = (id: string) => fetchAnitabi("lite", id);
        export async function fetchAnitabiPoints(id: string) { await warmLite(id); return fetchAnitabi("points", id); }
        async function fetchAnitabi(op: string, id: string) { return signedEgressFetch(op, id); }
      TS
      AnitabiEgressCeiling::SCHEDULED_INGEST_PATHS[0] => 'import { fetchAnitabiPoints } from "./sources"; fetchAnitabiPoints("1");',
      AnitabiEgressCeiling::SCHEDULED_INGEST_PATHS[1] => 'import { fetchAnitabiPoints } from "./sources"; const ref = fetchAnitabiPoints; fetchAnitabiPoints("1");',
    ) do |root|
      scan = AnitabiEgressCeiling::IngestEgressScan.new(root)
      assert_equal 2, scan.fetcher_costs.fetch("fetchAnitabiPoints")
      assert_includes scan.chokepoint_violations.join("\n"), "unattributed reference to fetchAnitabiPoints"
    end
  end

  def test_egress_scan_fails_closed_on_unattributed_fetch_anitabi_in_sources
    with_synthetic_tree(
      AnitabiEgressCeiling::SOURCES => <<~TS,
        import { signedEgressFetch } from "./anitabi-egress";
        const bag = { warm: (id: string) => fetchAnitabi("lite", id) };
        export async function fetchAnitabiPoints(id: string) { await bag.warm(id); return fetchAnitabi("points", id); }
        async function fetchAnitabi(op: string, id: string) { return signedEgressFetch(op, id); }
      TS
      AnitabiEgressCeiling::SCHEDULED_INGEST_PATHS[0] => 'import { fetchAnitabiPoints } from "./sources"; fetchAnitabiPoints("1");',
      AnitabiEgressCeiling::SCHEDULED_INGEST_PATHS[1] => 'import { fetchAnitabiPoints } from "./sources"; fetchAnitabiPoints("1");',
    ) do |root|
      violations = AnitabiEgressCeiling::IngestEgressScan.new(root).chokepoint_violations
      assert_includes violations.join("\n"), "fetchAnitabi"
    end
  end

  def test_cron_config_parser_handles_type_annotated_caps_and_crons
    with_synthetic_tree(
      AnitabiEgressCeiling::CRON_CONFIG => <<~TS,
        export const DAILY_DISCOVER_CRON: string = "0 6 * * *";
        export const EXTRA_CRON: string = "0 12 * * *";
        export const DAILY_WORK_CAP: number = 35;
        export const EXTRA_CAP: number = 10;
      TS
    ) do |root|
      synthetic = AnitabiEgressCeiling::BudgetAudit.new(root)
      assert_equal({ "DAILY_DISCOVER_CRON" => "0 6 * * *", "EXTRA_CRON" => "0 12 * * *" }, synthetic.declared_crons)
      assert_equal %w[DAILY_WORK_CAP EXTRA_CAP], synthetic.declared_caps.sort
      assert_equal 35, synthetic.cap_of("DAILY_WORK_CAP")
    end
  end

  private

  def with_synthetic_tree(files)
    Dir.mktmpdir("anitabi-egress-unit-") do |root|
      files.each do |relative, content|
        path = File.join(root, relative)
        FileUtils.mkdir_p(File.dirname(path))
        File.write(path, content)
      end
      yield root
    end
  end

  def audit
    @audit ||= AnitabiEgressCeiling::BudgetAudit.new(ROOT)
  end
end

Minitest.after_run do
  puts AnitabiEgressCeiling::BudgetAudit.new(AnitabiEgressCeilingTest::ROOT).summary
rescue AnitabiEgressCeiling::Error => error
  warn "anitabi-egress-ceiling: summary unavailable (#{error.message})"
end
