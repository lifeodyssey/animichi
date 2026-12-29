# SUT: .github/workflows/catalog-prod-deploy.yml (ADR 0015)
require "minitest/autorun"
require_relative "repository-yaml"

class CatalogProdDeployTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  CHECK = "node .github/scripts/release/record-catalog-receipt.mjs"
  REFUSE = "ruby .github/scripts/release/refuse-during-promotion.rb"
  ACCESS = "release/foundation/infra/database-access"
  READS = { "contents" => "read", "actions" => "read" }.freeze
  CALL = "$/.github/actions/call-migrator"

  def setup
    @workflow = load_workflow("catalog-prod-deploy")
    @jobs = @workflow.fetch("jobs")
    @select = @jobs.fetch("select")
    @deploy = @jobs.fetch("deploy-catalog")
    @steps = @deploy.fetch("steps")
    @cd = load_workflow("cd").fetch("jobs")
  end

  def load_workflow(name)
    RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/#{name}.yml"))
  end

  def test_manual_main_only_and_least_privilege
    events = RepositoryYaml.triggers(@workflow)
    assert_equal ["workflow_dispatch"], events.keys
    inputs = events.dig("workflow_dispatch", "inputs")
    assert_equal %w[artifact_id staging_receipt_id], inputs.keys
    inputs.each_value { |input| assert_equal [true, "string"], input.values_at("required", "type") }
    assert_equal %w[select deploy-catalog alert-failure], @jobs.keys
    assert_equal({ "contents" => "read" }, @workflow.fetch("permissions"))
    assert_equal READS, @select.fetch("permissions")
    assert_equal READS.merge("id-token" => "write"), @deploy.fetch("permissions")
    assert_equal @cd.dig("select", "if"), @select.fetch("if")
    assert_equal ["select"], @deploy.fetch("needs")
    assert_includes @deploy.fetch("if"), "needs.select.result == 'success'"
    assert_equal ["Catalog production / deploy", "production"], @deploy.values_at("name", "environment")
    assert_equal({ "group" => "catalog-prod-deploy", "cancel-in-progress" => false }, @deploy.fetch("concurrency"))
    refute_match(/secrets\.|publish-services|retire-|production-topology|release\/(users|api|web)\//, @workflow.to_s)
  end

  def test_actions_and_the_entire_alert_follow_cd
    allowed = @cd.values.flat_map { |job| job.fetch("steps").filter_map { |s| s["uses"] } }
    @jobs.each_value do |job|
      job.fetch("steps").filter_map { |s| s["uses"] }.each { |action| assert_includes allowed, action }
    end
    assert_equal @cd.fetch("alert-failure").merge("needs" => %w[select deploy-catalog]), @jobs.fetch("alert-failure")
  end

  def test_refuses_before_checkout_and_rechecks_both_digests_after_approval
    assert_equal @cd.dig("promote-production", "steps", 0), @steps.first
    assert_includes @steps.first.fetch("run"), "for key in MIGRATOR_PRODUCTION_URL; do"
    topology = load_workflow("production-topology").fetch("jobs")
    assert_equal topology.dig("select", "steps"), @select.fetch("steps")
    assert_includes @select.fetch("steps").map { |s| s["run"] }, REFUSE
    verify = topology.dig("apply-topology", "steps").take_while { |s| !s["run"].to_s.include?("verify-config.mjs") }
    assert_equal topology.dig("select", "outputs"), @select.fetch("outputs").except("source_sha")
    assert_equal verify, @steps.drop(1).take(verify.length)
    assert_equal ["node .github/scripts/release/verify-config.mjs", "#{CHECK} --check"],
                 @steps.drop(1 + verify.length).take(2).map { |s| s["run"] }
    refute @steps.any? { |step| step.key?("if") }
  end

  def test_credentials_and_the_only_pulumi_update
    setup = @cd.dig("promote-production", "steps")
    start = setup.index { |s| s.dig("with", "pulumi-version-file") }
    stop = setup.index { |s| s.dig("with", "command") == "up" }
    checked = @steps.index { |s| s["run"] == "#{CHECK} --check" }
    assert_equal setup[start...stop], @steps.slice(checked + 1, stop - start)
    open = @steps.index { |s| s.dig("with", "export-environment-variables") }
    assert_equal({ "environment" => "lifeodyssey/animichi/prod", "export-environment-variables" => "CLOUDFLARE_API_TOKEN" },
                 @steps.fetch(open).fetch("with"))
    assert_includes @steps.fetch(open + 1).fetch("run"), "for key in CLOUDFLARE_API_TOKEN; do"
    updates = @steps.select { |s| s.dig("with", "command") }
    assert_equal [{ "command" => "up", "work-dir" => ACCESS, "stack-name" => "lifeodyssey/prod", "suppress-outputs" => true }],
                 updates.map { |s| s.fetch("with") }
    assert_equal REFUSE, @steps.fetch(@steps.index(updates.first) - 1).fetch("run")
  end

  def test_exact_publications_and_migration_order_before_readback
    steps = @jobs.values.flat_map { |job| job.fetch("steps") }
    deploys = steps.select { |s| s["run"].to_s.include?("wrangler") }
    expected = %w[migrator catalog].map do |unit|
      %(pnpm exec wrangler deploy --no-bundle --config release/#{unit}/wrangler.json --env production --tag "sha-$SOURCE_SHA")
    end
    assert_equal expected, deploys.map { |s| s.fetch("run") }
    assert_equal "${{ needs.select.outputs.source_sha }}", @deploy.dig("env", "SOURCE_SHA")
    assert_equal "${{ steps.selection.outputs.source_sha }}", @select.dig("outputs", "source_sha")
    calls = @steps.select { |s| s["uses"] == CALL }
    assert_equal %w[schema-preflight migrate-through-worker verify-catalog-schema], calls.map { |s| s.dig("with", "client") }
    calls.each do |s|
      assert_equal ["production", "${{ vars.MIGRATOR_PRODUCTION_URL }}"], s.fetch("with").values_at("environment", "migrator-url")
    end
    apply = @steps.index { |s| s.dig("with", "command") == "up" }
    assert_equal [deploys.first, *calls, deploys.last], @steps.slice(apply + 1, 5)
    assert_equal 8, @steps.length - apply
    assert_equal CHECK, @steps.fetch(apply + 6).fetch("run")
    assert_equal ["catalog-receipt.json", "error"], @steps.last.fetch("with").values_at("path", "if-no-files-found")
  end
end
