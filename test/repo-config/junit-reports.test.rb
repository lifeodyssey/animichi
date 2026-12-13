# SUT: package.json JUnit reports from the Node and Vitest scripts reached by PR verification.
require "minitest/autorun"
require_relative "junit_reports"

class JunitReportsTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

  def setup
    @workspace = JunitWorkspace.new(ROOT)
    @runs = @workspace.runs
  end

  def test_all_workspace_packages_contribute_reports
    assert_operator @workspace.directories.size, :>=, 14
    assert_operator @runs.size, :>=, 33
    assert_equal @workspace.directories.sort, @runs.map(&:package).uniq.sort
  end

  def test_node_pairs_reporters_and_creates_the_junit_directory
    @runs.grep(NodeJunitRun).each do |run|
      assert_equal run.reporters.size, run.destinations.size, "#{run.label}: pair every Node reporter with a destination"
      assert_equal "stdout", run.destination_for("spec"), "#{run.label}: spec reporter must go to stdout"
      assert_equal 1, run.reporters.count("junit"), "#{run.label}: expected one junit reporter"
      refute_nil run.destination, "#{run.label}: missing junit reporter destination"
      assert_includes run.created_directories, File.dirname(run.destination),
                      "#{run.label}: mkdir -p must create the junit report directory before Node starts"
    end
  end

  def test_vitest_keeps_the_default_reporter_and_enables_junit
    @runs.grep(VitestJunitRun).each do |run|
      assert_includes run.reporters, "default", "#{run.label}: missing default console reporter"
      assert_equal 1, run.reporters.count("junit"), "#{run.label}: expected one junit reporter"
    end
  end

  def test_destinations_are_unique_and_belong_to_the_script_package
    @runs.each { |run| assert_destination(run) }
    paths = @runs.map(&:destination)
    assert_equal paths.uniq, paths, "JUnit destinations would overwrite one another"
  end

  private

  def assert_destination(run)
    refute_nil run.destination, "#{run.label}: missing junit reporter destination"
    directory = Regexp.escape(File.join(ROOT, run.package, "junit-results"))
    assert_match %r{\A#{directory}/[^/,\s]+\.junit\.xml\z}, run.destination,
                 "#{run.label}: junit report must be in #{run.package}/junit-results"
  end
end
