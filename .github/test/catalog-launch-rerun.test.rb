# SUT: .github/workflows/catalog-launch-rerun.yml
require "minitest/autorun"
require_relative "repository-yaml"

class CatalogLaunchRerunTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  ROUTE = "animichi.com/catalog/admin/launch-slot"

  def setup
    @workflow = RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/catalog-launch-rerun.yml"))
    @job = @workflow.fetch("jobs").fetch("rerun")
    @steps = @job.fetch("steps")
  end

  def test_manual_production_only
    events = RepositoryYaml.triggers(@workflow)
    assert_equal ["workflow_dispatch"], events.keys
    inputs = events.dig("workflow_dispatch", "inputs")
    assert_equal %w[expected_attempt reason slot utc_day], inputs.keys.sort
    assert_equal %w[a b c], inputs.dig("slot", "options")
    assert_equal "number", inputs.dig("expected_attempt", "type")
    assert_equal({}, @workflow["permissions"])
    assert_equal({ "contents" => "read", "id-token" => "write" }, @job["permissions"])
    assert_equal "${{ github.repository == 'lifeodyssey/animichi' && github.ref == 'refs/heads/main' }}", @job["if"]
    assert_equal ["production", 20, "ubuntu-latest"], @job.values_at("environment", "timeout-minutes", "runs-on")
    assert_equal({ "group" => "catalog-launch-rerun", "cancel-in-progress" => false }, @job["concurrency"])
    assert_equal ["rerun"], @workflow.dig("jobs", "alert-failure", "needs")
  end

  def test_pinned_actions_and_env
    uses = @steps.select { |step| step["uses"] }
    uses.each { |step| assert_match(/@[a-f0-9]{40}\z/, step["uses"]) }
    assert_equal false, uses.first.dig("with", "persist-credentials")
    esc = uses.find { |step| step["uses"].start_with?("pulumi/esc-action@") }
    assert_equal "CATALOG_ADMIN_TOKEN", esc.dig("with", "export-environment-variables")
    assert_equal "lifeodyssey/animichi/prod", esc.dig("with", "environment")
    @steps.each { |step| refute_includes step["run"].to_s, "${{" }
    step = @steps.find { |s| s["run"] == "node .github/scripts/release/launch-rerun-request.mjs" }
    %w[inputs.utc_day inputs.slot inputs.reason inputs.expected_attempt github.actor github.run_id].each do |value|
      assert_includes step["env"].values, "${{ #{value} }}"
    end
    assert_equal "https://#{ROUTE}", step.dig("env", "LAUNCH_URL")
    assert_includes File.read(File.join(ROOT, "workers/catalog/wrangler.toml")), %(routes = ["#{ROUTE}"])
    assert_includes File.read(File.join(ROOT, ".github/scripts/release/record-catalog-receipt.mjs")), "'#{ROUTE}'"
  end
end
