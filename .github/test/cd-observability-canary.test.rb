# SUT: cd.yml sends the staging observability leak canary in the staging job: one
# step, right after catalog's first-request probe and before the receipt reads, that
# runs the canary once against the origin the smoke probes, with nothing beside it
# that could retry it or survive its failure. The production job has no such step,
# and the Logfire write token the export consumes never reaches the workflow at all.
require "minitest/autorun"
require_relative "repository-yaml"

class CdObservabilityCanaryTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  CD_FILE = File.join(ROOT, ".github/workflows/cd.yml")
  CANARY = "node .github/scripts/release/run-observability-canary.mjs"
  FIRST_REQUEST = "Measure catalog's first database request"
  # The staging edge origin, spelled once on the job for every step after the smoke that needs it.
  ORIGIN = "STAGING_EDGE_URL"

  def setup
    @cd = RepositoryYaml.load_file(CD_FILE)
  end

  def steps(job)
    @cd.fetch("jobs").fetch(job).fetch("steps")
  end

  # Found by what a step runs, not by its name, so a renamed copy is still found.
  def canary_steps(job)
    steps(job).select { |step| step["run"].to_s.include?(CANARY) }
  end

  def test_only_the_staging_job_sends_the_canary
    holders = @cd.fetch("jobs").select { |_id, job| job.to_s.include?(CANARY) }.keys
    assert_equal ["stage"], holders,
      "the canary belongs to the exporting deploy: production exports nothing yet"
  end

  def test_one_step_sends_the_canary_right_after_the_first_request_probe
    assert_equal 1, canary_steps("stage").length
    first = steps("stage").index { |step| step["name"] == FIRST_REQUEST }
    assert_equal first + 1, steps("stage").index(canary_steps("stage").first),
      "a step between the two probes could reach catalog and warm it first"
  end

  def test_the_canary_is_the_whole_step
    step = canary_steps("stage").first
    assert_equal %(#{CANARY} "$#{ORIGIN}"), step["run"].to_s.strip
    assert_empty step.keys - %w[name run],
      "an `if`, a retrying action or `continue-on-error` beside the run changes what decides"
  end

  def test_the_canary_reaches_the_origin_the_smoke_probes
    smoke = steps("stage").find { |step| step["name"] == "Smoke the release" }
    assert_equal smoke["run"].split[2], @cd.dig("jobs", "stage", "env", ORIGIN)
  end

  # The export's write token stays in ESC, read as ciphertext by the Pulumi program
  # that upserts the destinations (cd-credentials); a workflow that named it would
  # open a second reader the rotation doc does not know about.
  def test_the_logfire_token_never_reaches_the_workflow
    refute_includes File.read(CD_FILE), "LOGFIRE_TOKEN"
  end
end
