# SUT: pr-verification.yml plan selects dependent packages and routes workflow/action and release-tooling changes to real lanes.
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

  def test_routes_workflow_and_action_sources_together
    paths = @ci.dig("jobs", "plan", "steps").find { |step| step["id"] == "paths" }
    filters = RepositoryYaml.parse(paths.dig("with", "filters"))
    assert_includes filters.fetch("workflows"), ".github/workflows/**"
    assert_includes filters.fetch("workflows"), ".github/actions/**"
    assert_includes filters.fetch("workflows"), ".github/scripts/**"
    assert_includes filters.fetch("workflows"), ".github/lib/**"
    assert_includes filters.fetch("workflows"), ".github/test/**"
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
              "packages/pi-session-neon/**", "packages/test-postgres/**"],
    "migrations" => ["packages/pi-session-neon/migrations/**", "packages/pi-session-neon/src/contract.prisma",
                     "infra/database-access/reset-staging-baseline*"],
    "workflows" => [".github/workflows/**", ".github/actions/**", ".github/scripts/**",
                    ".github/lib/**", ".github/test/**"],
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

  def test_workflow_and_action_changes_reach_the_api_suite
    assert_includes @source, '["api"] | unique'
    assert_equal "${{ steps.paths.outputs.workflows }}", @ci.dig("jobs", "plan", "outputs", "workflows")
  end

  # The matrix is whatever the pnpm step writes, so these cases run the step's own script: its env
  # resolved from the paths filters a change matched, `pnpm` answering with the projects the change
  # touched and `git` with a merge base. `.github/**` lands in the root project, which the step
  # subtracts, so for such a change only the step's force-adds can select a suite.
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

  # A release path sits inside `workflows` too. `build-worker.mjs` builds four Workers — api,
  # catalog, migrator and users, the ENTRIES of `.github/lib/release/config.mjs` — and each one's
  # sealed bundle is booted by its own package's suite alone: api's by the suite `workflows` adds,
  # the other three by theirs (`test/sealed-bundle.*.test.ts`); the migrator's is also the one
  # bundle built with an `[alias]`. Without all four, a build that breaks one bundle merges green
  # and fails only in staging.
  def test_a_release_tooling_change_selects_the_api_catalog_migrator_and_users_suites
    assert_equal %w[api catalog migrator users], selected([ROOT_PROJECT], %w[workflows release])
  end

  def test_a_workflow_change_outside_the_release_tooling_selects_the_api_suite_alone
    assert_equal %w[api], selected([ROOT_PROJECT], %w[workflows])
  end

  def test_a_migrator_that_pnpm_and_the_release_route_both_select_runs_once
    assert_equal %w[api catalog migrator users], selected([ROOT_PROJECT, "migrator"], %w[workflows release])
  end

  def test_a_change_no_route_matches_selects_no_suite
    assert_equal [], selected([ROOT_PROJECT], [])
  end
end
