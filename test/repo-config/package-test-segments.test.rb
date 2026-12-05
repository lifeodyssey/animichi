# SUT: package.json test scripts, the vitest configs they delegate to, and pnpm-workspace.yaml.
require "minitest/autorun"
require "json"
require "psych"
require "tmpdir"
require "fileutils"
require_relative "vitest_lane_selection"

class PackageTestSegmentsTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))

  # The native lanes run node's own test runner, loaded through tsx. Those two facts are the shape;
  # the flags around them are not. Pinning the literal adjacency `node --import tsx --test` failed the
  # day `packages/agent` put `--expose-gc` in front of the loader to force a real collection, so the
  # property is asserted instead: one node invocation that both loads tsx and runs the test runner,
  # in either order, with anything else in between — and never a longer `--test-*` flag standing in
  # for the runner itself.
  TSX_LOADED_TEST_RUNNER = %r{\bnode\b(?=[^&|]*--import\s+tsx)(?=[^&|]*--test(?![\w-]))}

  REQUIRED_SEGMENTS = {
    "workers/api" => %w[test:node test:chat-answer-part test:bundle-smoke test:ratelimit-namespace],
    "workers/catalog" => %w[test:worker test:node],
    "workers/users" => %w[test:worker test:node],
    "workers/migrator" => ["vitest run"],
    "packages/contract" => ["vitest run", "vet:baseline", "test:openapi-drift"],
    "packages/agent" => [TSX_LOADED_TEST_RUNNER],
    "packages/pi-session-neon" => ["node --test", "test/contract-types.test.ts"],
    "packages/prisma-geography" => ["node --test", "test/*.unit.test.ts"],
    "packages/eval" => [TSX_LOADED_TEST_RUNNER],
    "packages/test-postgres" => ["node --test"],
    "infra" => ["node --test", "test:neon-auth-parity", "test:program-load"],
    "apps/anitabi-egress" => [TSX_LOADED_TEST_RUNNER, "test/*.unit.test.ts"],
    "apps/web" => ["vitest run"],
    "e2e" => ["playwright test", "E2E_SERVE_EMITTED_WORKER=1",
              "web-404.spec.ts", "web-maplibre-canary.spec.ts",
              "web-chat-anonymous.spec.ts", "web-hero-query.spec.ts",
              "web-state-ownership.spec.ts", "web-a11y-axe.spec.ts",
              "web-a11y-keyboard.spec.ts", "web-a11y-states.spec.ts",
              "web-cwv.spec.ts", "web-chat-settings-return.spec.ts"]
  }.freeze

  # A package whose Docker-backed suite must stay outside `test` (#1473): `test` is the script every
  # affected package runs, and chaining it booted a container on every push that touched the package.
  # The suite is `test:integration` instead — the standard second lane, which pre-push, the CI
  # affected matrix and `make check-full` all run for an affected package, so nothing has to name it
  # again. The pair is pinned in both directions: the script exists, and `test` does not chain it.
  DOCKER_FREE_TEST_SCRIPTS = {
    "apps/anitabi-egress" => "test:integration",
    "workers/catalog" => "test:integration",
    "workers/users" => "test:integration"
  }.freeze

  DELEGATED_COMMANDS = {
    ["workers/api", "test:bundle-smoke"] => "bundle-smoke/",
    ["workers/api", "test:ratelimit-namespace"] => "check-edge-ratelimit-namespace.sh",
    ["workers/catalog", "test:node"] => "vitest.node.config.ts",
    ["workers/catalog", "test:integration"] => "vitest.integration.config.ts",
    ["workers/users", "test:node"] => "vitest.node.config.ts",
    ["workers/users", "test:integration"] => "vitest.integration.config.ts",
    ["packages/contract", "test:openapi-drift"] => "contract-drift.sh",
    ["infra", "test:neon-auth-parity"] => "test/neon-auth.test.ts",
    ["infra", "test:program-load"] => "infra-check.sh"
  }.freeze

  # The suite a delegated vitest lane must select, read from the `include:` of the config its command
  # names. `test/sealed-bundle.node.test.ts` is each Worker's only start of the bundle CD uploads, and
  # CI's affected lane reaches it only through `test`, `test:node` and that config's `include:` — so
  # deleting the file, or renaming it out of the globs, stops the check while every lane stays green.
  # `VitestLaneSelection` reads the selection in the one include form it matches exactly; any other
  # form (an exclude, a spread, mergeConfig, an outside import, an include left only in a comment) is
  # refused as cannot-read, so a lane turns red rather than passing on a misread.
  REQUIRED_SUITES = {
    ["workers/catalog", "test:node"] => "test/sealed-bundle.node.test.ts",
    ["workers/users", "test:node"] => "test/sealed-bundle.node.test.ts"
  }.freeze

  SEALED_SUITE = "test/sealed-bundle.node.test.ts"

  # Config forms VitestLaneSelection must refuse rather than read: a read would keep the sealed suite
  # selected (or silently drop it) while the lane stays green. The guard reads one include form
  # exactly — one literal array of quoted globs, no exclude, no spread, no merge, imports only from
  # `vitest/config`, and the word `include` only in code, never a comment — and sets `unreadable` for
  # everything else. `test_unreadable_configs_refuse_rather_than_guess` holds each form below red.
  UNREADABLE_NODE_CONFIGS = {
    "an exclude array" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], exclude: ["test/sealed-bundle.node.test.ts"] } });\n),
    "a quoted exclude key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], "exclude": ["test/sealed-bundle.node.test.ts"] } });\n),
    "a configDefaults.exclude reference" => %(import { defineConfig, configDefaults } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], exclude: configDefaults.exclude } });\n),
    "a spread beside the include" => %(import { defineConfig } from "vitest/config";\nconst base = { environment: "node" };\nexport default defineConfig({ test: { ...base, include: ["test/**/*.node.test.ts"] } });\n),
    "a spread inside the include" => %(import { defineConfig } from "vitest/config";\nconst shared = ["test/**/*.node.test.ts"];\nexport default defineConfig({ test: { include: [...shared] } });\n),
    "a mergeConfig wrapper" => %(import { defineConfig, mergeConfig } from "vitest/config";\nconst base = defineConfig({ test: {} });\nexport default mergeConfig(base, defineConfig({ test: { include: ["test/**/*.node.test.ts"] } }));\n),
    "an import of another module (no semicolons)" => %(import { shared } from "./shared"\nimport { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"] } });\n),
    "a bang exclusion glob" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["!test/sealed-bundle.node.test.ts"] } });\n),
    "an include only in a line comment" => <<~TS,
      import { defineConfig } from "vitest/config";
      // include: ["test/**/*.node.test.ts"],
      export default defineConfig({ test: { environment: "node" } });
    TS
    "an include only in a block comment" => <<~TS,
      import { defineConfig } from "vitest/config";
      /* leftover config:
         include: ["test/sealed-bundle.node.test.ts"], */
      export default defineConfig({ test: { environment: "node" } });
    TS
    "a template literal hiding an exclude" => <<~TS,
      import { defineConfig } from "vitest/config";
      export default defineConfig({ test: { name: `a//b`, exclude: ["x"],
        include: ["test/**/*.node.test.ts"] } });
    TS
    "a regexp option hiding an exclude" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { testNamePattern: /\\//, exclude: ["x"],\n  include: ["test/**/*.node.test.ts"] } });\n),
    "an imported test block beside a stale comment" => <<~TS
      import { defineConfig } from "vitest/config";
      import { nodeTestOptions } from "./options";
      // include: ["test/**/*.node.test.ts"],
      export default defineConfig({ test: nodeTestOptions });
    TS
  }.freeze

  def manifest_of(directory)
    JSON.parse(File.read(File.join(ROOT, directory, "package.json")))
  end

  def scripts_of(directory)
    manifest_of(directory)["scripts"] || {}
  end

  def workspace_directories
    globs = Psych.safe_load(File.read(File.join(ROOT, "pnpm-workspace.yaml")))["packages"]
    globs.flat_map { |glob| Dir.glob(File.join(ROOT, glob, "package.json")) }
         .map { |path| File.dirname(path).delete_prefix("#{ROOT}/") }
         .sort
  end

  def assert_package_segments(directory, segments)
    scripts = scripts_of(directory)
    refute_empty scripts.fetch("test", ""), "#{directory}/package.json: test script is missing"
    segments.each do |segment|
      if segment.is_a?(Regexp)
        assert_match segment, scripts["test"], "#{directory}: test must run #{segment}"
      else
        assert_includes scripts["test"], segment, "#{directory}: test must run #{segment}"
      end
    end
    segments.grep(/^test:/).each { |segment| assert scripts.key?(segment), "#{directory}: #{segment} is undefined" }
  end

  def test_every_declared_segment_runs
    REQUIRED_SEGMENTS.each { |directory, segments| assert_package_segments(directory, segments) }
  end

  def test_manifest_covers_every_workspace_test_lane
    lanes = workspace_directories.select { |directory| scripts_of(directory).key?("test") }
    assert_empty lanes - REQUIRED_SEGMENTS.keys, "pnpm-workspace.yaml: new test lanes need required segments"
  end

  def test_delegated_scripts_keep_their_commands
    DELEGATED_COMMANDS.each do |(directory, script), command|
      assert_includes scripts_of(directory).fetch(script, ""), command, "#{directory}: #{script} must run #{command}"
    end
  end

  def test_delegated_lanes_select_their_required_suites
    REQUIRED_SUITES.each do |(directory, script), suite|
      selection = VitestLaneSelection.new(File.join(ROOT, directory), scripts_of(directory).fetch(script))
      assert_nil selection.unreadable, "#{directory}: #{script} #{selection.unreadable}"
      assert_includes selection.files, suite, "#{directory}: #{script} must select #{suite}"
    end
  end

  def selection_for(source)
    Dir.mktmpdir do |package|
      FileUtils.mkdir_p(File.join(package, "test"))
      File.write(File.join(package, SEALED_SUITE), "")
      File.write(File.join(package, "vitest.node.config.ts"), source)
      yield VitestLaneSelection.new(package, "vitest run --config vitest.node.config.ts")
    end
  end

  def test_unreadable_configs_refuse_rather_than_guess
    UNREADABLE_NODE_CONFIGS.each do |form, source|
      selection_for(source) do |selection|
        assert_match(/cannot read/, selection.unreadable.to_s, "#{form}: must refuse as cannot read, not guess or raise another error")
        refute_includes selection.files, SEALED_SUITE, "#{form}: a refused config selects nothing"
      end
    end
  end

  def assert_docker_free_test_script(directory, segment)
    scripts = scripts_of(directory)
    assert scripts.key?(segment), "#{directory}: #{segment} is undefined"
    refute_includes scripts.fetch("test", ""), segment,
                    "#{directory}: #{segment} must stay outside the Docker-free `test` script"
  end

  def test_docker_backed_suites_stay_out_of_the_test_script
    DOCKER_FREE_TEST_SCRIPTS.each { |directory, segment| assert_docker_free_test_script(directory, segment) }
  end
end
