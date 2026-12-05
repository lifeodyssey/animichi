# SUT: the commitlint and @commitlint/config-conventional versions the commit-msg hook pins in
# .pre-commit-config.yaml's additional_dependencies, read against the versions pnpm-lock.yaml
# resolves for the same two packages in the root importer.
#
# package.json declares both packages as a range, and Dependabot refreshes the manifest and the
# lockfile without touching the hook, which pins exact versions; the hook can fall behind with
# nothing reporting it (pre-push and CI run the workspace commitlint, which proves they agree with
# each other, not that the hook still matches). This reads the hook's pin and the lockfile's resolved
# version for each package — never a hardcoded version, never package.json's range — and names the
# package whose two versions have drifted.
require "minitest/autorun"
require "psych"

class CommitlintHookPinTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  CONFIG = ".pre-commit-config.yaml"
  LOCKFILE = "pnpm-lock.yaml"
  HOOK_ID = "commitlint"
  ROOT_IMPORTER = "."

  # The commit-msg hook lives in a `repo: local` block; find it by id across every block, so
  # reordering the file or renaming a neighbouring hook cannot misread it.
  def hook_pins
    repos = Psych.safe_load(File.read(File.join(ROOT, CONFIG)), aliases: true).fetch("repos")
    hook = repos.flat_map { |repo| repo.fetch("hooks", []) }.find { |candidate| candidate["id"] == HOOK_ID }
    refute_nil hook, "#{CONFIG} no longer defines a #{HOOK_ID} hook; this contract has lost its subject"
    # additional_dependencies reads "name@version"; a scoped name keeps its own leading @, so the
    # version is whatever follows the last @.
    hook.fetch("additional_dependencies").to_h { |spec| spec.rpartition("@").values_at(0, 2) }
  end

  # pnpm 12 writes pnpm-lock.yaml as two YAML documents — pnpm's own environment lock, whose one
  # importer is `.`, then the workspace lock, which lists every workspace package. Split on the
  # document marker and load each; the workspace lock is the one whose importers number more than one.
  def importer
    documents = File.read(File.join(ROOT, LOCKFILE)).split(/^---\n/).reject { |part| part.strip.empty? }
    locks = documents.map { |part| Psych.safe_load(part, aliases: true) }
                     .select { |document| document.fetch("importers", {}).length > 1 }
    assert_equal 1, locks.length, "#{LOCKFILE} holds #{locks.length} documents that list the workspace importers"
    locks.first.fetch("importers").fetch(ROOT_IMPORTER)
  end

  # What pnpm resolved the range to, from whichever dependency group declares the package. pnpm
  # appends the peer set it built against in parentheses (commitlint carries one); the resolved
  # version is the part before it.
  def resolved_version(name)
    groups = importer.values_at("dependencies", "devDependencies", "optionalDependencies").compact
    entry = groups.map { |group| group[name] }.compact.first
    refute_nil entry, "#{LOCKFILE} importer '#{ROOT_IMPORTER}' no longer resolves #{name}"
    entry.fetch("version").split("(", 2).first
  end

  def hook_version(name)
    version = hook_pins[name]
    refute_nil version, "the commit-msg hook no longer pins #{name}; restore it in additional_dependencies"
    version
  end

  def assert_hook_tracks_lockfile(name)
    pinned = hook_version(name)
    resolved = resolved_version(name)
    assert_equal resolved, pinned,
                 "the commit-msg hook pins #{name} at #{pinned}, but #{LOCKFILE} resolves #{name} at " \
                 "#{resolved}; Dependabot moves the lockfile but not the hook — set the hook's " \
                 "additional_dependencies for #{name} to #{resolved}"
  end

  def test_the_hook_pins_the_commitlint_the_lockfile_resolves
    assert_hook_tracks_lockfile("commitlint")
  end

  def test_the_hook_pins_the_config_conventional_the_lockfile_resolves
    assert_hook_tracks_lockfile("@commitlint/config-conventional")
  end
end
