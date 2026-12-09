# SUT: cd.yml's production job can be a first release: what its migrator binds exists before that
# migrator is published, and its smoke probes the domain only once the topology opens it.
require "minitest/autorun"
require_relative "repository-yaml"

class CdProductionReleaseTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  ACCESS = "Apply database access".freeze
  PUBLISH = "Publish the selected migrator".freeze
  PREVIEW = "Preview the selected native migration graph".freeze
  # What the access apply itself needs, in order: the credentials, then its generated SDK and
  # dependencies.
  ACCESS_PREREQUISITES = ["Verify the selected snapshot", "Verify the staging receipt", "Require environment credentials",
                          "Materialise the generated provider SDKs", "Install sealed foundation dependencies"].freeze
  CLOSED_DOMAIN_SOURCE = "release/foundation/infra/Pulumi.prod.yaml".freeze

  def setup
    @cd = RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/cd.yml"))
  end

  def steps(job)
    @cd.fetch("jobs").fetch(job).fetch("steps")
  end

  def step(job, name)
    steps(job).find { |item| item["name"] == name }.tap { |item| refute_nil item, name }
  end

  def position(job, name)
    steps(job).index(step(job, name))
  end

  # The migrator binds four secrets this apply creates, and wrangler refuses to publish a Worker
  # bound to a secret that does not exist: published first, a first release stops there for good.
  def test_production_creates_the_migrators_secrets_before_it_publishes_the_migrator
    positions = [*ACCESS_PREREQUISITES, ACCESS, PUBLISH].map { |name| position("promote-production", name) }
    assert_equal positions.sort, positions
    refute step("promote-production", ACCESS).key?("if"), "a skipped access apply is the refusal it exists to prevent"
  end

  # Staging's secrets exist, and its preview is the one that refuses in practice, so there the
  # preview still comes before everything it could have stopped.
  STAGING_CHANGES = ["Retire the migrator container application", "Retire the edge container application", PUBLISH,
                     "Rebuild a staging schema stranded on the Atlas chain", PREVIEW, "Materialise the generated provider SDKs",
                     "Install sealed foundation dependencies", ACCESS, "Apply topology", "Apply the selected migration chain",
                     "Verify the promoted catalog schema", "Publish the selected services"].freeze

  def test_staging_keeps_the_preview_ahead_of_everything_it_could_stop
    names = steps("stage").map { |item| item["name"] }
    first = names.index(STAGING_CHANGES.first)
    assert_equal STAGING_CHANGES, names[first, STAGING_CHANGES.length]
  end

  # Whether the domain is open is the selected snapshot's own topology, the one this job applied:
  # a lookup of the domain would read an outage as a domain that is not open yet.
  def test_the_production_smoke_reads_the_applied_topology_and_records_its_result
    smoke = step("promote-production", "Smoke the release")
    assert_equal "bash .github/scripts/production-smoke.sh https://animichi.com #{CLOSED_DOMAIN_SOURCE}", smoke["run"]
    assert_equal "smoke", smoke["id"]
    assert_equal({ "SMOKE_ATTEMPTS" => "8", "SMOKE_RETRY_DELAY" => "15" }, smoke["env"])
    recorder = step("promote-production", "Record observed deployment identities")
    assert_equal "${{ steps.smoke.outputs.result }}", recorder.dig("env", "SMOKE_RESULT")
  end

  def test_a_production_smoke_that_fails_fails_the_job
    smoke = step("promote-production", "Smoke the release")
    refute smoke.key?("if")
    [smoke, @cd.dig("jobs", "promote-production")].each { |holder| refute holder.key?(%w[continue on error].join("-")) }
  end
end
