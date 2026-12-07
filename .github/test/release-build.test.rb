# SUT: release-build.yml produces one complete snapshot with pinned providers, image and environment-independent bundles.
require "minitest/autorun"
require_relative "repository-yaml"

class ReleaseBuildTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

  def setup
    @build = RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/release-build.yml"))
    @steps = @build.fetch("jobs").fetch("snapshot").fetch("steps")
    @sealer = File.read(File.join(ROOT, ".github/scripts/release/seal-foundation.sh"))
  end

  def test_main_push_only_builds_snapshots
    assert_equal({ "push" => { "branches" => ["main"] } }, RepositoryYaml.triggers(@build))
    guard = @build.dig("jobs", "snapshot", "if")
    assert_includes guard, "github.repository == 'lifeodyssey/animichi'"
    assert_includes guard, "github.ref == 'refs/heads/main'"
    assert_empty @steps.select { |step| %w[up destroy].include?(step.dig("with", "command")) }
    refute_match(/wrangler deploy|publish-services|migrate-through-worker|schema-preflight/, @steps.map { |step| step["run"] }.join("\n"))
  end

  def test_sealing_installs_pinned_pulumi_before_generating_native_sdk
    cli = @steps.index { |step| step["uses"].to_s.start_with?("pulumi/actions@") }
    seal = @steps.index { |step| step["run"] == "bash .github/scripts/release/seal-foundation.sh" }
    refute_nil cli
    refute_nil seal
    assert_operator cli, :<, seal
    assert_equal ".pulumi.version", @steps[cli].dig("with", "pulumi-version-file")
    assert_includes @sealer, "pulumi install --no-dependencies --no-plugins"
    refute_includes @sealer, "pulumi package add"
    patches = @steps.index { |step| step["run"] == 'node .github/scripts/release/seal-pnpm-patches.mjs "$GITHUB_SHA" release/foundation' }
    refute_nil patches
    assert_operator seal, :<, patches
    assert_operator patches, :<, @steps.index { |step| step["run"].to_s.include?("ruby .github/scripts/release/seal.rb") }
  end

  def test_neon_sdk_uses_committed_provider_versions
    project = RepositoryYaml.load_file(File.join(ROOT, "infra/database-access/Pulumi.yaml"))
    assert_equal({ "source" => "terraform-provider", "version" => "1.4.0",
                   "parameters" => ["kislerdm/neon", "0.17.0"] }, project.dig("packages", "neon"))
  end

  # #1589 retired the migrator container, #1605 the edge container, and the agent image
  # was the edge container's — so the build pushes no image and has no digest to seal.
  def test_the_build_pushes_no_container_image
    assert_empty(@steps.select { |step| step["uses"].to_s.start_with?("docker/build-push-action@") })
    assert_empty(@steps.map { |step| step.dig("with", "tags") }.compact)
  end

  def test_every_worker_bundle_is_sealed_without_an_image
    step = @steps.find { |item| item["name"] == "Bundle Workers and seal the container-free snapshot" }
    refute_nil step
    refute step.fetch("env", {}).key?("AGENT_IMAGE")
    commands = step.fetch("run").lines.map(&:strip)
    assert_includes commands, "node .github/scripts/release/build-worker.mjs api"
    assert_includes commands, "node .github/scripts/release/build-worker.mjs migrator"
    assert_includes commands, "ruby .github/scripts/release/seal.rb"
  end

  # Each command must be a whole line of the step: a deleted, commented-out or changed
  # command fails, while reordering the commands or adding a line beside them does not.
  def test_catalog_and_users_are_bundled
    step = @steps.find { |item| item["name"] == "Bundle catalog and users" }
    refute_nil step
    commands = step.fetch("run").lines.map(&:strip)
    assert_includes commands, "node .github/scripts/release/build-worker.mjs catalog"
    assert_includes commands, "node .github/scripts/release/build-worker.mjs users"
  end

  def test_one_complete_snapshot_is_uploaded_after_sealing
    uploads = @steps.select { |step| step["uses"].to_s.start_with?("actions/upload-artifact@") }
    assert_equal 1, uploads.length
    assert_equal "release-snapshot-${{ github.sha }}-${{ github.run_attempt }}", uploads.first.dig("with", "name")
    assert_equal "release.tar", uploads.first.dig("with", "path")
    assert_equal "error", uploads.first.dig("with", "if-no-files-found")
    refute_includes @build.to_s, "VITE_"
  end

  # #1717: the build pushes no image, so it opens no registry configuration — no ESC
  # environment, no registry principal, no login, no buildx, and no proof to read.
  def test_the_build_opens_no_registry_configuration
    uses = @steps.map { |step| step["uses"].to_s }
    assert_empty uses.grep(%r{\Apulumi/(esc-action|auth-actions)@})
    assert_empty uses.grep(%r{\Adocker/setup-buildx-action@})
    refute_match(/registry-login\.sh|inspect-images\.rb/, @steps.map { |step| step["run"] }.join("\n"))
  end

  # That ESC environment was the job's only reader of an environment secret or
  # variable, so the binding left with it (#1717): the job's own `if:` pins main.
  def test_the_build_binds_no_environment
    refute @build.dig("jobs", "snapshot").key?("environment")
  end
end
