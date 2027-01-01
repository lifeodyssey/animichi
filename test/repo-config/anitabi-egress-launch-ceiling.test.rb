# SUT: the launch first-fill manifest's fit inside the agreed upstream rate
# ceiling (#1792) — the 21-work fill against the service's distinct-works
# UTC ledger, each seven-work batch against the hourly data pool, the slots'
# fixed UTC hours, and the catalog's own distinct-ledger cap mirroring the
# service's number. Split out of `anitabi-egress-ceiling.test.rb` so both
# files obey the 200-line test ceiling; the shared audit machinery lives in
# `anitabi_egress_ceiling.rb` and this suite exercises only its launch arm.
require "minitest/autorun"
require_relative "anitabi_egress_ceiling"

class AnitabiEgressLaunchCeilingTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

  def test_launch_manifest_is_21_unique_works_in_three_batches_of_seven
    ids = audit.launch_work_ids
    assert_equal 21, ids.length, "launch manifest contains 21 distinct works"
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
    manifest = File.read(File.join(ROOT, AnitabiEgressCeiling::LAUNCH_WORKS))
    cap = Integer(manifest[/export const LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY = (\d+)/, 1])
    batch = File.read(File.join(ROOT, "workers/catalog/src/scheduled/launch-batch.ts"))
    attempts = Integer(batch[/LAUNCH_UPSTREAM_RETRY\s*=\s*\{\s*attempts:\s*(\d+)/, 1])
    assert_equal 28, cap
    worst_case = cap * attempts * audit.requests_per_work
    assert_equal 2, attempts
    assert_equal 56, worst_case
    assert_operator worst_case, :<=, policy.fetch("dataPerHour")
    assert_operator worst_case, :<=, audit.agreed_rate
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

  private

  def audit
    @audit ||= AnitabiEgressCeiling::BudgetAudit.new(ROOT)
  end
end
