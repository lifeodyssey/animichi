# SUT: test/repo-config/anitabi-egress-ceiling.test.rb against mutations of the
# scheduled ingest paths, choke-point, work caps, and wrangler cron triggers.
# Every probe copies the contract and the files it reads into a throwaway tree,
# mutates the copy, and runs the copied contract; the committed files are never
# written to.
require "minitest/autorun"
require "fileutils"
require "open3"
require "tmpdir"
require_relative "anitabi_egress_ceiling"

class AnitabiEgressCeilingMutationTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)
  CONTRACT = "test/repo-config/anitabi-egress-ceiling.test.rb"
  INGEST_BANGUMI, RUN_INGEST = AnitabiEgressCeiling::SCHEDULED_INGEST_PATHS
  SOURCES = AnitabiEgressCeiling::SOURCES
  POINTS_CALL = 'const body = await fetchAnitabi("points", bangumiId, cfg);'
  SIGNED_CALL = 'return await fetchJson(request, { ...cfg, fetchImpl: doFetch });'
  STATIC_FILES = [CONTRACT, AnitabiEgressCeiling::CAPTURE, AnitabiEgressCeiling::FLY_CONFIG,
                  AnitabiEgressCeiling::WRANGLER_CONFIG, AnitabiEgressCeiling::CRON_CONFIG].freeze
  SOURCE_GLOBS = [
    "test/repo-config/anitabi_egress_*.rb",
    *AnitabiEgressCeiling::CHOKEPOINT_DIRS.map { |dir| "#{dir}/**/*.ts" },
  ].freeze

  def test_baseline_passes_and_reports_worst_rolling_window_summary
    with_tree do |root|
      output = accept_tree(root, "committed ceiling config and ingest paths")
      ["05:17..06:17 UTC", "55 works", "1 req/work", "55/100"].each do |token|
        assert_includes output, token, "baseline summary must include #{token.inspect}"
      end
    end
  end

  def test_rejects_extra_egress_call_in_ingest_bangumi
    with_tree do |root|
      rewrite(
        root, INGEST_BANGUMI,
        "fetchPoints: (bangumiId, call) => fetchAnitabiPoints(bangumiId, { ...call, egressSigningKey }),",
        "fetchPoints: async (bangumiId, call) => { await fetchAnitabiPoints(bangumiId, { ...call, egressSigningKey }); " \
        "return fetchAnitabiPoints(bangumiId, { ...call, egressSigningKey }); },",
      )
      reject_tree(root, "extra egress call in ingest-bangumi.ts", "55 works x 2 req/work = 110/100")
    end
  end

  def test_rejects_extra_egress_call_in_run_ingest
    anchor = "const points = await fetchAnitabiPoints(bangumiId, upstream).then("
    [
      ["direct extra call", [[anchor, "await fetchAnitabiPoints(bangumiId, upstream);\n  #{anchor}"]]],
      ["namespace member call", [
        ["import { canSpendWork", "import * as sources from \"./sources\";\nimport { canSpendWork"],
        [anchor, "await sources.fetchAnitabiPoints(bangumiId, upstream);\n  #{anchor}"],
      ]],
      ["aliased relative specifier", [
        ["import { canSpendWork", "import { fetchAnitabiPoints as peek } from \"../ingest/sources\";\nimport { canSpendWork"],
        [anchor, "await peek(bangumiId, upstream);\n  #{anchor}"],
      ]],
      ["repeated local helper", [
        ["const fetched = await fetchSources(bangumiId, upstream, budget);",
         "await fetchSources(bangumiId, upstream, budget);\n  const fetched = await fetchSources(bangumiId, upstream, budget);"],
      ]],
    ].each do |label, edits|
      with_tree do |root|
        edits.each { |needle, replacement| rewrite(root, RUN_INGEST, needle, replacement) }
        reject_tree(root, "#{label} in run-ingest.ts", "55 works x 2 req/work = 110/100")
      end
    end
  end

  def test_rejects_extra_egress_call_in_fetch_anitabi_points
    with_tree do |root|
      rewrite(root, SOURCES, POINTS_CALL, "await fetchAnitabi(\"lite\", bangumiId, cfg); #{POINTS_CALL}")
      reject_tree(root, "extra egress call in sources.ts:fetchAnitabiPoints", "55 works x 2 req/work = 110/100")
    end
  end

  def test_rejects_two_requests_using_one_signed_transport
    with_tree do |root|
      rewrite(root, SOURCES, SIGNED_CALL, "#{SIGNED_CALL.delete_prefix('return ')} #{SIGNED_CALL}")
      reject_tree(root, "reused signed transport", "55 works x 2 req/work = 110/100")
    end
  end

  def test_rejects_private_helper_egress_call_in_sources
    with_tree do |root|
      helper = 'async function warmLite<T>(id: string, cfg: SourceConfig): Promise<{ ok: boolean }> ' \
               '{ await fetchAnitabi("lite", id, cfg); return { ok: true }; }'
      rewrite(root, SOURCES, POINTS_CALL, "await warmLite(bangumiId, cfg); #{POINTS_CALL}")
      rewrite(root, SOURCES, "function normalizePoints(", "#{helper}\nfunction normalizePoints(")
      reject_tree(root, "private helper egress call in sources.ts", "55 works x 2 req/work = 110/100")
    end
  end

  def test_rejects_chokepoint_bypasses_in_ingest
    {
      "signedEgressFetch" => "import { signedEgressFetch } from './anitabi-egress';\nexport const run = () => signedEgressFetch('k', fetch);\n",
      "fetchAnitabi" => "export const run = (id: string) => fetchAnitabi('points', id, {});\n",
      "direct Anitabi origin" => "export const run = (id: string) => fetch(`https://api.anitabi.cn/bangumi/${id}/lite`);\n",
      "direct egress origin" => "export const run = () => fetch('https://animichi-anitabi-egress.fly.dev/anitabi/points/1');\n",
      "ANITABI_EGRESS_BASE_URL" => "import { ANITABI_EGRESS_BASE_URL } from './anitabi-egress';\nexport const run = () => fetch(ANITABI_EGRESS_BASE_URL);\n",
    }.each do |consequence, source|
      with_tree do |root|
        write_file(root, "workers/catalog/src/ingest/bypass.ts", source)
        reject_tree(root, "chokepoint bypass (#{consequence}) in ingest/", consequence)
      end
    end
  end

  def test_rejects_a_data_peak_above_70_even_below_the_global_ceiling
    with_tree do |root|
      rewrite(root, AnitabiEgressCeiling::CRON_CONFIG, "export const DAILY_WORK_CAP = 35;", "export const DAILY_WORK_CAP = 51;")
      reject_tree(root, "DAILY_WORK_CAP raised to 51", "71/100 requests")
    end
  end

  def test_rejects_wrangler_cron_added_to_exceed_rolling_ceiling
    with_tree do |root|
      rewrite(root, AnitabiEgressCeiling::WRANGLER_CONFIG,
              'crons = ["0 4 * * *", "0 6 * * *", "17 * * * *"]',
              'crons = ["0 4 * * *", "0 6 * * *", "0 6 * * *", "0 6 * * *", "17 * * * *"]')
      reject_tree(root, "added daily crons in wrangler.toml exceeding 100", "125 works x 1 req/work = 125/100")
    end
  end

  def test_rejects_wrangler_cron_shifted_to_exceed_rolling_ceiling
    with_tree do |root|
      rewrite(root, AnitabiEgressCeiling::WRANGLER_CONFIG, '"17 * * * *"', '"*/10 * * * *"')
      rewrite(root, AnitabiEgressCeiling::CRON_CONFIG,
              'export const TTL_REFRESH_CRON = "17 * * * *";',
              'export const TTL_REFRESH_CRON = "*/10 * * * *";')
      reject_tree(root, "TTL_REFRESH_CRON shifted to every 10 minutes", "105 works x 1 req/work = 105/100")
    end
  end

  def test_rejects_unmapped_cron_in_wrangler_toml
    with_tree do |root|
      rewrite(root, AnitabiEgressCeiling::WRANGLER_CONFIG,
              'crons = ["0 4 * * *", "0 6 * * *", "17 * * * *"]',
              'crons = ["0 4 * * *", "0 6 * * *", "17 * * * *", "5 * * * *"]')
      reject_tree(root, "unmapped cron in wrangler.toml", "5 * * * *")
    end
  end

  def test_rejects_unplaced_cap_constant_in_cron_config
    with_tree do |root|
      rewrite(root, AnitabiEgressCeiling::CRON_CONFIG,
              "export const DAILY_WORK_CAP = 35;",
              "export const DAILY_WORK_CAP = 35;\nexport const EXTRA_BATCH_CAP: number = 5;")
      reject_tree(root, "unplaced *CAP* constant in cron-config.ts", "EXTRA_BATCH_CAP")
    end
  end

  private

  def with_tree
    Dir.mktmpdir("anitabi-egress-ceiling-mutation-") do |root|
      copied_paths.each do |relative|
        FileUtils.mkdir_p(File.join(root, File.dirname(relative)))
        FileUtils.cp(File.join(ROOT, relative), File.join(root, relative))
      end
      yield root
    end
  end

  def copied_paths
    globs = SOURCE_GLOBS.flat_map { |pattern| Dir.glob(File.join(ROOT, pattern)).map { |p| p.delete_prefix("#{ROOT}/") } }
    (STATIC_FILES + globs).uniq.sort
  end

  def rewrite(root, relative, needle, replacement)
    path = File.join(root, relative)
    source = File.read(path)
    changed = source.sub(needle, replacement)
    refute_equal source, changed, "mutation needle missing in #{relative}: #{needle}"
    File.write(path, changed)
  end

  def write_file(root, relative, content)
    path = File.join(root, relative)
    FileUtils.mkdir_p(File.dirname(path))
    File.write(path, content)
  end

  def run_contract(root)
    Open3.capture3({ "TEST_REPOSITORY_ROOT" => root }, RbConfig.ruby, File.join(root, CONTRACT))
  end

  def reject_tree(root, label, consequence)
    out, err, status = run_contract(root)
    refute status.success?, "mutation survived: #{label}\n#{out}#{err}"
    assert_includes out + err, consequence, "mutation must name its consequence: #{label}\n#{out}#{err}"
  end

  def accept_tree(root, label)
    out, err, status = run_contract(root)
    assert status.success?, "an unmutated copy must pass: #{label}\n#{out}#{err}"
    out + err
  end
end
