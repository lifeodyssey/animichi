# SUT: junit-reports.test.rb against workspace manifests that lose a JUnit reporter.
require "minitest/autorun"
require "fileutils"
require "open3"
require "tmpdir"
require_relative "junit_reports"

class JunitReportsMutationTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = File.join(__dir__, "junit-reports.test.rb")

  def test_rejects_a_vitest_run_without_its_junit_reporter
    reject_missing_reporter("apps/web", "--reporter=junit", "expected one junit reporter")
  end

  def test_rejects_a_node_run_without_its_junit_reporter
    reject_missing_reporter("apps/anitabi-egress", "--test-reporter=junit", "pair every Node reporter with a destination")
  end

  private

  def reject_missing_reporter(package, reporter, diagnostic)
    Dir.mktmpdir("junit-workspace-") do |root|
      copy_manifests(root)
      manifest = File.join(root, package, "package.json")
      source = File.read(manifest)
      assert_includes source, " #{reporter} "
      File.write(manifest, source.sub(" #{reporter} ", " "))
      assert_contract_refuses(root, "#{package}:test: #{diagnostic}")
    end
  end

  def copy_manifests(root)
    FileUtils.cp(File.join(ROOT, "pnpm-workspace.yaml"), root)
    JunitWorkspace.new(ROOT).directories.each do |directory|
      FileUtils.mkdir_p(File.join(root, directory))
      FileUtils.cp(File.join(ROOT, directory, "package.json"), File.join(root, directory))
    end
  end

  def assert_contract_refuses(root, diagnostic)
    output, status = Open3.capture2e({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby, CONTRACT)
    assert_equal 1, status.exitstatus, output
    assert_match(/\b[1-9]\d* failures?, 0 errors, 0 skips\b/, output)
    assert_includes output, diagnostic
  end
end
