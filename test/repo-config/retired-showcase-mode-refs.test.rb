# SUT: the covered roots of the repository after showcase mode was retired (#1975 — the owner
# decided on 2026-10-03). The retired gate kept production a landing-only demo: while its
# variable was "true", every functional /v1 route and the public catalog read answered 403.
# Retirement removed the lever, so no Worker ring, build environment, test harness, e2e
# configuration or local gate script may set or require a showcase variable again — a wrangler
# [vars] entry no Worker reads, a workflow env that pins nothing, or a test fixture exercising
# a gate that no longer exists each misdescribe the deployed surface. docs/ and the dated
# records are outside this contract on purpose: the retirement's acceptance scope is exactly
# these roots.
require "minitest/autorun"
require "open3"

class RetiredShowcaseModeRefsTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  # Exactly the roots the retirement owns: every Worker's wrangler configuration, the web
  # runtime-config surface and its build inputs, both packages' test trees, the workflow and
  # pipeline surfaces, e2e, and the local gate scripts.
  ROOTS = %w[
    workers/api/wrangler.toml
    workers/catalog/wrangler.toml
    workers/users/wrangler.toml
    workers/migrator/wrangler.toml
    apps/web/wrangler.jsonc
    apps/web/src/lib/runtime-config
    apps/web/.env.example
    apps/web/.storybook
    apps/web/vitest.config.ts
    apps/web/tests
    workers/api/test
    workers/api/host-integration-test
    workers/api/bundle-smoke
    .github/workflows
    .github/actions
    .github/scripts
    .github/test
    e2e
    scripts/local-gates
  ].freeze
  RETIRED = [/EDGE_SHOWCASE_MODE/i, /VITE_SHOWCASE_MODE/i, /showcaseMode/i, /showcase_denied/i].freeze
  # Files that must spell a retired name out to do their own job, one stated reason each:
  SPELLERS = {
    "apps/web/tests/unit/lib/runtime-config/runtime-config.test.ts" =>
      "the loader contract rejects a re-added showcase field",
  }.freeze
  # GitHub blocks a pushed file over 100 MiB, so a larger one can never become a live surface;
  # reading one over 2 GiB whole also fails on macOS (read(2): EINVAL).
  # https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github
  PUSHABLE_BYTES = 100 * 1024 * 1024

  def test_no_covered_root_sets_or_requires_a_showcase_variable
    offenders = covered_files.flat_map { |path| retired_lines(path) }
    assert_empty(offenders,
                 "these covered roots still name a retired showcase variable (#1975). Remove " \
                 "the setting or the requirement together with the gate it belonged to:\n  " \
                 "#{offenders.join("\n  ")}")
  end

  private

  def covered_files
    out, err, status = Open3.capture3("git", "ls-files", "-z", "--cached", "--", *ROOTS, chdir: ROOT)
    assert_predicate(status, :success?, "git ls-files failed: #{err}")
    out.split("\0").reject { |path| SPELLERS.key?(path) }
       .select { |path| pushable_file?(File.join(ROOT, path)) }
  end

  def pushable_file?(path)
    File.file?(path) && File.size(path) <= PUSHABLE_BYTES
  end

  def retired_lines(path)
    text = File.binread(File.join(ROOT, path))
    return [] if text.include?("\0")

    text.force_encoding(Encoding::UTF_8).scrub.each_line.with_index(1)
        .select { |line, _| RETIRED.any? { |pattern| line.match?(pattern) } }
        .map { |line, number| "#{path}:#{number}: #{line.strip}" }
  end
end
