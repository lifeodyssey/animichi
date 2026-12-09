# frozen_string_literal: true
# The shared driver for the schema-preflight contracts: it fakes `curl` (the migrator's /healthz and
# /preflight answers), writes a sealed release tree, and runs the committed schema-preflight.sh against
# it, so a case asserts on what the script really did.
#
# Not a `*.test.rb`, so `workflow-invocations.test.rb` does not ask PR verification to invoke it; both
# contracts that use it `require_relative` it instead.
require 'minitest/autorun'
require 'tmpdir'
require 'fileutils'
require 'json'
require 'open3'

class SchemaPreflightCase < Minitest::Test
  # What the call-migrator action's mint step hands the preview as MIGRATOR_OIDC_TOKEN.
  TOKEN = 'test-handed-token'

  def setup
    @directory = Dir.mktmpdir
    FileUtils.mkdir_p(File.join(@directory, 'release/migrations'))
    File.write(File.join(@directory, 'curl'), curl_fixture)
    File.chmod(0o755, File.join(@directory, 'curl'))
    @body = { 'compatible' => true }
    bundle = File.join(@directory, 'release/migrator/bundle')
    FileUtils.mkdir_p(bundle)
    File.write(File.join(bundle, 'contract.json'), { 'storage' => { 'storageHash' => 'b' * 64 } }.to_json)
    @body['prisma'] = { 'targetHash' => 'b' * 64, 'markerHash' => 'empty',
                        'migrations' => [{ 'spaceId' => 'app', 'from' => 'empty', 'to' => 'b' * 64 }], 'usedLiveMarker' => true }
    @served = { 'prismaTarget' => 'b' * 64 }
    @environment = request_environment
  end

  def request_environment
    # Every wait the script can spend is the caller's to set, and the suite sets
    # them all: a 503 exhausts its two-attempt cap with a zero-second poll, so
    # `test_unavailable_ledger_is_not_success` proves the fail-closed branch
    # without burning nine real 15-second sleeps (#1770).
    { 'PATH' => "#{@directory}:#{ENV.fetch('PATH')}", 'MIGRATOR_URL' => 'https://migrator.example.invalid',
                     'MIGRATOR_OIDC_TOKEN' => TOKEN,
                     'PROBE_STATUS' => '200', 'BUNDLE_POLL_ATTEMPTS' => '2', 'BUNDLE_POLL_SECONDS' => '0', 'STALE_BUNDLE_ATTEMPTS' => '2',
                     'UNAVAILABLE_ATTEMPTS' => '2', 'UNAVAILABLE_POLL_SECONDS' => '0' }
  end

  def teardown
    FileUtils.remove_entry(@directory)
  end

  def curl_fixture
    <<~'SH'
      #!/usr/bin/env bash
      set -euo pipefail
      printf '%s\n' "$*" >> calls.log
      case "${@: -1}" in
        https://migrator.example.invalid/healthz) cat served.json ;;
        https://migrator.example.invalid/preflight)
          count="$(cat post-count 2>/dev/null || printf '0')"
          printf '%s' "$((count + 1))" > post-count
          code="$(awk -v i="$count" '{print (i + 1 <= NF) ? $(i + 1) : $NF}' <<< "$PROBE_STATUS")"
          cp response.json schema-preflight.json
          [ "$code" != 409 ] || printf '{"error":"stale_prisma_bundle"}' > schema-preflight.json
          printf '%s' "$code" ;;
        *) exit 1 ;;
      esac
    SH
  end

  def preflight
    File.write(File.join(@directory, 'response.json'), @body.to_json)
    File.write(File.join(@directory, 'served.json'), @served.to_json)
    script = File.expand_path('../../../scripts/release/schema-preflight.sh', __dir__)
    Open3.capture3(@environment, 'bash', script, 'staging', chdir: @directory)
  end
end
