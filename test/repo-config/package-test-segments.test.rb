# SUT: package.json test scripts, the vitest configs they delegate to, and pnpm-workspace.yaml.
require "minitest/autorun"
require "json"
require "psych"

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
  # The globs resolve from the package directory, as vitest resolves them; `exclude:` is not read.
  REQUIRED_SUITES = {
    ["workers/catalog", "test:node"] => "test/sealed-bundle.node.test.ts",
    ["workers/users", "test:node"] => "test/sealed-bundle.node.test.ts"
  }.freeze
  VITEST_CONFIG = /--config\s+(\S+)/

  # The include is read only in a form whose meaning to vitest's tinyglobby 0.2.17 this test can match
  # exactly; anything else fails as "cannot read". The word `include` appears once in the config (a
  # later key, quoted or computed, would win), as a key whose value is an array literal that ends it
  # (`,` or `}` follows) and holds only quoted strings, commas and whitespace: no template, name,
  # spread, call or comment.
  INCLUDE_WORD = /\binclude\b/
  VITEST_INCLUDE = /\binclude\s*:\s*\[([^\]]*)\]\s*[,}]/
  QUOTED_LIST = /\A\s*(?:(?:"[^"]*"|'[^']*')\s*(?:,\s*|\z))*\z/
  QUOTED = /"([^"]*)"|'([^']*)'/
  # Each glob is `/`-separated segments of lowercase letters, digits, `._-` and single `*`s, or a
  # lone `**`; no empty, `.` or `..` segment; at most one leading `!`, which tinyglobby reads as an
  # exclusion wherever the glob stands. Uppercase is left out: on a case-insensitive disk tinyglobby
  # opens a literal directory in any case, and Ruby's glob answers in the disk's case.
  SEGMENT = %r{(?!\.\.?(?:/|\z))(?:\*\*(?=/|\z)|(?:[a-z0-9._-]|\*(?!\*))+)}
  READABLE_GLOB = %r{\A!?#{SEGMENT}(?:/#{SEGMENT})*\z}
  TRAILING_GLOBSTAR = %r{(?:\A|/)\*\*\z}
  DOT_ENTRY = /\A\.\.?\z/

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

  def vitest_include(directory, script)
    source = File.read(File.join(ROOT, directory, scripts_of(directory).fetch(script)[VITEST_CONFIG, 1].to_s))
    body = (source[VITEST_INCLUDE, 1] if source.scan(INCLUDE_WORD).one?)
    assert body&.match?(QUOTED_LIST), "#{directory}: #{script} has an include array this test cannot read"
    globs = body.scan(QUOTED).map { |double, single| double || single }
    assert_empty globs.grep_v(READABLE_GLOB), "#{directory}: #{script} has an include glob this test cannot read"
    globs
  end

  # tinyglobby matches dotfiles (`dot: true`) case-sensitively and answers files. Ruby's glob is
  # brought into line: `FNM_DOTMATCH` with its `.` entries dropped, and each hit re-matched by a
  # case-sensitive `File.fnmatch`. A trailing `**` reaches any depth there and one level in Ruby.
  def expand(base, glob)
    pattern = glob.sub(TRAILING_GLOBSTAR) { |globstar| "#{globstar}/*" }
    Dir.glob(pattern, File::FNM_DOTMATCH, base: base).select do |path|
      path.split("/").none?(DOT_ENTRY) && File.fnmatch(pattern, path, File::FNM_PATHNAME | File::FNM_DOTMATCH)
    end
  end

  def files(base, globs)
    globs.flat_map { |glob| expand(base, glob) }.select { |path| File.file?(File.join(base, path)) }
  end

  # tinyglobby follows a symlinked directory that a `**` walks into; Ruby's glob does not.
  def linked_directories(base, glob)
    segments = glob.delete_prefix("!").split("/")
    return [] unless segments.include?("**")
    walk = [*segments.take_while { |segment| !segment.include?("*") }, "**", "*"].join("/")
    Dir.glob(walk, File::FNM_DOTMATCH, base: base).select do |path|
      File.symlink?(File.join(base, path)) && File.directory?(File.join(base, path))
    end
  end

  # tinyglobby skips a directory an exclusion matches, but only below where its walk starts; that, and
  # a walk into a symlinked directory, is a selection this test cannot read.
  def selected_suites(directory, script)
    base = File.join(ROOT, directory)
    globs = vitest_include(directory, script)
    assert_empty globs.flat_map { |glob| linked_directories(base, glob) },
                 "#{directory}: #{script} walks a ** into a symlinked directory, which this test cannot read"
    excluded, included = globs.partition { |glob| glob.start_with?("!") }
    gone = excluded.flat_map { |glob| expand(base, glob.delete_prefix("!")) }
    assert_empty gone.select { |path| File.directory?(File.join(base, path)) },
                 "#{directory}: #{script} excludes a directory, which this test cannot read"
    files(base, included) - gone
  end

  def test_delegated_lanes_select_their_required_suites
    REQUIRED_SUITES.each do |(directory, script), suite|
      assert_includes selected_suites(directory, script), suite, "#{directory}: #{script} must select #{suite}"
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
