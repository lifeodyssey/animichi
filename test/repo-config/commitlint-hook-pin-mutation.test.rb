# SUT: commitlint-hook-pin.test.rb — that every drift between the commit-msg hook's pinned commitlint
# versions and the lockfile is rejected and names the package, so the contract cannot pass vacuously.
#
# The fixtures are mutated by YAML STRUCTURE, not by a text pattern: each probe parses the real config
# (or lockfile), edits the commitlint hook's additional_dependencies by package name — or the root
# importer's resolved version — and re-serializes. A regex over the raw file would couple this test to
# one layout (a flow list, double quotes, a leading comma), so re-indenting the real config to a block
# list or reordering its pins would break the probe although no version changed. The two reformatting
# regressions at the end pin that down.
require "minitest/autorun"
require "fileutils"
require "open3"
require "psych"
require "tmpdir"

class CommitlintHookPinMutationTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = "test/repo-config/commitlint-hook-pin.test.rb"
  CONFIG = ".pre-commit-config.yaml"
  LOCKFILE = "pnpm-lock.yaml"
  HOOK_ID = "commitlint"
  COMMITLINT = "commitlint"
  CONFIG_CONVENTIONAL = "@commitlint/config-conventional"
  # The contract names a package one of two ways: a drift says "pins <name> at", a dropped pin says
  # "no longer pins <name>". "commitlint" is a substring of the scoped name and of the class name, so
  # each probe asserts its own package's full phrase and refutes the other's.
  COMMITLINT_DRIFT = "pins commitlint at"
  CONFIG_DRIFT = "pins @commitlint/config-conventional at"
  CONFIG_DROPPED = "no longer pins @commitlint/config-conventional"

  def real(relative)
    File.read(File.join(ROOT, relative))
  end

  def commitlint_hook(doc)
    hook = doc.fetch("repos").flat_map { |repo| repo.fetch("hooks", []) }.find { |h| h["id"] == HOOK_ID }
    hook || raise("the fixture has no #{HOOK_ID} hook")
  end

  def pin_index(deps, name)
    deps.index { |spec| spec.rpartition("@").first == name } || raise("#{name} is not pinned")
  end

  def drift_pin(deps, name)
    deps[pin_index(deps, name)] += "-drifted"
  end

  def drop_pin(deps, name)
    deps.delete_at(pin_index(deps, name))
  end

  # Re-serialize the config after the block edits the hook's additional_dependencies in place; an
  # identity block { |deps| deps } changes only the layout — Psych re-emits the list in block style.
  def edited_config(source = real(CONFIG))
    doc = Psych.safe_load(source, aliases: true)
    yield commitlint_hook(doc).fetch("additional_dependencies")
    Psych.dump(doc)
  end

  # Append -drifted to the version pnpm-lock.yaml resolves for `name` in the root importer, reading
  # whichever dependency group holds it (as the contract does), then re-serialize the two documents.
  def drifted_lockfile(name)
    docs = real(LOCKFILE).split(/^---\n/).reject { |part| part.strip.empty? }
                         .map { |part| Psych.safe_load(part, aliases: true) }
    importer = docs.find { |d| d.fetch("importers", {}).length > 1 }.fetch("importers").fetch(".")
    entry = importer.values_at("dependencies", "devDependencies", "optionalDependencies")
                    .compact.map { |group| group[name] }.compact.fetch(0)
    entry["version"] += "-drifted"
    docs.map { |d| Psych.dump(d) }.join
  end

  def run_against(config_text, lockfile_text)
    Dir.mktmpdir("commitlint-hook-pin-mutation-") do |root|
      FileUtils.mkdir_p(File.dirname(File.join(root, CONTRACT)))
      File.write(File.join(root, CONTRACT), real(CONTRACT))
      File.write(File.join(root, CONFIG), config_text)
      File.write(File.join(root, LOCKFILE), lockfile_text)
      out, err, status = Open3.capture3({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby, File.join(root, CONTRACT))
      yield(out + err, status)
    end
  end

  def assert_rejected(config_text, lockfile_text, label, named, unnamed)
    run_against(config_text, lockfile_text) do |output, status|
      refute status.success?, "mutation survived: #{label}\n#{output}"
      assert_includes output, named, "must name the drifted package: #{label}"
      refute_includes output, unnamed, "named the wrong package: #{label}"
    end
  end

  def assert_accepted(config_text, lockfile_text, label)
    run_against(config_text, lockfile_text) do |output, status|
      assert status.success?, "an equivalent reformatting was rejected: #{label}\n#{output}"
    end
  end

  def test_rejects_a_hook_commitlint_pin_that_drifted_from_the_lockfile
    assert_rejected(edited_config { |deps| drift_pin(deps, COMMITLINT) }, real(LOCKFILE),
                    "hook commitlint pin drifted", COMMITLINT_DRIFT, CONFIG_DRIFT)
  end

  def test_rejects_a_hook_config_conventional_pin_that_drifted_from_the_lockfile
    assert_rejected(edited_config { |deps| drift_pin(deps, CONFIG_CONVENTIONAL) }, real(LOCKFILE),
                    "hook config-conventional pin drifted", CONFIG_DRIFT, COMMITLINT_DRIFT)
  end

  def test_rejects_a_lockfile_resolution_the_hook_pin_no_longer_matches
    assert_rejected(real(CONFIG), drifted_lockfile(CONFIG_CONVENTIONAL),
                    "lockfile config-conventional moved without the hook", CONFIG_DRIFT, COMMITLINT_DRIFT)
  end

  def test_rejects_a_hook_that_dropped_a_pinned_package
    assert_rejected(edited_config { |deps| drop_pin(deps, CONFIG_CONVENTIONAL) }, real(LOCKFILE),
                    "hook dropped config-conventional", CONFIG_DROPPED, COMMITLINT_DRIFT)
  end

  # Regressions: the two equivalent reformattings the review reproduced. Each must leave the contract
  # green (the data is unchanged), and must not break the drop probe — the pin is still caught by name.
  def test_accepts_a_block_list_reformatting_of_the_pins
    assert_accepted(edited_config { |deps| deps }, real(LOCKFILE), "block-list additional_dependencies")
  end

  def test_accepts_a_reordered_pin_list
    assert_accepted(edited_config { |deps| deps.reverse! }, real(LOCKFILE), "reordered additional_dependencies")
  end

  def test_rejects_a_dropped_pin_under_a_block_list_reformatting
    block_list = edited_config { |deps| deps }
    assert_rejected(edited_config(block_list) { |deps| drop_pin(deps, CONFIG_CONVENTIONAL) },
                    real(LOCKFILE), "dropped pin under a block-list reformatting", CONFIG_DROPPED, COMMITLINT_DRIFT)
  end

  def test_rejects_a_dropped_pin_under_a_reordered_list
    reordered = edited_config { |deps| deps.reverse! }
    assert_rejected(edited_config(reordered) { |deps| drop_pin(deps, CONFIG_CONVENTIONAL) },
                    real(LOCKFILE), "dropped pin under a reordered list", CONFIG_DROPPED, COMMITLINT_DRIFT)
  end
end
