# SUT: pr-verification.yml plan selects dependent packages and routes release-tooling changes to real lanes.
require "json"
require "minitest/autorun"
require "open3"
require "tmpdir"
require_relative "repository-yaml"

class PrVerificationPlanTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  FILE = File.join(ROOT, ".github/workflows/pr-verification.yml")

  def setup
    @source = File.read(FILE)
    @ci = RepositoryYaml.parse(@source)
  end

  def test_workflow_action_and_contract_changes_do_not_force_the_api_suite
    filters = paths_filters
    refute filters.key?("workflows"),
           "pr-verification.yml: no whole-.github filter may force the API Worker's Docker-backed suite"
    declared = filters.values.flatten
    refute_includes declared, ".github/workflows/**"
    refute_includes declared, ".github/actions/**"
    refute_includes declared, ".github/test/**"
    refute @source.include?("WORKFLOWS_CHANGED"),
           "pr-verification.yml: workflow changes belong to the always-on contracts job, not a package force-add"
    assert_nil @ci.dig("jobs", "plan", "outputs", "workflows")
  end

  # The plan job's two hand-written routing tables: the paths filters that
  # decide which lane a changed path reaches, and the matrix's exclusion list.
  # pnpm derives the matrix itself, so a new package is covered the moment it
  # exists — but a path or a name leaving either table stops that gate while the
  # rest of CI stays green, the hole #1687 found in pre-push's routing table
  # (`test/repo-config/pre-push-routing.test.rb`). Both are pinned whole.
  REVIEWED_PATHS_FILTERS = {
    "web" => ["apps/web/**"],
    "e2e" => ["e2e/**", "packages/contract/**", "workers/api/**", "packages/agent/**",
              "packages/db-schema/**", "packages/pi-session-neon/**", "packages/test-postgres/**"],
    "migrations" => ["packages/db-schema/migrations/**", "packages/db-schema/src/contract.prisma",
                     "infra/database-access/reset-staging-baseline*"],
    "deps" => ["pnpm-lock.yaml", "package.json", "pnpm-workspace.yaml", ".npmrc"],
    "foundation" => ["pnpm-lock.yaml", "package.json", "pnpm-workspace.yaml", ".pulumi.version",
                     "infra/database-access/**", ".github/scripts/release/**"],
    "delivery" => [".github/lib/**", ".github/scripts/**", ".github/test/delivery/**",
                   "scripts/*", "scripts/delivery/**", "scripts/local-gates/**"],
    "release" => [".github/scripts/release/**", ".github/lib/release/**"]
  }.freeze
  REVIEWED_MATRIX_EXCLUSIONS = ["animichi-cloudflare-worker", "animichi-e2e"].freeze

  def paths_filters
    step = @ci.dig("jobs", "plan", "steps").find { |candidate| candidate["id"] == "paths" }
    RepositoryYaml.parse(step.dig("with", "filters"))
  end

  def test_paths_filters_are_the_reviewed_routing_table
    reviewed = REVIEWED_PATHS_FILTERS.transform_values(&:sort)
    declared = paths_filters.transform_values { |paths| Array(paths).sort }
    assert_equal reviewed, declared,
                     "pr-verification.yml: the plan job's filters are the routing table every lane is selected " \
                     "by; a path leaving one stops that lane running while the rest of CI stays green"
  end

  def test_the_matrix_subtracts_only_the_reviewed_projects
    excluded = @source[/\[\.\[\]\.name\] - \[(.+?)\]/, 1].to_s.scan(/"([^"]+)"/).flatten
    assert_equal REVIEWED_MATRIX_EXCLUSIONS.sort, excluded.sort,
                     "pr-verification.yml: the matrix's exclusion list is a routing table of its own — a " \
                     "package added to it stops being gated there while every check stays green"
  end

  def test_selects_dependents_but_leaves_owned_lanes_out_of_the_matrix
    %w[animichi-cloudflare-worker animichi-e2e].each do |name|
      assert_includes @source, %Q("#{name}")
    end
    assert_includes @source, '--filter "...[$merge_base]"'
  end

  def test_release_tooling_changes_reach_all_four_worker_suites
    assert_includes @source, '["api", "catalog", "migrator", "users"] | unique'
    assert_equal "${{ steps.paths.outputs.release }}", pnpm_step.fetch("env").fetch("RELEASE_CHANGED")
  end

  # The matrix is whatever the pnpm step writes, so these cases run the step's own script: its env
  # resolved from the paths filters a change matched, `pnpm` answering with the projects the change
  # touched and `git` with a merge base. `.github/**` lands in the root project, which the step
  # subtracts, so for such a change only the step's force-adds can select a suite; release tooling
  # is the only force-add left.
  PATHS_OUTPUT = /\$\{\{ steps\.paths\.outputs\.(\w+) \}\}/
  STUBS = {
    "pnpm" => %(#!/bin/sh\nprintf '%s\\n' "$PNPM_PROJECTS"\n),
    "git" => "#!/bin/sh\necho merge-base\n"
  }.freeze
  ROOT_PROJECT = "animichi-cloudflare-worker"

  def pnpm_step
    @ci.dig("jobs", "plan", "steps").find { |step| step["id"] == "pnpm" }
  end

  def step_env(matched)
    pnpm_step.fetch("env").transform_values do |expression|
      expression.gsub(PATHS_OUTPUT) { matched.include?(Regexp.last_match(1)).to_s }
    end
  end

  def write_stubs(dir)
    STUBS.each { |name, body| File.write(File.join(dir, name), body) }
    File.chmod(0o755, *STUBS.keys.map { |name| File.join(dir, name) })
  end

  def run_env(dir, projects, matched)
    step_env(matched).merge("PATH" => "#{dir}:#{ENV.fetch('PATH')}", "GITHUB_OUTPUT" => "#{dir}/output",
                            "GITHUB_STEP_SUMMARY" => "#{dir}/summary",
                            "PNPM_PROJECTS" => JSON.generate(projects.map { |name| { "name" => name } }))
  end

  def selected(projects, matched)
    Dir.mktmpdir do |dir|
      write_stubs(dir)
      _, error, status = Open3.capture3(run_env(dir, projects, matched), "bash", "-c", pnpm_step.fetch("run"))
      assert status.success?, "the plan's pnpm step failed: #{error}"
      JSON.parse(File.read("#{dir}/output")[/^packages=(.*)$/, 1])
    end
  end

  # A release path selects all four Workers `build-worker.mjs` builds — api, catalog, migrator
  # and users, the ENTRIES of `.github/lib/release/config.mjs` — because each one's sealed bundle
  # is booted by its own package's suite alone (`test/sealed-bundle.*.test.ts`); the migrator's is
  # also the one bundle built with an `[alias]`. Without all four, a build that breaks one bundle
  # merges green and fails only in staging.
  def test_a_release_tooling_change_selects_the_api_catalog_migrator_and_users_suites
    assert_equal %w[api catalog migrator users], selected([ROOT_PROJECT], %w[delivery release])
  end

  # An unrelated `.github/**` workflow, action, contract-test or delivery-toolchain change
  # outside the release tooling selects no package: the contracts and delivery-toolchain jobs own
  # those subjects, and the API Worker's Docker-backed suite must not run for them.
  def test_an_unrelated_workflow_change_selects_no_suite
    assert_equal [], selected([ROOT_PROJECT], [])
    assert_equal [], selected([ROOT_PROJECT], %w[delivery])
  end

  # Root-level README and docs/** changes land in the subtracted root project. A document inside
  # a workspace package (for example workers/api/AGENTS.md) still selects that package through
  # pnpm's dependency graph and is not covered by this case.
  def test_a_root_level_docs_change_selects_no_suite
    assert_equal [], selected([ROOT_PROJECT], [])
  end

  def test_a_migrator_that_pnpm_and_the_release_route_both_select_runs_once
    assert_equal %w[api catalog migrator users], selected([ROOT_PROJECT, "migrator"], %w[delivery release])
  end
end
