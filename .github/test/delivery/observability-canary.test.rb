# SUT: .github/lib/release/observability-canary.mjs and .github/scripts/release/run-observability-canary.mjs
# — the staging observability leak canary: the probes' requests (query-string email and
# Turnstile token through /healthz; fake BYOK key and base URL through an ingress-only
# chat turn the anonymous gate refuses locally, no Turnstile token for turnstile.ts to
# spend at siteverify), each probe's own positive-control User-Agent and the gateway
# x-request-id it records to prove the logs export carried it, the verdicts (200 and
# 401/403 pass, anything else fails), the refusals before any request or any file
# (every loopback host, a missing or half Access pair), and the guard that keeps
# marker values, held credentials and request headers out of the document and summary.
require 'minitest/autorun'
require 'fileutils'
require 'json'
require 'open3'
require 'tmpdir'

class ObservabilityCanaryTest < Minitest::Test
  ROOT = ENV.fetch('TEST_REPOSITORY_ROOT', File.expand_path('../../..', __dir__))
  LIB = File.join(ROOT, '.github/lib/release/observability-canary.mjs')
  CLI = File.join(ROOT, '.github/scripts/release/run-observability-canary.mjs')
  ORIGIN = 'https://animichi-staging.example'
  ID = '9-1-0123abcd'
  ACCESS = { 'CF_ACCESS_CLIENT_ID' => 'id.access.canary', 'CF_ACCESS_CLIENT_SECRET' => 'secret.access.canary' }.freeze
  MARKERS = ["canary-#{ID}@example.com", "turnstile-canary-#{ID}", "sk-canary-#{ID}", "canary-#{ID}.invalid"].freeze
  HAPPY = [[200, 'cf-ray-healthz', 'request-id-healthz'], [403, 'cf-ray-chat', 'request-id-chat']].freeze
  LOOPBACK = ['http://localhost:9930', 'http://127.0.0.1:9930', 'http://[::1]:9930'].freeze
  HALF = [{}, ACCESS.slice('CF_ACCESS_CLIENT_ID'), ACCESS.slice('CF_ACCESS_CLIENT_SECRET')].freeze
  LIB_REFUSALS = (LOOPBACK.map { |origin| [origin, ACCESS, 'never sent to a loopback origin'] } +
                  HALF.map { |pair| [ORIGIN, pair, 'CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must both be declared'] }).freeze
  CLI_REFUSALS = (LOOPBACK.map { |origin| [[origin], ACCESS, 'never sent to a loopback origin'] } +
                  HALF.map { |pair| [[ORIGIN], pair, 'must both be declared'] } +
                  [[[], ACCESS, 'usage']]).freeze
  GUARD_REFUSALS = MARKERS.map { |marker| [%({ "format": 1, "note": "#{marker}" }), marker, 'marker value(s)'] } +
                   [['{ "format": 1, "note": "secret.access.canary" }', 'secret.access.canary', 'declared-credential:CF_ACCESS_CLIENT_SECRET']].freeze

  # The run driver: the lib driven from stdin with a fake fetch and a fixed clock, so no request reaches a socket.
  RUN = <<~JS
    const { pathToFileURL } = await import('node:url');
    const lib = await import(pathToFileURL(process.env.CANARY_LIB).href);
    const calls = [];
    const answers = JSON.parse(process.env.CANARY_ANSWERS);
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body, redirect: init.redirect, headers: { ...init.headers } });
      const answer = answers.shift();
      return new Response('{}', { status: answer[0], headers: { 'cf-ray': answer[1], 'x-request-id': answer[2] } });
    };
    try {
      const doc = await lib.runObservabilityCanary({ origin: process.env.CANARY_ORIGIN, env: JSON.parse(process.env.CANARY_ENV), fetchImpl, now: () => 0, randomHex: () => '0123abcd' });
      console.log(JSON.stringify({ doc, calls, summary: lib.canarySummary(doc) }));
    } catch (error) {
      console.log(JSON.stringify({ refused: error.message, calls }));
      process.exitCode = 1;
    }
  JS
  # The guard driver: `assertSafeCanaryDocument` judged on a poisoner's document.
  GUARD = <<~JS
    const { pathToFileURL } = await import('node:url');
    const lib = await import(pathToFileURL(process.env.CANARY_LIB).href);
    try {
      lib.assertSafeCanaryDocument(JSON.parse(process.env.CANARY_DOCUMENT), { CF_ACCESS_CLIENT_ID: 'id.access.canary', CF_ACCESS_CLIENT_SECRET: 'secret.access.canary' }, JSON.parse(process.env.CANARY_SENSITIVE));
      console.log(JSON.stringify({ verdict: 'published' }));
    } catch (error) {
      console.log(JSON.stringify({ verdict: 'refused', message: error.message }));
      process.exitCode = 1;
    }
  JS

  def setup
    @dir = Dir.mktmpdir('observability-canary-')
  end

  def teardown
    FileUtils.remove_entry(@dir)
  end

  def run_canary(answers: HAPPY, credentials: ACCESS, origin: ORIGIN)
    drive(RUN, 'CANARY_ORIGIN' => origin, 'CANARY_ANSWERS' => answers.to_json,
      'CANARY_ENV' => { 'GITHUB_RUN_ID' => '9', 'GITHUB_RUN_ATTEMPT' => '1' }.merge(credentials).to_json)
  end

  def guard(document)
    out, _err, status = drive(GUARD, 'CANARY_DOCUMENT' => document, 'CANARY_SENSITIVE' => MARKERS.to_json)
    [JSON.parse(out), status]
  end

  def drive(source, environment)
    Open3.capture3({ 'PATH' => ENV.fetch('PATH'), 'CANARY_LIB' => LIB }.merge(environment),
                    'node', '--input-type=module', chdir: @dir, stdin_data: source)
  end

  # The real entry, as cd.yml invokes it; only its refusal paths run here.
  def cli(arguments, credentials)
    Open3.capture3({ 'PATH' => ENV.fetch('PATH') }.merge(credentials), 'node', CLI, *arguments, chdir: @dir)
  end

  def test_the_healthz_probe_carries_the_email_and_turnstile_markers
    out, _err, status = run_canary
    assert status.success?
    healthz = JSON.parse(out).fetch('calls').fetch(0)
    assert_equal "#{ORIGIN}/healthz?email=canary-#{ID}@example.com", healthz.fetch('url')
    assert_equal ['GET', 'manual'], [healthz.fetch('method'), healthz.fetch('redirect')]
    headers = healthz.fetch('headers')
    assert_equal ['animichi-canary-9-1-0123abcd-healthz', 'turnstile-canary-9-1-0123abcd', 'id.access.canary', 'secret.access.canary'],
                 [headers.fetch('User-Agent'), headers.fetch('cf-turnstile-response'), headers.fetch('CF-Access-Client-Id'), headers.fetch('CF-Access-Client-Secret')]
  end

  def test_the_chat_probe_carries_the_byok_markers_and_no_turnstile_token
    out, _err, status = run_canary
    assert status.success?
    chat = JSON.parse(out).fetch('calls').fetch(1)
    assert_equal "#{ORIGIN}/v1/chat", chat.fetch('url')
    assert_equal ['POST', '{"message":"canary"}', 'manual'], [chat.fetch('method'), chat.fetch('body'), chat.fetch('redirect')]
    headers = chat.fetch('headers')
    assert_equal ['application/json', 'animichi-canary-9-1-0123abcd-chat', 'sk-canary-9-1-0123abcd', 'https://canary-9-1-0123abcd.invalid/v1'],
                 [headers.fetch('content-type'), headers.fetch('User-Agent'), headers.fetch('x-byok-key'), headers.fetch('x-byok-base-url')]
    refute headers.key?('cf-turnstile-response'), 'a Turnstile token here would be spent at siteverify'
  end

  def test_expected_answers_pass_and_the_document_records_only_the_route
    out, _err, status = run_canary(answers: [[200, 'cf-ray-healthz', 'request-id-healthz'], [401, 'cf-ray-chat', 'request-id-chat']])
    assert status.success?, 'a 401 chat refusal passes like a 403'
    doc = JSON.parse(out).fetch('doc')
    assert_equal [1, 'staging', ID, "animichi-canary-#{ID}", '1970-01-01T00:00:00.000Z'],
                 [doc.fetch('format'), doc.fetch('environment'), doc.fetch('canary_id'), doc.fetch('control_marker'), doc.fetch('observed_at')]
    healthz, chat = doc.fetch('probes')
    assert_equal ['healthz-query-turnstile', "animichi-canary-#{ID}-healthz", 'GET', '/healthz', [200], 200, 'cf-ray-healthz', 'request-id-healthz', 0, %w[query:email header:cf-turnstile-response]],
                 [healthz.fetch('name'), healthz.fetch('control_marker'), healthz.fetch('method'), healthz.fetch('path'), healthz.fetch('expected_statuses'), healthz.fetch('status'), healthz.fetch('cf_ray'), healthz.fetch('request_id'), healthz.fetch('duration_ms'), healthz.fetch('marker_kinds')]
    assert_equal ['chat-byok-ingress', "animichi-canary-#{ID}-chat", 'POST', '/v1/chat', [401, 403], 401, 'cf-ray-chat', 'request-id-chat', %w[header:x-byok-key header:x-byok-base-url]],
                 [chat.fetch('name'), chat.fetch('control_marker'), chat.fetch('method'), chat.fetch('path'), chat.fetch('expected_statuses'), chat.fetch('status'), chat.fetch('cf_ray'), chat.fetch('request_id'), chat.fetch('marker_kinds')]
    refute_includes JSON.generate(doc), '?', 'the query string carries the email marker; the document records the route only'
  end

  def test_a_healthz_answer_off_200_fails_the_run
    out, _err, status = run_canary(answers: [[500, 'cf-ray-healthz', 'request-id-healthz']])
    refute status.success?
    assert_includes JSON.parse(out).fetch('refused'), 'probe healthz-query-turnstile answered 500'
  end

  def test_a_chat_turn_that_accepts_the_fake_key_fails_the_run
    out, _err, status = run_canary(answers: [[200, 'cf-ray-healthz', 'request-id-healthz'], [200, 'cf-ray-chat', 'request-id-chat']])
    refute status.success?
    assert_includes JSON.parse(out).fetch('refused'), 'probe chat-byok-ingress answered 200'
  end

  def test_the_lib_refuses_loopback_hosts_and_half_access_pairs_before_any_request
    LIB_REFUSALS.each do |origin, credentials, message|
      out, _err, status = run_canary(origin: origin, credentials: credentials)
      refute status.success?, "#{origin} #{credentials.inspect}"
      assert_includes JSON.parse(out).fetch('refused'), message
      assert_empty JSON.parse(out).fetch('calls'), "#{origin}: the refusal is sent before any request"
    end
  end

  def test_the_cli_refuses_loopback_hosts_half_pairs_and_a_missing_origin_writing_nothing
    CLI_REFUSALS.each do |arguments, credentials, message|
      _out, err, status = cli(arguments, credentials)
      refute status.success?, "#{arguments.inspect} #{credentials.inspect}"
      assert_includes err, message
      refute File.exist?(File.join(@dir, 'observability-canary.json')), "#{arguments.inspect}: a refused run must publish nothing"
    end
  end

  def test_the_guard_refuses_each_marker_and_the_access_secret_without_repeating_them
    GUARD_REFUSALS.each do |document, never_echo, message|
      result, status = guard(document)
      refute status.success?, document
      assert_equal 'refused', result.fetch('verdict'), document
      assert_includes result.fetch('message'), message, document
      assert_includes result.fetch('message'), 'nothing was written', document
      refute_includes result.fetch('message'), never_echo, 'a guard that echoes the value has leaked it a second time'
    end
  end

  def test_the_guard_passes_a_document_without_any_sensitive_value
    result, status = guard('{ "format": 1, "probes": [] }')
    assert status.success?
    assert_equal 'published', result.fetch('verdict')
  end

  def test_the_summary_and_the_document_carry_the_grep_identifiers_and_nothing_sensitive
    out, _err, status = run_canary
    assert status.success?
    parsed = JSON.parse(out)
    text = "#{JSON.generate(parsed.fetch('doc'))} #{parsed.fetch('summary').join(' ')}"
    ["canary_id #{ID}", "control_marker animichi-canary-#{ID}", 'healthz-query-turnstile 200 cf_ray cf-ray-healthz request_id request-id-healthz',
     'chat-byok-ingress 403 cf_ray cf-ray-chat request_id request-id-chat'].each { |snippet| assert_includes text, snippet }
    (MARKERS + ACCESS.values).each { |value| refute_includes text, value }
    entry = File.read(CLI)
    assert_includes entry, 'canarySummary', 'stdout is the guarded document\'s summary and nothing else'
    ['x-byok-key', 'x-byok-base-url', 'cf-turnstile-response', 'CF-Access-Client-Id'].each { |header| refute_includes entry, header }
  end

  def test_the_loopback_grammar_and_access_headers_match_the_contract_module
    canary = File.read(LIB)
    contract = File.read(File.join(ROOT, 'packages/contract/src/access-service-token.ts'))
    %w[localhost .localhost [::1] [::] 0.0.0.0 127. CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET CF-Access-Client-Id CF-Access-Client-Secret].each do |literal|
      assert_includes canary, literal, 'the canary is the third spelling of the loopback grammar'
      assert_includes contract, literal
    end
  end
end
