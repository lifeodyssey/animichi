# SUT: the workspaces the hold-back register covers — `HoldBacks.workspaces` in
# dependency_hold_backs.rb — and the check in dependency-hold-backs.test.rb that the committed
# snapshot was derived over exactly those. A workspace of its own is a directory with a
# `pnpm-workspace.yaml` of its own that no `packages:` member of the repository's names: pnpm takes
# the nearest workspace manifest above a directory as its workspace root, so that directory installs
# from a lockfile of its own and its pins fall behind like the root's. The register finds them among
# the repository's own files as git sees them instead of a list, so one added later is derived and
# checked like the rest, and the contract names it until a refresh records it. Each probe builds the
# fixture repository of hold_back_fixture_repository.rb in a throwaway directory and reads the
# register there; the committed files are never written to.
require "minitest/autorun"
require "fileutils"
require "open3"
require_relative "dependency_hold_backs"
require_relative "hold_back_fixture_repository"

# The contract, run against a fixture repository as CI runs it: whether it passed, and what it printed.
class HoldBackContractRun
  attr_reader :output

  def initialize(repository)
    contract = File.join(repository.root, HoldBackFixtureRepository::CONTRACT)
    out, err, @status = Open3.capture3({ "TEST_REPOSITORY_ROOT" => repository.root }, RbConfig.ruby, contract)
    @output = out + err
  end

  def passed?
    @status.success?
  end
end

# Which directories hold a workspace of their own: after the repository's, each with a workspace
# manifest no member of the repository's names. What the register cannot read is refused rather than
# half-read: a lockfile beside no workspace manifest, and a root that is no git repository.
class DependencyHoldBackWorkspacesTest < Minitest::Test
  # Directories that can hold a workspace manifest and a lockfile without being a workspace of their
  # own: a member of the repository's workspace, a test's fixture, and a dependency's files.
  LOOKALIKES = %w[workers/api test/repo-config/fixtures/sample-tree node_modules/sample-package].freeze

  # Only a workspace of its own joins the repository's, which stays first: the member, the fixture
  # and the dependency each hold both files here, and none of them is one. A second member holds a
  # lockfile alone, which pnpm never reads (a member installs from the repository's lockfile) and the
  # register reads that member's manifest through the repository's workspace, so it is not refused.
  def test_covers_the_repository_first_then_each_workspace_of_its_own_and_nothing_else
    HoldBackFixtureRepository.open do |repository|
      repository.hold("tools/standalone", ["pnpm-workspace.yaml"])
      %w[workers/api workers/users].each { |member| repository.write(File.join(member, "package.json"), "{}") }
      LOOKALIKES.each { |dir| repository.hold(dir) }
      repository.hold("workers/users", ["pnpm-lock.yaml"])
      assert_equal [".", "infra/database-access", "tools/standalone"], HoldBacks.workspaces(repository.root).map(&:dir)
    end
  end

  # A lockfile beside no workspace manifest of its own is an install pnpm makes only under
  # `--ignore-workspace` (otherwise it installs that directory as part of the repository's
  # workspace), which the register cannot read, so the contract refuses it by name.
  def test_rejects_a_lockfile_beside_no_workspace_manifest_of_its_own
    HoldBackFixtureRepository.open do |repository|
      repository.hold("tools/lockfile-only", ["pnpm-lock.yaml"])
      run = HoldBackContractRun.new(repository)
      refute run.passed?, "a lockfile the register cannot read must fail the contract"
      assert_includes run.output, "tools/lockfile-only/pnpm-lock.yaml"
    end
  end

  # A root git does not know has no files git sees, so it is refused rather than read as a tree with no
  # workspace of its own, which a refresh would write into the snapshot.
  def test_refuses_a_root_that_is_not_a_git_repository
    HoldBackFixtureRepository.open do |repository|
      FileUtils.rm_rf(File.join(repository.root, ".git"))
      error = assert_raises(RuntimeError) { HoldBacks.workspaces(repository.root) }
      assert_includes error.message, "git ls-files failed in #{repository.root}"
    end
  end
end

# Where the register looks for them: among the repository's own files as git sees them, tracked or
# untracked and not ignored, as they stand on disk. A hidden directory is looked in like any other.
class DependencyHoldBackRepositoryFilesTest < Minitest::Test
  def discovered(repository)
    HoldBacks.workspaces(repository.root).map(&:dir)
  end

  # Tracked in a hidden directory, a workspace of its own is the repository's like any other.
  def test_covers_a_tracked_workspace_of_its_own_in_a_hidden_directory
    HoldBackFixtureRepository.open do |repository|
      repository.hold(".tools/standalone")
      repository.git("add", ".tools/standalone")
      assert_equal [".", ".tools/standalone", "infra/database-access"], discovered(repository)
    end
  end

  # A nested worktree is another repository's checkout wherever it sits: this one sits at a plain
  # path that no ignore rule covers, unlike the repository's `.worktrees/`, so a walk of the tree reads it.
  def test_does_not_cover_a_nested_worktree
    HoldBackFixtureRepository.open do |repository|
      repository.nest_worktree("checkouts/sibling")
      assert_equal [".", "infra/database-access"], discovered(repository)
    end
  end

  # The release tree seal-foundation.sh seals copies the repository's workspace and
  # infra/database-access's, each with its lockfile, under `release/`, which the repository ignores.
  def test_does_not_cover_a_generated_copy_the_repository_ignores
    HoldBackFixtureRepository.open do |repository|
      repository.write(".gitignore", "/release/\n")
      %w[release/foundation release/foundation/infra/database-access].each { |dir| repository.hold(dir) }
      assert_equal [".", "infra/database-access"], discovered(repository)
    end
  end

  # A workspace manifest deleted from the working tree is gone before its deletion is committed.
  def test_does_not_cover_a_workspace_deleted_but_not_yet_committed
    HoldBackFixtureRepository.open do |repository|
      repository.git("add", "--all")
      File.delete(File.join(repository.root, "infra/database-access/pnpm-workspace.yaml"))
      assert_equal ["."], discovered(repository)
    end
  end
end

# The contract's check that the committed snapshot was derived over exactly the workspaces found.
class DependencyHoldBackCoverageTest < Minitest::Test
  def test_accepts_a_repository_whose_snapshot_covers_its_workspaces
    HoldBackFixtureRepository.open do |repository|
      run = HoldBackContractRun.new(repository)
      assert run.passed?, "the fixture repository must pass as built:\n#{run.output}"
    end
  end

  # A workspace of its own the snapshot was never derived over holds pins nobody derived and nothing
  # checks, so the contract names it rather than passing a register that never looked there.
  def test_rejects_a_workspace_of_its_own_the_snapshot_does_not_cover
    HoldBackFixtureRepository.open do |repository|
      repository.hold("tools/standalone", ["pnpm-workspace.yaml"])
      run = HoldBackContractRun.new(repository)
      refute run.passed?, "a workspace of its own outside the snapshot must fail the contract"
      assert_includes run.output, "add workspace tools/standalone — refresh the register"
    end
  end

  # Both directions, worded as the refresh's drift report words a pin: a workspace only the tree
  # holds is one to add, and one only the snapshot records is one to drop.
  def test_the_coverage_drift_adds_a_workspace_the_snapshot_lacks_and_drops_one_the_tree_lost
    assert_equal ["add workspace tools/standalone", "drop workspace infra/retired"],
                 HoldBacks.coverage_drift([".", "infra/retired"], [".", "tools/standalone"])
  end
end
