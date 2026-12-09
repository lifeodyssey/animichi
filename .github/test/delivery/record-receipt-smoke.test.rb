# SUT: record-receipt.mjs records the smoke result the production job observed, and refuses to
# record one nobody observed.
# frozen_string_literal: true
require 'minitest/autorun'
require 'json'
require 'tmpdir'
require 'fileutils'
require 'open3'

class RecordReceiptSmokeTest < Minitest::Test
  ROOT = ENV.fetch('TEST_REPOSITORY_ROOT', File.expand_path('../../..', __dir__))
  SCRIPT = File.join(ROOT, '.github/scripts/release/record-receipt.mjs')
  SOURCE = 'b' * 40
  HASH = 'c' * 64
  VERSION = '22222222-2222-4222-8222-222222222222'
  DEPLOYMENT = '33333333-3333-4333-8333-333333333333'

  def setup
    @dir = Dir.mktmpdir('record-receipt-smoke-')
    { 'release/release.json' => { source_sha: SOURCE, images: {} },
      'release/migrator/bundle/contract.json' => { storage: { storageHash: HASH } },
      'schema-preflight.json' => { compatible: true, prisma: { targetHash: HASH, markerHash: HASH, usedLiveMarker: true, migrations: [] } },
      'selection.json' => { artifact_id: '7' } }.each { |path, content| write(path, content.to_json) }
    %w[migrator catalog users api web].each { |unit| write("release/#{unit}/wrangler.json", worker(unit).to_json) }
    write('pnpm', PNPM)
    File.chmod(0o755, File.join(@dir, 'pnpm'))
  end

  def teardown
    FileUtils.remove_entry(@dir)
  end

  def write(path, content)
    target = File.join(@dir, path)
    FileUtils.mkdir_p(File.dirname(target))
    File.write(target, content)
  end

  def worker(unit)
    { name: unit, main: 'bundle/entry.js', compatibility_date: '2026-01-01', env: { staging: { name: "#{unit}-staging" }, production: { name: unit } } }
  end

  PNPM = <<~SH.freeze
    #!/usr/bin/env bash
    case "$3 $4" in
      'containers list') echo '[]' ;;
      'deployments list') echo '[{"id":"#{DEPLOYMENT}","created_on":"2026-09-16T00:00:00Z","versions":[{"version_id":"#{VERSION}","percentage":100}]}]' ;;
      'versions view') echo '{"id":"#{VERSION}","annotations":{"workers/tag":"sha-#{SOURCE}"},"resources":{"bindings":[]}}' ;;
      *) exit 2 ;;
    esac
  SH

  def record(environment, result)
    _output, error, status = Open3.capture3({ 'PATH' => "#{@dir}:#{ENV.fetch('PATH')}", 'SMOKE_RESULT' => result }, 'node', SCRIPT, environment, chdir: @dir)
    receipt = File.join(@dir, 'receipt.json')
    [status.success?, error, File.exist?(receipt) ? JSON.parse(File.read(receipt)).fetch('smoke') : nil]
  end

  %w[passed challenged domain-closed].each do |result|
    define_method("test_production_records_a_smoke_that_ended_#{result.tr('-', '_')}") do
      recorded, error, smoke = record('production', result)
      assert recorded, error
      assert_equal result, smoke
    end
  end

  ['', nil, 'skipped'].each do |result|
    define_method("test_production_refuses_a_smoke_result_of_#{result.inspect}") do
      recorded, error, smoke = record('production', result)
      refute recorded
      assert_nil smoke
      assert_includes error, 'production smoke ended in no known result'
    end
  end

  # Staging's smoke either passes or stops the job, so a receipt is only ever written after a pass.
  def test_staging_records_a_pass_and_reads_no_result
    recorded, error, smoke = record('staging', nil)
    assert recorded, error
    assert_equal 'passed', smoke
  end
end
