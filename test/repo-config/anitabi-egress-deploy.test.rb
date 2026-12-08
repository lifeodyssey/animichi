# SUT: the egress service's one deploy command and the fly.toml it hands to Fly.
#
# Nothing here logs in to Fly: every rule below is one flyctl applies to these
# two files before it uploads anything, so a break is red on the pull request
# instead of on the operator's terminal. How the deploy could fail:
#
#   - `[build] dockerfile` is written from the repository root. flyctl joins it
#     to fly.toml's own directory, and the config beats `--dockerfile` on the
#     command line, so the first deploy looked for
#     apps/anitabi-egress/apps/anitabi-egress/Dockerfile and stopped.
#   - `[build] dockerfile` is missing. flyctl then looks in the directory it
#     uploads, the repository root, which has no Dockerfile.
#   - the uploaded directory is not the repository root, so the Dockerfile's
#     COPY of the workspace lockfile finds nothing.
#   - the command leaves `--ha` at its default, and Fly creates two machines.
#   - the command is spelled `fly`, an alias the deploy workflow's runner lacks.
require "minitest/autorun"
require "json"

class AnitabiEgressDeployTest < Minitest::Test
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  PACKAGE = "apps/anitabi-egress"
  FLY_CONFIG = "#{PACKAGE}/fly.toml"
  DEPLOY_SCRIPT = "deploy:fly"
  # pnpm runs a package script in the package's directory, so the command moves
  # to the directory it uploads before it names one.
  DEPLOY_COMMAND = /\Acd (?<upload>\S+) && flyctl deploy \. --config (?<config>\S+)(?<flags>(?: --\S+)*)\z/
  # The key inside its own section: no line between the two opens another one.
  BUILD_DOCKERFILE = /^\[build\]$(?:\n(?!\[).*)*?\n\s*dockerfile\s*=\s*"([^"]+)"/

  def test_fly_finds_the_dockerfile_the_config_names
    path = File.join(PACKAGE, configured_dockerfile)
    assert File.file?(File.join(ROOT, path)),
           "#{FLY_CONFIG}: flyctl reads `[build] dockerfile` from fly.toml's own directory, so it looks for " \
           "#{path}, which does not exist"
  end

  def test_the_deploy_command_uploads_the_repository_root
    uploaded = File.expand_path(deploy_command[:upload], File.join(ROOT, PACKAGE))
    assert_equal File.expand_path(ROOT), uploaded,
                 "`#{DEPLOY_SCRIPT}` must upload the repository root: the Dockerfile copies the workspace lockfile from it"
  end

  def test_the_deploy_command_reads_the_egress_config
    assert_equal FLY_CONFIG, deploy_command[:config],
                 "`#{DEPLOY_SCRIPT}` must deploy from #{FLY_CONFIG}, named from the directory it uploads"
  end

  def test_the_deploy_command_asks_for_one_machine
    assert_includes deploy_command[:flags].split, "--ha=false",
                    "`flyctl deploy` creates two machines unless `--ha=false` is passed, and fly.toml has no key for it"
  end

  private

  def deploy_command
    script = JSON.parse(read("#{PACKAGE}/package.json")).fetch("scripts")[DEPLOY_SCRIPT].to_s
    match = script.match(DEPLOY_COMMAND)
    refute_nil match, "#{PACKAGE}/package.json: `#{DEPLOY_SCRIPT}` is the one deploy command and must read " \
                      "`cd <directory> && flyctl deploy . --config <path> <flags>` (got #{script.inspect})"
    match
  end

  def configured_dockerfile
    match = read(FLY_CONFIG).match(BUILD_DOCKERFILE)
    refute_nil match, "#{FLY_CONFIG} sets no `[build] dockerfile`, so flyctl would look for one in the repository root"
    match[1]
  end

  def read(path)
    File.read(File.join(ROOT, path))
  end
end
