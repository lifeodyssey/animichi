# SUT: the workspaces the hold-back register covers — `HoldBacks.workspaces` in
# dependency_hold_backs.rb — and the check in dependency-hold-backs.test.rb that the committed
# snapshot was derived over exactly those. A workspace of its own is a directory with a
# `pnpm-workspace.yaml` of its own that no `packages:` member of the repository's names: pnpm takes
# the nearest workspace manifest above a directory as its workspace root, so that directory installs
# from a lockfile of its own and its pins fall behind like the root's. The register finds them in the
# tree instead of a list, so one added later is derived and checked like the rest, and the contract
# names it until a refresh records it. Each probe builds a fixture repository in a throwaway
# directory and runs the copied contract against it; the committed files are never written to.
require "minitest/autorun"
require "fileutils"
require "json"
require "open3"
require "tmpdir"
require_relative "dependency_hold_backs"

class DependencyHoldBackWorkspacesTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = "test/repo-config/dependency-hold-backs.test.rb"
  READERS = %w[test/repo-config/dependency_hold_backs.rb test/repo-config/npm_range.rb].freeze
  LOCKFILE = "pnpm-lock.yaml"
  DATABASE_ACCESS = "infra/database-access"
  STANDALONE = "tools/standalone"
  # Directories that can hold a workspace manifest and a lockfile without being a workspace of their
  # own: a member of the repository's workspace, a test's fixture, and a dependency's files.
  LOOKALIKES = %w[workers/api test/repo-config/fixtures/sample-tree node_modules/sample-package].freeze

  def write(root, relative, text)
    FileUtils.mkdir_p(File.dirname(File.join(root, relative)))
    File.write(File.join(root, relative), text)
  end

  # A workspace manifest at `dir` that names no member.
  def hold_workspace(root, dir)
    write(root, File.join(dir, HoldBacks::WORKSPACE_MANIFEST), "packages: []\n")
  end

  # A lockfile at `dir`, as an install pnpm makes there writes it.
  def hold_lockfile(root, dir)
    write(root, File.join(dir, LOCKFILE), "lockfileVersion: '9.0'\n")
  end

  # A workspace manifest and a lockfile at `dir`: what an install pnpm makes there leaves behind.
  def hold_install(root, dir)
    hold_workspace(root, dir)
    hold_lockfile(root, dir)
  end

  # The fixture repository: the contract and its readers, the repository's workspace with a member
  # glob and the release-age gate the contract reads, infra/database-access's workspace, and a
  # snapshot derived over both that holds no hold-back, so the contract has nothing to report.
  def with_fixture_repository
    Dir.mktmpdir("hold-back-workspaces-") do |root|
      ([CONTRACT] + READERS).each { |relative| write(root, relative, File.read(File.join(ROOT, relative))) }
      write(root, HoldBacks::WORKSPACE_MANIFEST, "packages:\n  - \"workers/*\"\nminimumReleaseAge: 1440\n")
      hold_workspace(root, DATABASE_ACCESS)
      write(root, HoldBacks::FIXTURE, JSON.generate("refreshed" => "2026-12-05", "command" => "pnpm outdated -r --format json",
                                                    "workspaces" => [".", DATABASE_ACCESS], "holdbacks" => []))
      yield root
    end
  end

  def contract_run(root)
    out, err, status = Open3.capture3({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby, File.join(root, CONTRACT))
    [status, out + err]
  end

  def reject_tree(root, label, named)
    status, output = contract_run(root)
    refute status.success?, "mutation survived: #{label}"
    assert_includes output, named, "mutation must name its subject: #{label}"
  end

  def test_accepts_a_repository_whose_snapshot_covers_its_workspaces
    with_fixture_repository do |root|
      status, output = contract_run(root)
      assert status.success?, "the fixture repository must pass as built:\n#{output}"
    end
  end

  # A workspace of its own the snapshot was never derived over holds pins nobody derived and nothing
  # checks, so the contract names it rather than passing a register that never looked there.
  def test_rejects_a_workspace_of_its_own_the_snapshot_does_not_cover
    with_fixture_repository do |root|
      hold_workspace(root, STANDALONE)
      reject_tree(root, "a workspace of its own outside the snapshot", "add workspace #{STANDALONE} — refresh the register")
    end
  end

  # Only a workspace of its own joins the repository's, which stays first: the member, the fixture
  # and the dependency each hold both files here, and none of them is one. A second member holds a
  # lockfile alone, which pnpm never reads (a member installs from the repository's lockfile) and the
  # register reads that member's manifest through the repository's workspace, so it is not refused.
  def test_covers_the_repository_first_then_each_workspace_of_its_own_and_nothing_else
    with_fixture_repository do |root|
      hold_workspace(root, STANDALONE)
      %w[workers/api workers/users].each { |member| write(root, File.join(member, "package.json"), "{}") }
      LOOKALIKES.each { |dir| hold_install(root, dir) }
      hold_lockfile(root, "workers/users")
      assert_equal [".", DATABASE_ACCESS, STANDALONE], HoldBacks.workspaces(root).map(&:dir)
    end
  end

  # A lockfile beside no workspace manifest of its own is an install pnpm makes only under
  # `--ignore-workspace` (otherwise it installs that directory as part of the repository's
  # workspace), which the register cannot read, so the contract refuses it by name.
  def test_rejects_a_lockfile_beside_no_workspace_manifest_of_its_own
    with_fixture_repository do |root|
      hold_lockfile(root, "tools/lockfile-only")
      reject_tree(root, "a lockfile the register cannot read", "tools/lockfile-only/#{LOCKFILE}")
    end
  end

  # Both directions, worded as the refresh's drift report words a pin: a workspace only the tree
  # holds is one to add, and one only the snapshot records is one to drop.
  def test_the_coverage_drift_adds_a_workspace_the_snapshot_lacks_and_drops_one_the_tree_lost
    assert_equal ["add workspace #{STANDALONE}", "drop workspace infra/retired"],
                 HoldBacks.coverage_drift([".", "infra/retired"], [".", STANDALONE])
  end
end
