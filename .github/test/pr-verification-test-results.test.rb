# SUT: pr-verification.yml collects and publishes JUnit files after both successful and failed gates.
require "minitest/autorun"
require_relative "repository-yaml"

class PrVerificationTestResultsTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  WORKFLOW = File.join(ROOT, ".github/workflows/pr-verification.yml")
  CODECOV = "codecov/codecov-action@303a32d7a59b442fa8d48b6a1cc6825c09c847a5"
  JOBS = {
    "affected" => ["Run the package's own gates", "${{ matrix.package }}"],
    "e2e" => ["Run the browser package's own gates", "animichi-e2e"]
  }.freeze

  def setup
    @source = File.read(WORKFLOW)
    @jobs = RepositoryYaml.parse(@source).fetch("jobs")
  end

  def test_test_results_jobs_document_their_oidc_permission
    JOBS.each_key do |job|
      assert_equal "write", @jobs.dig(job, "permissions", "id-token"), "#{job}: Codecov needs job-level OIDC"
      source = @source[/^  #{job}:\n.*?(?=^  \S|\z)/m]
      assert_match(/^      id-token: write\s+# [^\n]*codecov/i, source, "#{job}: document the Codecov OIDC grant")
    end
  end

  def test_collection_runs_after_the_gates_even_if_they_failed
    JOBS.each do |job, (gates_name, _flag)|
      gates = step(job, gates_name)
      collect = step(job, "Collect test results")
      assert_equal "gates", gates["id"], job
      assert_equal "test_results", collect["id"], job
      assert_equal "${{ !cancelled() }}", collect["if"], "#{job}: collection must use !cancelled()"
      assert_equal "${{ steps.gates.outcome }}", collect.dig("env", "GATES_OUTCOME"), job
      assert_operator steps(job).index(gates), :<, steps(job).index(collect), job
    end
  end

  def test_publish_uses_tokenless_codecov_only_when_files_exist
    JOBS.each do |job, (_gates, flag)|
      publish = step(job, "Publish test results")
      assert_publish_inputs(job, publish, flag)
      assert_operator steps(job).index(step(job, "Collect test results")), :<, steps(job).index(publish), job
    end
  end

  def test_collection_targets_the_matrix_package_and_both_browser_reports
    affected = step("affected", "Collect test results")
    assert_equal "${{ matrix.package }}", affected.dig("env", "PACKAGE")
    assert_includes affected["run"], 'bash .github/scripts/collect-junit-reports.sh --package "$PACKAGE"'
    browser = step("e2e", "Collect test results")
    assert_match %r{bash \.github/scripts/collect-junit-reports\.sh\s+--required\b}, browser["run"]
    assert_includes browser["run"], "e2e/junit-results/unit.junit.xml"
    assert_includes browser["run"], "workers/api/junit-results/native-browser.junit.xml"
  end

  def test_the_archived_action_and_codecov_token_are_absent
    files = Dir.glob(File.join(ROOT, ".github/{workflows,actions}/**/*.{yml,yaml}"))
    refute_empty files
    files.each do |file|
      refute_match %r{codecov/test-results-action|\bCODECOV_TOKEN\b}i, File.read(file), file.delete_prefix("#{ROOT}/")
    end
  end

  def test_coverage_keeps_its_condition_inputs_and_order
    coverage = step("affected", "Publish coverage")
    assert_equal "${{ steps.coverage.outputs.file != '' }}", coverage["if"]
    assert_equal CODECOV, coverage["uses"]
    assert_equal({ "files" => "${{ steps.coverage.outputs.file }}", "flags" => "${{ matrix.package }}",
                   "fail_ci_if_error" => true, "use_oidc" => true }, coverage["with"])
    assert_order("affected", "Refuse a coverage report that measured nothing", "Resolve this package's coverage report",
                 "Publish coverage", "Collect test results", "Publish test results")
  end

  def test_browser_collection_follows_the_login_summary
    assert_order("e2e", "Report the live login proof as not-run in this lane", "Collect test results", "Publish test results")
  end

  private

  def steps(job) = @jobs.fetch(job).fetch("steps")

  def step(job, name)
    found = steps(job).find { |candidate| candidate["name"] == name }
    refute_nil found, "#{job}: missing #{name} step"
    found
  end

  def assert_order(job, *names)
    indices = names.map { |name| steps(job).index(step(job, name)) }
    assert_equal indices.sort, indices, "#{job}: expected steps in order #{names.join(', ')}"
  end

  def assert_publish_inputs(job, publish, flag)
    assert_equal "${{ !cancelled() && steps.test_results.outputs.files != '' }}", publish["if"],
                 "#{job}: publish must use !cancelled() and require collected files"
    assert_equal CODECOV, publish["uses"], job
    expected = { "files" => "${{ steps.test_results.outputs.files }}", "flags" => flag, "report_type" => "test_results",
                 "use_oidc" => true, "disable_search" => true, "fail_ci_if_error" => true }
    expected.each { |key, value| assert_equal value, publish.dig("with", key), "#{job}: publish #{key}" }
  end
end
