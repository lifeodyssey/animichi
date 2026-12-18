# SUT: pr-verification-test-results.test.rb against broken Codecov upload steps in a temporary workflow.
require "minitest/autorun"
require "fileutils"
require "open3"
require "tmpdir"

class PrVerificationTestResultsMutationTest < Minitest::Test
  WORKFLOW = ".github/workflows/pr-verification.yml"
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = File.join(__dir__, "pr-verification-test-results.test.rb")
  PUBLISH = /(^      - name: Publish test results\n(?:^        .+\n|^          .+\n)+)/

  def test_rejects_a_publish_that_would_skip_failed_gates
    needle = "!cancelled() && "
    reject_publish_mutation(needle, "", "affected: publish must use !cancelled()")
  end

  def test_rejects_a_publish_that_suppresses_an_upload_error
    reject_publish_mutation("fail_ci_if_error: true", "fail_ci_if_error: false", "affected: publish fail_ci_if_error")
  end

  private

  def reject_publish_mutation(needle, replacement, diagnostic)
    source = File.read(File.join(ROOT, WORKFLOW))
    publish = source[PUBLISH, 1]
    refute_nil publish, "missing Publish test results step to mutate"
    assert_includes publish, needle
    Dir.mktmpdir("test-results-workflow-") do |root|
      path = File.join(root, WORKFLOW)
      FileUtils.mkdir_p(File.dirname(path))
      File.write(path, source.sub(publish, publish.sub(needle, replacement)))
      assert_contract_refuses(root, diagnostic)
    end
  end

  def assert_contract_refuses(root, diagnostic)
    output, status = Open3.capture2e({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby, CONTRACT)
    assert_equal 1, status.exitstatus, output
    assert_match(/\b1 failures?, 0 errors, 0 skips\b/, output)
    assert_includes output, diagnostic
  end
end
