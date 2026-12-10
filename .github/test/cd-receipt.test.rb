# SUT: cd.yml observes successful staging and requires its immutable receipt after production approval.
require "minitest/autorun"
require_relative "repository-yaml"

class CdReceiptTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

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

  # The migrator's answer the receipt records is read by the step just before the recorder, a
  # call-migrator step of its own; the recorder is handed no token (cd-post-deploy-evidence).
  def test_receipt_records_actual_versions_only_after_successful_smoke
    { "stage" => "staging", "promote-production" => "production" }.each do |job, environment|
      record = step(job, "Record observed deployment identities")
      read = steps(job)[position(job, "Record observed deployment identities") - 1]
      assert_operator steps(job).index(read), :>, position(job, "Smoke the release")
      refute record.key?("if")
      assert_equal ["$/.github/actions/call-migrator", "schema-preflight", environment], [read["uses"], *read.fetch("with").values_at("client", "environment")]
      assert_includes record.fetch("run"), "node .github/scripts/release/record-receipt.mjs"
    end
  end

  def test_receipt_container_wait_budget_is_declared_in_the_workflow_environment
    %w[stage promote-production].each do |job|
      env = step(job, "Record observed deployment identities").fetch("env")
      assert_equal "12", env.fetch("CONTAINER_ATTEMPTS")
      assert_equal "15", env.fetch("CONTAINER_RETRY_DELAY")
      assert_equal "30", env.fetch("CONTAINER_READ_TIMEOUT")
    end
  end

  # #1683 review: the first read is immediate, so the declared 12 reads wait only
  # 11 x 15 s. That 165 s is the number the receipt's failure message states
  # (release-container-observation.test.rb) and docs/ops/deployment.md documents,
  # and each read is capped below it so a hung call is one attempt, not a stall.
  def test_declared_container_budget_matches_the_reported_wait
    %w[stage promote-production].each do |job|
      env = step(job, "Record observed deployment identities").fetch("env")
      attempts = Integer(env.fetch("CONTAINER_ATTEMPTS"))
      delay = Integer(env.fetch("CONTAINER_RETRY_DELAY"))
      timeout = Integer(env.fetch("CONTAINER_READ_TIMEOUT"))
      assert_equal 165, (attempts - 1) * delay
      assert_operator timeout, :<, (attempts - 1) * delay
    end
  end

  def test_stage_exports_the_immutable_receipt_identity
    assert_equal({ "receipt_id" => "${{ steps.receipt.outputs.artifact-id }}",
                   "receipt_digest" => "${{ steps.receipt.outputs.artifact-digest }}" }, @cd.dig("jobs", "stage", "outputs"))
    upload = step("stage", "Publish the immutable staging receipt").fetch("with")
    assert_equal "staging-receipt-${{ github.run_id }}-${{ github.run_attempt }}", upload.fetch("name")
    # #1695: the receipt is no longer the artifact's only document — the probe
    # transcript that must agree with it and the observability canary that names
    # what an operator must grep the Logfire export for travel in the same
    # artifact, so one digest binds all three to this run.
    assert_equal %w[receipt.json evidence.json observability-canary.json], upload.fetch("path").split("\n").map(&:strip)
    assert_equal "error", upload.fetch("if-no-files-found")
  end

  def test_production_downloads_the_current_controller_run_receipt_by_id
    download = step("promote-production", "Download the staging receipt").fetch("with")
    assert_equal "${{ needs.stage.outputs.receipt_id }}", download.fetch("artifact-ids")
    assert_equal "${{ github.run_id }}", download.fetch("run-id")
    assert_equal "lifeodyssey/animichi", download.fetch("repository")
    assert_equal "error", download.fetch("digest-mismatch")
    refute download.key?("name")
  end

  def test_receipt_verification_is_required_before_production_credentials
    verify = step("promote-production", "Verify the staging receipt")
    assert_equal "ruby .github/scripts/release/verify-receipt.rb", verify.fetch("run")
    assert_equal "${{ needs.stage.outputs.receipt_id }}", verify.dig("env", "RECEIPT_ID")
    assert_equal "${{ needs.stage.outputs.receipt_digest }}", verify.dig("env", "RECEIPT_DIGEST")
    assert_operator position("promote-production", "Verify the staging receipt"), :<, position("promote-production", "Log into Pulumi Cloud")
  end
end
