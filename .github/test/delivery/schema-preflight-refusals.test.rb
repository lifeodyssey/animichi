# SUT: schema-preflight.sh fails closed on unavailable or incompatible migration ledgers, and on
# a step handed no migrator token.
# frozen_string_literal: true
require_relative 'support/schema-preflight-harness'

class ReleaseSchemaGateTest < SchemaPreflightCase
  # One authority, one identity (#1634, #1635): the request carries the selected schema identity
  # and nothing the receiver would have to ignore.
  def test_sends_only_verified_identity_metadata_to_existing_endpoint
    output, error, status = preflight
    assert status.success?, error
    request = JSON.parse(File.read(File.join(@directory, 'preflight-request.json')))
    assert_equal %w[expectedPrismaRef], request.keys.sort
    refute_includes output + error, TOKEN
  end

  # A step handed no token (no mint step before it, or an expression naming another step,
  # which evaluates to '') stops before any request, in one line, rather than send an empty bearer.
  # The token a step is handed is presented and never printed: schema-preflight-log-hygiene.test.sh.
  { 'unset' => nil, 'empty' => '' }.each do |name, value|
    define_method("test_a_step_handed_an_#{name}_token_stops_before_any_request") do
      @environment['MIGRATOR_OIDC_TOKEN'] = value
      output, error, status = preflight
      refute status.success?
      assert_equal "::error::MIGRATOR_OIDC_TOKEN is required for staging\n", output + error
      refute File.exist?(File.join(@directory, 'calls.log'))
    end
  end

  def test_native_preflight_binds_the_selected_prisma_contract
    _output, error, status = preflight
    assert status.success?, error
    request = JSON.parse(File.read(File.join(@directory, 'preflight-request.json')))
    assert_equal 'b' * 64, request['expectedPrismaRef']
  end

  def test_native_preflight_reads_the_real_generated_contract
    source = File.expand_path('../../../packages/pi-session-neon/src/contract.json', __dir__)
    FileUtils.cp(source, File.join(@directory, 'release/migrator/bundle/contract.json'))
    target = JSON.parse(File.read(source)).fetch('storage').fetch('storageHash')
    @served['prismaTarget'] = target
    @body['prisma'] = { 'targetHash' => target, 'markerHash' => target, 'migrations' => [], 'usedLiveMarker' => true }
    _output, error, status = preflight
    assert status.success?, error
    assert_equal target, JSON.parse(File.read(File.join(@directory, 'preflight-request.json')))['expectedPrismaRef']
  end

  def test_a_migrator_serving_another_identity_cannot_pass_preflight
    @served['prismaTarget'] = 'c' * 64
    refute preflight.last.success?
    refute File.exist?(File.join(@directory, 'schema-preflight.json'))
  end

  def test_native_target_substitution_is_refused
    @body['prisma']['targetHash'] = 'c' * 64
    refute preflight.last.success?
  end

  def test_preview_without_live_marker_evidence_is_refused
    @body['prisma']['usedLiveMarker'] = false
    refute preflight.last.success?
  end

  def test_empty_path_without_matching_installed_marker_is_refused
    @body['prisma']['migrations'] = []
    refute preflight.last.success?
  end

  def test_native_replay_with_matching_marker_and_empty_path_is_allowed
    @body['prisma']['markerHash'] = 'b' * 64
    @body['prisma']['migrations'] = []
    assert preflight.last.success?
  end

  def test_missing_contract_refuses_before_any_request
    File.unlink(File.join(@directory, 'release/migrator/bundle/contract.json'))
    refute preflight.last.success?
    refute File.exist?(File.join(@directory, 'preflight-request.json'))
  end

  def test_native_preflight_rechecks_after_a_rollout_race
    @environment['PROBE_STATUS'] = '409 200'
    assert preflight.last.success?
    assert_equal '2', File.read(File.join(@directory, 'post-count'))
  end

  def test_schema_refusal_is_not_retried_as_a_rollout
    @environment['PROBE_STATUS'] = '422 200'
    refute preflight.last.success?
    assert_equal '1', File.read(File.join(@directory, 'post-count'))
  end

  def test_missing_bootstrap_route_is_not_success
    @environment['PROBE_STATUS'] = '404'
    refute preflight.last.success?
  end

  def test_schema_refusal_is_not_success
    @environment['PROBE_STATUS'] = '422'
    refute preflight.last.success?
  end

  def test_unavailable_ledger_is_not_success
    @environment['PROBE_STATUS'] = '503'
    refute preflight.last.success?
  end

  def test_an_incompatible_verdict_is_not_success
    @body['compatible'] = false
    refute preflight.last.success?
  end

  def test_a_missing_native_preview_is_not_compatible_evidence
    @body.delete('prisma')
    refute preflight.last.success?
  end

  def test_a_marker_that_is_neither_empty_nor_a_contract_hash_is_refused
    @body['prisma']['markerHash'] = 'not-a-hash'
    refute preflight.last.success?
  end

  def test_http_endpoint_refuses_before_request_body_or_identity
    @environment['MIGRATOR_URL'] = 'http://migrator.example.invalid'
    refute preflight.last.success?
    refute File.exist?(File.join(@directory, 'preflight-request.json'))
  end
end
