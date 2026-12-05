# SUT: commitlint-hook-pin.test.rb — that every drift between the commit-msg hook's pinned commitlint
# versions and the lockfile is rejected and names the package, so the contract cannot pass vacuously.
# Each probe copies the contract and its inputs into a throwaway tree, mutates the copy, and runs the
# copied contract; the committed files are never written.
require "minitest/autorun"
require "fileutils"
require "open3"
require "tmpdir"

class CommitlintHookPinMutationTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = "test/repo-config/commitlint-hook-pin.test.rb"
  COPIES = [CONTRACT, ".pre-commit-config.yaml", "pnpm-lock.yaml"].freeze
  # The contract names the package in one of two shapes: a drift says "pins <name> at", a missing pin
  # says "no longer pins <name>". "commitlint" is a substring of "@commitlint/config-conventional", so
  # each probe asserts its own package's full phrase and refutes the other's — a bare "commitlint"
  # match would hold for either package and for the class name.
  COMMITLINT_DRIFT = "pins commitlint at"
  CONFIG_DRIFT = "pins @commitlint/config-conventional at"
  CONFIG_DROPPED = "no longer pins @commitlint/config-conventional"

  def copy_into(root, relative)
    path = File.join(root, relative)
    FileUtils.mkdir_p(File.dirname(path))
    File.write(path, File.read(File.join(ROOT, relative)))
  end

  def rewrite(root, relative, needle, replacement, label)
    path = File.join(root, relative)
    source = File.read(path)
    changed = source.sub(needle, replacement)
    refute_equal source, changed, "mutation needle missing: #{label}"
    File.write(path, changed)
  end

  def reject_tree(root, label, named, unnamed)
    out, err, status = Open3.capture3({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby,
                                      File.join(root, CONTRACT))
    output = out + err
    refute status.success?, "mutation survived: #{label}\n#{output}"
    assert_includes output, named, "mutation must name the drifted package: #{label}"
    refute_includes output, unnamed, "mutation named the wrong package: #{label}"
  end

  def mutate_tree(relative, needle, replacement, label, named, unnamed)
    Dir.mktmpdir("commitlint-hook-pin-mutation-") do |root|
      COPIES.each { |file| copy_into(root, file) }
      rewrite(root, relative, needle, replacement, label)
      reject_tree(root, label, named, unnamed)
    end
  end

  def test_rejects_a_hook_commitlint_pin_that_drifted_from_the_lockfile
    mutate_tree(".pre-commit-config.yaml", /"commitlint@[^"]+/, '\0-drifted',
                "hook commitlint pin bumped without the lockfile", COMMITLINT_DRIFT, CONFIG_DRIFT)
  end

  def test_rejects_a_hook_config_conventional_pin_that_drifted_from_the_lockfile
    mutate_tree(".pre-commit-config.yaml", %r{"@commitlint/config-conventional@[^"]+}, '\0-drifted',
                "hook config-conventional pin bumped without the lockfile", CONFIG_DRIFT, COMMITLINT_DRIFT)
  end

  def test_rejects_a_lockfile_resolution_the_hook_pin_no_longer_matches
    mutate_tree("pnpm-lock.yaml",
                %r{('@commitlint/config-conventional':\n\s+specifier: \S+\n\s+version: )(\S+)},
                '\1\2-drifted',
                "lockfile resolved config-conventional moved without the hook", CONFIG_DRIFT, COMMITLINT_DRIFT)
  end

  def test_rejects_a_hook_that_dropped_a_pinned_package
    mutate_tree(".pre-commit-config.yaml", %r{,\s*"@commitlint/config-conventional@[^"]+"}, "",
                "hook dropped the config-conventional pin", CONFIG_DROPPED, COMMITLINT_DRIFT)
  end
end
