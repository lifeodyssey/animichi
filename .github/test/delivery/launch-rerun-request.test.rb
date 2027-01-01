# SUT: .github/scripts/release/launch-rerun-request.mjs
require "minitest/autorun"
require "open3"
require "json"

class LaunchRerunRequestTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../../..", __dir__))
  SCRIPT = File.join(ROOT, ".github/scripts/release/launch-rerun-request.mjs")
  URL = "https://animichi.com/catalog/admin/launch-slot"
  INPUT = { LAUNCH_URL: URL, CATALOG_ADMIN_TOKEN: "secret-test", UTC_DAY: "2026-12-28", SLOT: "a",
            EXPECTED_ATTEMPT: "2", REASON: "private-test", REQUESTED_BY: "ops[bot]", WORKFLOW_RUN_ID: "123" }.freeze

  def request(changes = {}, status: 200)
    code = <<~JS
      import { sendRerun } from "#{SCRIPT}";
      import assert from 'node:assert/strict';
      import { EventEmitter } from 'node:events';
      const send = (url, options, done) => {
        assert.equal(url, "#{URL}");
        assert.equal(options.method, "POST");
        assert.equal(options.headers.Authorization, "Bearer secret-test");
        assert.equal(options.headers["Content-Type"], "application/json");
        const req = new EventEmitter();
        req.setTimeout = (ms) => assert.equal(ms, 1080000);
        req.end = (body) => {
          const message = JSON.parse(body);
          assert.equal(typeof message.expectedAttempt, "number");
          assert.equal(message.reason, "private-test");
          console.log(message.idempotencyKey);
          const res = new EventEmitter();
          res.statusCode = #{status};
          res.resume = () => res.emit("end");
          done(res);
        };
        return req;
      };
      await sendRerun(#{INPUT.merge(changes).to_json}, send);
    JS
    output, result = Open3.capture2e("node", "--input-type=module", "-e", code)
    refute_match(/private-test|secret-test/, output)
    [output, result]
  end

  def test_posts_attempt_two_and_one
    output, status = request
    assert status.success?, output
    assert_includes output, "launch-2026-12-28-a-r2"
    output, status = request({ EXPECTED_ATTEMPT: "1" })
    assert status.success?, output
    assert_includes output.lines.map(&:strip), "launch-2026-12-28-a"
  end

  def test_invalid_target_and_attempt_never_send
    [{ LAUNCH_URL: URL + "/" }, { LAUNCH_URL: URL + "?x" }, { EXPECTED_ATTEMPT: "2.1" }, { EXPECTED_ATTEMPT: "1x" }].each do |change|
      output, status = request(change)
      refute status.success?
      refute_includes output, "launch-2026"
    end
  end

  def test_invalid_inputs_do_not_post
    [{ SLOT: "z" }, { UTC_DAY: "2026-02-29" }, { REASON: "" }, { REASON: "x" * 281 }, { REASON: "a\nb" }].each do |change|
      output, status = request(change)
      refute status.success?
      assert_includes output, "Invalid launch input"
    end
  end

  def test_http_failure_is_redacted_and_fails_the_job
    output, status = request(status: 409)
    refute status.success?
    assert_includes output, "409"
  end
end
