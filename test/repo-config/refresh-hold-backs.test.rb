# SUT: test/repo-config/refresh-hold-backs.rb — the hold-back register's documented refresh
# (#1736). `pnpm outdated -r --format json` is the registry view and the derivation keeps the
# pins whose DECLARED specifier does not admit the age-eligible latest. The round-1 review found
# the drift labels inverted and the follow-up issue at risk of being dropped by `--write`, so
# both directions of the report and the issue carry-over are pinned here (must-fixes 1 and 5).
# The refresh reaches every workspace the register covers: infra is a member of the repository's
# workspace, and infra/database-access is a workspace of its own, read against its own manifest.
# The snapshot records the workspaces the refresh ran in, so the report names one it never did.
require "minitest/autorun"
require "fileutils"
require "json"
require "open3"
require "psych"
require "tmpdir"
require_relative "dependency_hold_backs"
require_relative "refresh-hold-backs"

class RefreshHoldBacksTest < Minitest::Test
  include HoldBacks

  REFRESH = File.expand_path("refresh-hold-backs.rb", __dir__)
  DATABASE_ACCESS_MANIFEST = "infra/database-access/package.json"
  # A linked worktree's hooks export GIT_DIR, which would point `git init` at another repository.
  GIT_ENV = { "GIT_DIR" => nil, "GIT_WORK_TREE" => nil, "GIT_INDEX_FILE" => nil }.freeze
  # The stand-in for pnpm, at the edge of the process: it logs the directory it runs in with its
  # arguments and answers with the `outdated.json` in that directory, so a run in the wrong place
  # both reads the wrong answer and says where it ran.
  FAKE_PNPM = <<~'SH'
    #!/bin/sh
    printf '%s %s\n' "$(pwd -P)" "$*" >> "$FAKE_PNPM_LOG"
    cat outdated.json
  SH
  # One manifest for each glob the register read before infra joined it, each holding its own package.
  READ_BEFORE_INFRA = { "package.json" => "root-pin", "apps/web/package.json" => "apps-pin",
                        "workers/api/package.json" => "workers-pin", "packages/contract/package.json" => "packages-pin",
                        "e2e/package.json" => "e2e-pin" }.freeze

  def entry(package, issue = nil, declared_in: WORKSPACE_MANIFEST)
    { "package" => package, "declared" => "1.0.0", "latest" => "1.1.0",
      "declaredIn" => declared_in, "issue" => issue }.compact
  end

  # The registry view `pnpm outdated -r --format json` prints, naming `latest` for every package given.
  def outdated(packages, latest)
    JSON.generate(packages.to_h { |package| [package, { "current" => "1.0.0", "wanted" => "1.0.0", "latest" => latest }] })
  end

  def places(entries)
    entries.map { |found| [found.package, found.declaredIn] }
  end

  # A throwaway workspace: its `pnpm-workspace.yaml` holding `settings`, and one manifest per path
  # declaring that path's package at `^1.0.0`.
  def write_workspace(root, dir, settings, pins)
    write(root, File.join(dir, WORKSPACE_MANIFEST), Psych.dump(settings))
    pins.each { |path, package| write(root, path, JSON.generate("devDependencies" => { package => "^1.0.0" })) }
  end

  def write(root, relative, text)
    FileUtils.mkdir_p(File.dirname(File.join(root, relative)))
    File.write(File.join(root, relative), text)
  end

  # Two workspaces in a git repository, since the refresh finds workspaces among the files git sees,
  # each with the answer pnpm gives in its directory, and a snapshot derived over the `recorded`
  # workspaces with no entry yet. The repository's catalog holds root-pin;
  # infra/database-access's manifest holds shared, which the root catalog declares at a range that
  # admits the release database-access's answer names.
  def write_two_workspaces(root, recorded = [".", "infra/database-access"])
    system(GIT_ENV, "git", "init", "--quiet", root, exception: true)
    write_workspace(root, ".", { "packages" => ["infra"], "catalog" => { "root-pin" => "^1.0.0", "shared" => "^2.0.0" } }, {})
    write_workspace(root, "infra/database-access", { "packages" => [] }, DATABASE_ACCESS_MANIFEST => "shared")
    write(root, "outdated.json", outdated(["root-pin"], "2.0.0"))
    write(root, "infra/database-access/outdated.json", outdated(["shared"], "2.1.0"))
    write(root, FIXTURE, JSON.generate("workspaces" => recorded, "holdbacks" => []))
  end

  # The documented refresh, run as the command it is, with the stand-in pnpm first on PATH.
  def run_refresh(root, *arguments)
    write(root, ".bin/pnpm", FAKE_PNPM)
    File.chmod(0o755, File.join(root, ".bin/pnpm"))
    env = { "PATH" => "#{root}/.bin:#{ENV.fetch('PATH')}", "TEST_REPOSITORY_ROOT" => root, "FAKE_PNPM_LOG" => "#{root}/.bin/log" }
    Open3.capture2e(env, RbConfig.ruby, REFRESH, *arguments).first
  end

  # The register is `before` and the derivation is `after`: a pin only the tree has is one to
  # add, an entry only the register has is one to drop. Round 1, must-fix 1: the swapped labels
  # told the reader the opposite.
  def test_the_drift_adds_a_pin_the_register_lacks_and_drops_a_stale_entry
    assert_equal ["add hono (pnpm-workspace.yaml)", "drop zod (pnpm-workspace.yaml)"],
                 HoldBacks.drift_between([entry("zod", 1745)], [entry("hono")])
    assert_equal ["add zod (pnpm-workspace.yaml)", "drop hono (pnpm-workspace.yaml)"],
                 HoldBacks.drift_between([entry("hono")], [entry("zod", 1745)])
  end

  def test_an_issue_the_registry_cannot_know_is_not_drift
    assert_empty HoldBacks.drift_between([entry("zod", 1745)], [entry("zod")])
  end

  # `--write` must not drop a hand-recorded follow-up card, and must not invent one for a pin it
  # has never seen. Round 1, must-fix 5.
  def test_write_carries_a_registered_issue_over_and_invents_none
    carried = HoldBacks.with_carried_issues([entry("zod"), entry("h3")], [entry("zod", 1745)])
    assert_equal 1745, carried.first.fetch("issue")
    refute carried.last.key?("issue"), "a new entry must not carry an invented issue"
  end

  # Two workspaces can hold one package. Each pin is its own entry, so neither the report nor the
  # carried issue folds one into the other.
  def test_one_package_held_in_two_workspaces_is_two_entries
    root, database_access = entry("typescript", 1745), entry("typescript", 1746, declared_in: DATABASE_ACCESS_MANIFEST)
    assert_equal ["add typescript (#{DATABASE_ACCESS_MANIFEST})"], HoldBacks.drift_between([root], [root, database_access])
    derived = [entry("typescript"), entry("typescript", declared_in: DATABASE_ACCESS_MANIFEST)]
    assert_equal [1745, 1746], HoldBacks.with_carried_issues(derived, [root, database_access]).map { |found| found.fetch("issue") }
  end

  # Infra is a member of the repository's workspace, so a release its manifest's range does not
  # admit is a pin the refresh reports, declared in infra's manifest.
  def test_the_refresh_reports_a_pin_infra_holds
    derived = Derivation.new(Declarations.new, outdated(["@pulumi/pulumi"], "99.0.0")).entries
    assert_equal [["@pulumi/pulumi", "infra/package.json"]], places(derived)
  end

  # Taking infra in leaves the places read before it as they were: in a tree with the repository's
  # own `packages:`, a held pin in each of them is reported where it is declared.
  def test_the_places_read_before_infra_still_report_their_pins
    Dir.mktmpdir("hold-back-refresh-") do |root|
      write_workspace(root, ".", { "packages" => Declarations.new.workspace.fetch("packages") }, READ_BEFORE_INFRA)
      derived = Derivation.new(Declarations.new(root), outdated(READ_BEFORE_INFRA.values, "2.0.0")).entries
      assert_equal READ_BEFORE_INFRA.map { |path, package| [package, path] }.sort, places(derived).sort
    end
  end

  # The members come from `packages:`, so a form the reader cannot mirror is refused by name: a `**`
  # would read the manifests under node_modules, and a negation would be read as a directory.
  def test_a_workspace_member_the_reader_cannot_mirror_is_refused
    ["packages/**", "!infra"].each do |member|
      Dir.mktmpdir("hold-back-refresh-") do |root|
        write_workspace(root, ".", { "packages" => [member] }, {})
        error = assert_raises(RuntimeError) { Declarations.new(root) }
        assert_includes error.message, "#{member.inspect} is a workspace member this register cannot read"
      end
    end
  end

  # infra/database-access is a workspace of its own: the refresh asks pnpm in each workspace's own
  # directory and reads each answer against that workspace's declarations, so the root catalog
  # admitting the same package's latest does not hide the pin database-access holds below it.
  def test_the_refresh_asks_pnpm_in_each_workspace_and_reads_each_answer_there
    Dir.mktmpdir("hold-back-refresh-") do |root|
      write_two_workspaces(root)
      report = run_refresh(root)
      assert_equal ["  add root-pin (pnpm-workspace.yaml)", "  add shared (#{DATABASE_ACCESS_MANIFEST})"], report.lines(chomp: true)
      asked = [root, File.join(root, "infra/database-access")].map { |dir| "#{File.realpath(dir)} outdated -r --format json" }
      assert_equal asked, File.readlines(File.join(root, ".bin/log"), chomp: true)
    end
  end

  # The tree holds infra/database-access and the snapshot was derived over the repository's workspace
  # alone, so the report leads with the workspace to add, before the pins the refresh found there.
  def test_the_refresh_reports_a_workspace_the_snapshot_was_not_derived_over
    Dir.mktmpdir("hold-back-refresh-") do |root|
      write_two_workspaces(root, ["."])
      assert_equal "  add workspace infra/database-access", run_refresh(root).lines(chomp: true).first
    end
  end

  # `--write` records the workspaces it derived over, found in the tree, so the snapshot says where it
  # looked and the contract can name a workspace it never did. The tree holds a third workspace no
  # snapshot has recorded, so only a list found in the tree matches.
  def test_write_records_the_workspaces_the_derivation_ran_in
    Dir.mktmpdir("hold-back-refresh-") do |root|
      write_two_workspaces(root, ["."])
      write_workspace(root, "tools/standalone", { "packages" => [] }, {})
      write(root, "tools/standalone/outdated.json", outdated([], "1.0.0"))
      run_refresh(root, "--write")
      assert_equal [".", "infra/database-access", "tools/standalone"], JSON.parse(File.read(File.join(root, FIXTURE))).fetch("workspaces")
    end
  end
end
