# frozen_string_literal: true

# SUT: outbound Anitabi destinations in production JS/TS. The egress service
# owns the network. Raw image fields may still be normalized for stored data.
require "minitest/autorun"
require "find"
require_relative "anitabi_egress_typescript"

class AnitabiNoDirectFetchTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  SCRIPT = /\.[cm]?[jt]sx?\z/
  NON_RUNTIME = %r{(?:\A|/)(?:\.git|node_modules|dist|coverage|\.wrangler|\.output|\.tanstack|e2e|docs|(?:[\w-]+-)?tests?|__tests__)(?:/|\z)}
  FETCH = /\b(?:fetch|fetchImpl|\w+Fetch)\s*(?:\?\.)?\s*\(/
  IMPORT = /\bfrom\s*["'](\.[^"']+)["']/
  HOST = %r{(?:["'`/]|\A)(?:api|image)\.anitabi\.cn\.?(?![\w.-])}i

  def test_only_egress_can_request_anitabi
    sources = production_sources
    assert_includes sources, "workers/api/src/proxy/image-proxy.ts"
    assert_includes sources, "workers/catalog/src/media/img.ts"
    assert sources.values.any? { |code| code.match?(FETCH) }, "no fetch calls scanned"
    assert_empty violations(sources), "Anitabi requests belong in apps/anitabi-egress"
  end

  def test_detects_calls_and_separate_url_builders
    sources = {
      "src/a.ts" => 'fetch("https://api.anitabi.cn/bangumi/1")',
      "src/b.ts" => 'globalThis.fetch(new URL(`https://IMAGE.ANITABI.CN./${path}`))',
      "src/c.ts" => 'const host = "image.anitabi" + ".cn"; fetch(`https://${host}`)',
      "src/base.ts" => 'export const base = "https://image.anitabi.cn";',
      "src/load.ts" => "import { base } from './base.js';\nawait deps.fetchImpl(base)",
    }
    assert_equal ["src/a.ts:1", "src/b.ts:1", "src/base.ts:1", "src/c.ts:1", "src/load.ts:2"], violations(sources)
  end

  def test_data_parsers_cannot_add_a_fetch
    parser = 'const IMAGE_BASE = "https://image.anitabi.cn";'
    assert_empty violations("src/parse.ts" => parser)
    assert_equal ["src/parse.ts:2"], violations("src/parse.ts" => "#{parser}\nconst url = 'https://api.anitabi.cn';")
    assert_equal ["src/parse.ts:2"], violations("src/parse.ts" => "#{parser}\nfetch(url)")
    assert_equal ["src/read.ts:2"], violations(
      "src/parse.ts" => parser,
      "src/read.ts" => "import { parse } from './parse';\nfetchImpl(parse(row))"
    )
  end

  def test_comments_and_unrelated_fetches_are_not_destinations
    code = <<~JS
      // https://api.anitabi.cn
      /* image.anitabi.cn */
      fetch("https://image.anitabi.cn.example.org");
    JS
    assert_empty violations("src/data.ts" => strip_comments(code))
  end

  private

  def production_sources
    sources = {}
    Find.find(ROOT) do |file|
      path = file.delete_prefix("#{ROOT}/")
      next if file == ROOT
      Find.prune if path == "apps/anitabi-egress" || path.match?(NON_RUNTIME)
      next unless path.match?(SCRIPT) && !path.match?(/\.(?:test|spec|stories|d)\.[^.]+\z/)

      sources[path] = strip_comments(File.read(file))
    end
    sources
  end

  def strip_comments(source)
    AnitabiEgressCeiling::TypeScriptSource.strip_comments(source)
  end

  # Enrichment expands a relative source for storage. Keep even that literal
  # in the import graph and reject any network use of the declaring module.
  STORED_BASE = /^const IMAGE_BASE = "https:\/\/image\.anitabi\.cn";$/

  def destinations(sources)
    sources.filter_map do |path, code|
      joined = code.gsub(/["'`]\s*\+\s*["'`]/, "")
      [path, joined] if joined.match?(HOST)
    end.to_h
  end

  def line_number(code, pattern)
    index = code.index(pattern)
    code[0...index].count("\n") + 1 if index
  end

  def imports_destination?(path, code, destinations)
    code.scan(IMPORT).any? do |(relative)|
      target = File.expand_path(relative, File.dirname(path)).sub(SCRIPT, "")
      destinations.include?(target)
    end
  end

  def violations(sources)
    builders = destinations(sources)
    targets = builders.keys.map { |path| File.expand_path(path).sub(SCRIPT, "") }
    sources.filter_map do |path, code|
      builder = builders[path]
      next unless builder || imports_destination?(path, code, targets)

      line = line_number(builder.sub(STORED_BASE, ""), HOST) if builder
      line ||= line_number(code, FETCH)
      "#{path}:#{line}" if line
    end.sort
  end
end
