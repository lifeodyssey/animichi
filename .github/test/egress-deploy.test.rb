# SUT: .github/workflows/egress-deploy.yml — the egress service's deployment (ADR 0011). A merge that
# changes the deployed service asks for the production approval, then one job checks the Fly app,
# deploys, checks that the service answers, and returns to the previous image when it does not.
#
# How it could fail: it deploys without the approval, or approving it also starts the full promotion;
# a change to the service does not start it; Fly's credential is open before it is needed or to
# third-party code; a failed check lets the deploy go ahead; a broken release stays up; a return to the
# previous image hides the failure, or runs where it cannot help.
require "minitest/autorun"
require_relative "repository-yaml"

class EgressDeployTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  PACKAGE = "apps/anitabi-egress"
  BEFORE = "Check the app before deploying"
  DEPLOY = "Deploy the service"
  ANSWERS = "Check that the service answers"
  RETURN = "Return to the previous image"
  AFTER = "Check the app after deploying"
  # The setup and every check, with room to spare: each answer check asks for under three minutes.
  CHECK_MINUTES = 15
  STARTED = "${{ !cancelled() && steps.before.outcome == 'success' }}"
  STEPS = ["actions/checkout", "actions/setup-node", "superfly/flyctl-actions/setup-flyctl", "Log into Pulumi Cloud",
           "Open the egress configuration", "Require the egress configuration",
           BEFORE, DEPLOY, ANSWERS, RETURN, AFTER].freeze
  # The Dockerfile's COPY sources inside the package, and the files that decide how the image is built
  # and run. The workspace lockfile it also copies is left out (ADR 0011).
  DEPLOYED = ["#{PACKAGE}/Dockerfile", "#{PACKAGE}/anitabi-api-surface.json", "#{PACKAGE}/fly.toml",
              "#{PACKAGE}/package.json", "#{PACKAGE}/src/**"].freeze

  def setup
    @workflow = RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/egress-deploy.yml"))
    @cd = RepositoryYaml.load_file(File.join(ROOT, ".github/workflows/cd.yml"))
  end

  def job
    @workflow.fetch("jobs").fetch("deploy")
  end

  def steps
    job.fetch("steps")
  end

  def label(step)
    step["name"] || step["uses"].split("@").first
  end

  def step(name)
    steps.find { |item| label(item) == name }.tap { |item| refute_nil item, name }
  end

  def test_a_merge_that_changes_the_deployed_service_starts_it
    triggers = RepositoryYaml.triggers(@workflow)
    assert_equal %w[push workflow_dispatch], triggers.keys
    assert_equal({ "branches" => ["main"], "paths" => DEPLOYED }, triggers.fetch("push").transform_values(&:sort))
  end

  def test_a_dispatch_can_only_waive_the_daily_window_check
    flag = RepositoryYaml.triggers(@workflow).dig("workflow_dispatch", "inputs", "allow_during_daily_window")
    assert_equal({ "required" => false, "type" => "boolean", "default" => false }, flag.slice("required", "type", "default"))
    assert_match(/05:50.{0,10}06:30 UTC/, flag.fetch("description"))
    assert_match(/address/i, flag.fetch("description"))
    assert_match(/machine/i, flag.fetch("description"))
  end

  def test_only_a_dispatch_can_enable_the_override
    assert_equal({ "ALLOW_DEPLOY_DURING_BUSY_WINDOW" =>
                   "${{ github.event_name == 'workflow_dispatch' && inputs.allow_during_daily_window == true }}" },
                 step(BEFORE).fetch("env"))
    assert_equal 1, job.to_s.scan("inputs.allow_during_daily_window").length
  end

  def test_every_package_file_the_image_copies_starts_it
    copied = File.read(File.join(ROOT, PACKAGE, "Dockerfile")).scan(%r{^COPY (#{PACKAGE}/\S+) }).flatten
    refute_empty copied, "the Dockerfile copies nothing from #{PACKAGE}, so this test would pass vacuously"
    copied.each { |path| assert_includes DEPLOYED.map { |glob| glob.delete_suffix("/**") }, path }
  end

  def test_it_waits_for_the_production_approval_in_a_run_of_its_own
    assert_equal "production", job.fetch("environment")
    assert_equal "${{ github.repository == 'lifeodyssey/animichi' && github.ref == 'refs/heads/main' }}", job.fetch("if")
    assert_equal({ "group" => "egress-deploy", "cancel-in-progress" => false }, job.fetch("concurrency"))
    assert_equal %w[deploy alert-failure], @workflow.fetch("jobs").keys
  end

  def test_the_job_runs_exactly_its_steps_in_order
    assert_equal STEPS, steps.map { |item| label(item) }
  end

  def test_it_holds_only_the_permissions_it_uses
    assert_equal({ "contents" => "read" }, @workflow.fetch("permissions"))
    assert_equal({ "contents" => "read", "id-token" => "write" }, job.fetch("permissions"))
  end

  def test_it_opens_only_the_egress_configuration
    login = @cd.dig("jobs", "promote-production", "steps").find { |item| item["name"] == "Log into Pulumi Cloud" }
    assert_equal login, step("Log into Pulumi Cloud")
    assert_equal({ "environment" => "lifeodyssey/animichi/egress",
                   "export-environment-variables" => "ANITABI_EGRESS_EXPECTED_IPV4,FLY_API_TOKEN" },
                 step("Open the egress configuration").fetch("with"))
  end

  # Every command runs on node and flyctl alone, so nothing from the package registry runs beside
  # Fly's credential.
  def test_no_installed_package_runs_beside_the_credential
    refute_match(/\b(?:pnpm|npm|npx|corepack)\b/, job.to_s)
    after = steps.drop(STEPS.index("Open the egress configuration") + 1)
    assert_empty after.filter_map { |item| item["uses"] }
  end

  def test_flyctl_is_pinned
    flyctl = step("superfly/flyctl-actions/setup-flyctl")
    assert_match(/@[0-9a-f]{40}\z/, flyctl.fetch("uses"))
    assert_match(/\A\d+\.\d+\.\d+\z/, flyctl.dig("with", "version"))
  end

  def test_each_step_runs_the_package_script_it_is_named_for
    assert_equal PACKAGE, job.dig("defaults", "run", "working-directory")
    assert_equal({ BEFORE => "node --run check:before-deploy", DEPLOY => "node --run deploy:fly",
                   ANSWERS => "node --run check:service-answers", AFTER => "node --run check:after-deploy" },
                 [BEFORE, DEPLOY, ANSWERS, AFTER].to_h { |name| [name, step(name).fetch("run")] })
  end

  def test_a_failed_check_stops_the_deploy
    [BEFORE, DEPLOY].each { |name| refute step(name).key?("if"), "#{name} must not run after a failure" }
  end

  # A deploy that failed may still have replaced the machine, so both checks run after it either way.
  def test_the_service_and_the_app_are_checked_after_every_deploy_that_started
    assert_equal %w[before answers], [BEFORE, ANSWERS].map { |name| step(name)["id"] }
    [ANSWERS, AFTER].each { |name| assert_equal STARTED, step(name).fetch("if"), name }
  end

  # A step that runs out of time fails, and the checks, the return and the alert follow. A job that does
  # is cancelled, and none of them run, so both deploys must run out first.
  def test_a_deploy_that_hangs_fails_its_step_before_the_job_is_cancelled
    limits = [DEPLOY, RETURN].map { |name| step(name).fetch("timeout-minutes") }
    assert_operator limits.sum + CHECK_MINUTES, :<=, job.fetch("timeout-minutes")
  end

  # The previous image repairs a service that does not answer and nothing else. The job stays failed,
  # so the alert still opens.
  def test_a_release_that_does_not_answer_returns_to_the_previous_image
    assert_equal "${{ failure() && steps.answers.outcome == 'failure' && steps.before.outputs.previous_image != '' }}",
                 step(RETURN).fetch("if")
    assert_equal({ "PREVIOUS_IMAGE" => "${{ steps.before.outputs.previous_image }}" }, step(RETURN).fetch("env"))
    assert_equal ['node --run deploy:fly -- --image "$PREVIOUS_IMAGE" --rollback', "node --run check:service-answers"],
                 step(RETURN).fetch("run").lines.map(&:strip)
  end
end
