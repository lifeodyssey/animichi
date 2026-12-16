# SUT: cd.yml migrations reach the database only through the authenticated migrator.
require "minitest/autorun"
require_relative "repository-yaml"

class CdMigrationsTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  CD_FILE = File.join(ROOT, ".github", "workflows", "cd.yml")
  # The apply runs migrate-through-worker.sh through the action that mints the migrator's token.
  CALLER = "$/.github/actions/call-migrator"
  APPLY = "migrate-through-worker"
  RETIREMENT_SCRIPT = "bash scripts/delivery/retire-migrator-container.sh"
  EDGE_RETIREMENT_SCRIPT = "bash scripts/delivery/retire-edge-container.sh"
  MIGRATION_TARGETS = { "stage" => ["staging", "vars.MIGRATOR_STAGING_URL"],
                        "promote-production" => ["production", "vars.MIGRATOR_PRODUCTION_URL"] }.freeze
  # Nothing in CD may apply the chain except through the migrator Worker: a `psql`, a
  # `prisma db migrate`, or a migration CLI installed into the runner would each be a second
  # apply path with a credential of its own. The one staging step that reaches the database
  # directly, the rebuild of a schema stranded on the Atlas chain, applies no chain and is
  # pinned to staging by cd-stage.test.rb.
  DIRECT_APPLY = ["prisma db migrate", "neonctl"].freeze

  def setup
    @source = File.read(CD_FILE)
    @cd = RepositoryYaml.parse(@source)
  end

  def calls?(step, client)
    step["uses"] == CALLER && step.dig("with", "client") == client
  end

  def client_index(steps, client)
    steps.index { |step| calls?(step, client) }
  end

  def test_every_environment_migrates_through_the_worker
    MIGRATION_TARGETS.each do |job, (environment, url)|
      step = @cd.dig("jobs", job, "steps").to_a.find { |item| calls?(item, APPLY) }
      assert(!step.nil?, "cd.yml:#{job}: must migrate through #{CALLER} with client #{APPLY}")
      assert_equal environment, step.dig("with", "environment")
      assert(step.dig("with", "migrator-url").to_s.include?(url),
             "cd.yml:#{job}: the migration must name the #{environment} migrator (#{url})")
    end
  end

  def test_no_job_applies_the_chain_itself
    # `psql` is rejected over the whole workflow with word boundaries: a line-ending
    # `... | psql` has no trailing space, so a per-step substring check for "psql "
    # missed it. The remaining markers stay checked per job over uses/run.
    refute_match(/\bpsql\b/, @source, "cd.yml: `psql` reaches the database outside the migrator")
    @cd.fetch("jobs").each_key do |job|
      text = @cd.dig("jobs", job, "steps").to_a.map { |step| "#{step['uses']}\n#{step['run']}" }.join("\n")
      DIRECT_APPLY.each do |marker|
        assert(!text.include?(marker),
                         "cd.yml:#{job}: `#{marker}` reaches the database outside the migrator")
      end
    end
  end

  # #1621: the owner deleted the artifact-level production baseline gate rather than rehousing
  # it. What protects production is the `production` environment's own approval, so the job that
  # migrates it must declare that environment — a promotion job without one has no gate at all.
  def test_production_migration_runs_under_the_approved_environment
    environment = @cd.dig("jobs", "promote-production", "environment")
    name = environment.is_a?(Hash) ? environment["name"] : environment
    assert_equal("production", name,
                 "cd.yml:promote-production: the production migration must run under the approved environment")
  end

  # The pre-publication compatibility read left with the Atlas ledger it read (#1634): with one
  # authority the only preflight worth running is the one against the migrator this release just
  # published, and that one still precedes the apply. The registry read left with the images it
  # read (#1717): `seal.rb` names no image and `ReleaseSnapshot.validate_images` refuses one, so
  # `inspect-images.rb` validated an empty set. What stays asserted here is the selected
  # snapshot's own verification before every mutation, and the native preflight before the apply.
  # Staging's eighth is the rebuild of a schema stranded on the Atlas chain.
  MUTATIONS = { "stage" => 8, "promote-production" => 7 }.freeze
  STAGING_REBUILD = "bash infra/database-access/reset-staging-baseline.sh"
  DATABASE_ACCESS = "release/foundation/infra/database-access"
  SNAPSHOT_VERIFICATION = "$/.github/actions/hydrate-release"

  def test_snapshot_verification_precedes_every_actual_mutation
    %w[stage promote-production].each do |job|
      steps = @cd.dig("jobs", job, "steps")
      verified = steps.index { |step| step["uses"] == SNAPSHOT_VERIFICATION }
      refute_nil verified, "#{job}: the selected snapshot must be verified before it is deployed"
      mutations = steps.each_index.select { |i| mutates?(steps[i]) }
      assert_equal MUTATIONS.fetch(job), mutations.length
      mutations.each { |i| assert_operator i, :>, verified }
    end
  end

  def test_native_preflight_precedes_the_apply_in_every_job
    %w[stage promote-production].each do |job|
      steps = @cd.dig("jobs", job, "steps")
      preflight = client_index(steps, "schema-preflight")
      apply = client_index(steps, APPLY)
      refute_nil preflight, "#{job}: the native preflight must run"
      assert_operator apply, :>, preflight, "#{job}: the apply must follow its preflight"
    end
  end

  # The retired mode cannot come back quietly: it read a ledger no authority writes any more.
  def test_no_job_runs_the_retired_atlas_only_preflight
    @cd.fetch("jobs").each_value do |job|
      job.fetch("steps", []).each { |step| refute_match(/--atlas-only/, step["run"].to_s) }
    end
  end

  def mutates?(step)
    step.dig("with", "command") == "up" || calls?(step, APPLY) ||
      step["run"].to_s.match?(/wrangler deploy|publish-services\.sh|migrate-through-worker\.sh|retire-migrator-container\.sh|retire-edge-container\.sh|reset-staging/)
  end

  def test_native_graph_is_published_before_preview_and_application_changes
    %w[stage promote-production].each do |job|
      steps = @cd.dig('jobs', job, 'steps')
      publish = steps.index { |step| step['name'] == 'Publish the selected migrator' }
      retirements = ['Retire the migrator container application', 'Retire the edge container application']
                    .map { |name| steps.index { |step| step['name'] == name } }
      preview = steps.index { |step| step['name'] == 'Preview the selected native migration graph' }
      retirements.each { |retirement| refute_nil retirement }
      refute_nil preview
      retirements.each { |retirement| assert_operator retirement, :<, publish }
      assert_operator publish, :<, preview
      before_preview = retirements + [publish, earlier_mutation(job)]
      later_mutations = steps.each_index.select { |i| mutates?(steps[i]) } - before_preview
      later_mutations.each { |i| assert_operator preview, :<, i }
    end
  end

  # The one other mutation each job makes before its preview: staging's rebuild, and production's
  # database access, which its migrator cannot be published without (cd-production-release).
  def earlier_mutation(job)
    @cd.dig('jobs', job, 'steps').index do |step|
      job == 'stage' ? step['run'] == STAGING_REBUILD : step.dig('with', 'work-dir') == DATABASE_ACCESS
    end
  end

  def test_each_environment_retires_only_its_named_application
    MIGRATION_TARGETS.each do |job, (environment, _url)|
      step = @cd.dig('jobs', job, 'steps').find { |item| item['name'] == 'Retire the migrator container application' }
      refute_nil step
      assert_equal "#{RETIREMENT_SCRIPT} #{environment}", step['run']
    end
  end

  # #1605 removes the edge container and deploys `deleted_classes = ["RuntimeContainer"]`.
  # Wrangler only retires applications that remain in configuration, so the same CD owns
  # the edge's application deletion — and it has to happen before the api bundle that
  # carries the class deletion reaches the platform.
  def test_each_environment_retires_the_edge_application_before_the_service_publication
    MIGRATION_TARGETS.each do |job, (environment, _url)|
      steps = @cd.dig('jobs', job, 'steps')
      edge = steps.index { |step| step['run'].to_s.include?("#{EDGE_RETIREMENT_SCRIPT} #{environment}") }
      assert(!edge.nil?, "cd.yml:#{job}: must retire the edge application with `#{EDGE_RETIREMENT_SCRIPT} #{environment}`")
      publish = steps.index { |step| step['run'].to_s.include?('.github/scripts/release/publish-services.sh') }
      assert(!publish.nil?, "cd.yml:#{job}: no step publishes the selected services")
      assert_operator edge, :<, publish
    end
  end
end
