# SUT: schema-preflight.sh waits out the migrator's 503 within a cap and stops at once on a 403.
# frozen_string_literal: true
require_relative 'support/schema-preflight-harness'

class SchemaPreflightIdentityOutageTest < SchemaPreflightCase
  # The migrator answers 503 when it cannot fetch GitHub's signing keys and so cannot check who is
  # calling; the wait is bounded, and a 403 — its verdict on the token — is never waited out.
  def test_a_503_is_retried_and_the_run_passes_when_it_clears
    @environment['PROBE_STATUS'] = '503 200'
    assert preflight.last.success?
    assert_equal '2', File.read(File.join(@directory, 'post-count'))
  end

  def test_a_503_that_never_clears_stops_at_the_cap
    @environment['PROBE_STATUS'] = '503'
    refute preflight.last.success?
    assert_equal '2', File.read(File.join(@directory, 'post-count'))
  end

  def test_a_403_is_not_retried
    @environment['PROBE_STATUS'] = '403 200'
    refute preflight.last.success?
    assert_equal '1', File.read(File.join(@directory, 'post-count'))
  end
end
