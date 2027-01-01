# SUT: record-catalog-receipt.mjs checks the sealed production bundle before deployment
require "minitest/autorun"
require "fileutils"
require "json"
require "open3"
require "tmpdir"

class RecordCatalogReceiptTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../../..", __dir__))
  SCRIPT = File.join(ROOT, ".github/scripts/release/record-catalog-receipt.mjs")
  SHA = "a" * 40
  VERSION = "22222222-2222-4222-8222-222222222222"
  DEPLOYMENT = "33333333-3333-4333-8333-333333333333"
  MODE = 'var LAUNCH_RELEASE_MODE = "launch-first-fill";'
  ROUTE = "animichi.com/catalog/admin/launch-slot"
  BINDINGS = %w[CATALOG_ADMIN_TOKEN DATABASE_URL ENVIRONMENT INGEST_SIGNING_KEY MEDIA_BUCKET SNAPSHOT_BUCKET].freeze

  def setup
    @dir = Dir.mktmpdir("catalog-receipt-")
    FileUtils.mkdir_p(path("release/catalog/bundle"))
    @private = { workers_dev: false, preview_urls: false, name: "catalog" }
    @production = @private.merge(vars: { ENVIRONMENT: "production" }, routes: [ROUTE])
    @env = { production: @production, staging: @private.dup }
    FileUtils.mkdir_p(path("release/foundation/infra"))
    File.write(path("release/foundation/infra/Pulumi.prod.yaml"), "config: {}\n")
    @bundle = MODE
    @tag = "sha-#{SHA}"
    @traffic = [{ version_id: VERSION, percentage: 100 }]
    @bindings = BINDINGS.reverse.map { |name| { name: name, text: "private-value" } }
    File.write(path("pnpm"), <<~SH)
      #!/bin/sh
      echo "$*" >> calls
      case "$*" in
        'exec wrangler deployments list --name catalog --json') cat deployments.json ;;
        'exec wrangler versions view #{VERSION} --name catalog --json') cat version.json ;;
        *) exit 2 ;;
      esac
    SH
    File.chmod(0o755, path("pnpm"))
  end

  def teardown
    FileUtils.remove_entry(@dir)
  end

  def path(name)
    File.join(@dir, name)
  end

  def record(*args)
    config = @private.merge(main: "bundle/index.js", env: @env)
    File.write(path("release/catalog/wrangler.json"), config.to_json)
    File.write(path("release/catalog/bundle/index.js"), @bundle)
    File.write(path("selection.json"), { source_sha: SHA, artifact_id: "8" }.to_json)
    latest = { id: DEPLOYMENT, created_on: "2026-12-02T00:00:00Z", versions: @traffic }
    File.write(path("deployments.json"), [{ created_on: "2026-12-01T00:00:00Z" }, latest].to_json)
    version = { id: VERSION, annotations: { "workers/tag" => @tag }, resources: { bindings: @bindings } }
    File.write(path("version.json"), version.to_json)
    env = { "PATH" => "#{@dir}:#{ENV.fetch('PATH')}", "SOURCE_SHA" => SHA }
    output, status = Open3.capture2e(env, "node", SCRIPT, *args, chdir: @dir)
    refute_includes output, "private-value"
    [output, status]
  end

  def assert_refused(reason, *args)
    output, status = record(*args)
    refute status.success?
    assert_includes output, reason
    refute File.exist?(path("catalog-receipt.json"))
  end

  def test_observes_only_the_latest_deployment_and_records_names_without_values
    output, status = record
    assert status.success?, output
    assert_includes output, "pre-cutover"
    raw = File.read(path("catalog-receipt.json"))
    refute_includes raw, "private-value"
    receipt = JSON.parse(raw)
    assert_equal [SHA, "catalog", DEPLOYMENT, VERSION, BINDINGS],
                 receipt.values_at("source_sha", "script_name", "deployment_id", "version_id", "bindings")
    assert_equal 2, File.readlines(path("calls")).length
  end

  def test_preflight_accepts_first_fill_without_contacting_the_platform
    output, status = record("--check")
    assert status.success?, output
    refute File.exist?(path("catalog-receipt.json"))
    refute File.exist?(path("calls"))
  end

  def test_never_prints_failed_wrangler_diagnostics
    File.write(path("pnpm"), "#!/bin/sh\necho private-value >&2\nexit 1\n")
    assert_refused("could not read")
  end

  def test_rejects_an_overridden_entrypoint
    @production[:main] = "bundle/other.js"
    assert_refused("entrypoint", "--check")
  end

  def test_accepts_empty_top_routes_and_production_services
    @env[:staging][:services] = [{ binding: "PROD_SNAPSHOT", service: "catalog", entrypoint: "SnapshotReadEntrypoint" }]
    @private[:routes] = []
    @production[:services] = []
    output, status = record("--check")
    assert status.success?, output
  end

  def test_requires_exact_environments
    @env[:extra] = @private
    assert_refused("environments", "--check")
  end

  def test_staging_cannot_publish
    @env[:staging][:routes] = [ROUTE]
    assert_refused("private", "--check")
  end

  def test_production_requires_a_route
    @production.delete(:routes)
    assert_refused("private", "--check")
  end

  [[], [ROUTE, "other"], ["animichi.com/catalog/admin/*"], [{ pattern: ROUTE, custom_domain: true }]].each_with_index do |routes, i|
    define_method("test_bad_routes_#{i}") do
      @production[:routes] = routes
      assert_refused("private", "--check")
    end
  end
  def verify(routes)
    zone = "a" * 32
    code = <<~JS
      import { verifyCatalogRoutes } from "#{SCRIPT}";
      import assert from 'node:assert/strict';
      await verifyCatalogRoutes('#{zone}', 'fake', async (url, options) => {
        assert.equal(url, 'https://api.cloudflare.com/client/v4/zones/#{zone}/workers/routes');
        assert.equal(options.headers.Authorization, 'Bearer fake');
        return Response.json({success:true, result:#{routes.to_json}});
      });
    JS
    Open3.capture2e("node", "--input-type=module", "-e", code, chdir: @dir)
  end

  def test_live_exact_route
    output, status = verify([{ script: "other", pattern: "*" }, { script: "catalog", pattern: ROUTE }])
    assert status.success?, output
  end

  def test_live_mismatch
    [[], [ROUTE + "*"], [ROUTE, "other"]].each do |patterns|
      output, status = verify(patterns.map { |pattern| { script: "catalog", pattern: pattern } })
      refute status.success?
      assert_includes output, "live catalog routes"
    end
  end

  def test_rejects_split_traffic_before_reading_a_version
    @traffic = [@traffic.first, @traffic.first]
    assert_refused("single catalog version")
    assert_equal 1, File.readlines(path("calls")).length
  end

  def test_rejects_a_different_live_tag
    @tag = "sha-#{'b' * 40}"
    assert_refused("selected source")
  end

  def test_rejects_partial_traffic
    @traffic.first[:percentage] = 99
    assert_refused("traffic")
  end

  def test_rejects_missing_bindings
    @bindings.pop
    assert_refused("bindings")
  end

  def test_rejects_an_inherited_route
    @private[:route] = "example.invalid/*"
    assert_refused("private")
  end

  { workers_dev: true, preview_urls: true, routes: ["example.invalid/*"], services: [{ binding: "OTHER" }],
    vars: { ENVIRONMENT: "staging" }, name: "another-worker" }.each do |key, value|
    define_method("test_refuses_unsafe_production_#{key}") do
      @production[key] = value
      assert_refused("private", "--check")
      refute File.exist?(path("calls"))
    end
  end

  { normal: "var LAUNCH_RELEASE_MODE = \"normal\";\nif (mode === \"launch-first-fill\") run();",
    absent: "// #{MODE}", ambiguous: "#{MODE}\nvar LAUNCH_RELEASE_MODE = \"normal\";" }.each do |name, bundle|
    define_method("test_refuses_#{name}_mode") do
      @bundle = bundle
      assert_refused("launch-first-fill", "--check")
      refute File.exist?(path("calls"))
    end
  end
end
