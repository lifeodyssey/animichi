# frozen_string_literal: true
# The throwaway repository dependency-hold-back-workspaces.test.rb reads the hold-back register in. A
# probe adds workspaces, lockfiles, an ignore rule or a nested worktree to it; the committed files it
# copies are only ever read.
require "fileutils"
require "json"
require "tmpdir"
require_relative "dependency_hold_backs"

# The fixture repository: the contract and its readers, the repository's workspace with a member glob
# and the release-age gate the contract reads, infra/database-access's workspace, and a snapshot
# derived over both that holds no hold-back, so the contract has nothing to report. It is a git
# repository, since the register looks for workspaces among the files git sees as the repository's,
# and its git runs with GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE unset: a linked worktree's hooks
# export GIT_DIR, which would send this repository's commits into another.
class HoldBackFixtureRepository
  SOURCE = File.expand_path("../..", __dir__)
  CONTRACT = "test/repo-config/dependency-hold-backs.test.rb"
  READERS = %w[test/repo-config/dependency_hold_backs.rb test/repo-config/npm_range.rb].freeze
  DATABASE_ACCESS = "infra/database-access"
  GIT_ENV = { "GIT_DIR" => nil, "GIT_WORK_TREE" => nil, "GIT_INDEX_FILE" => nil }.freeze
  # What an install pnpm makes in a directory leaves there, by file.
  INSTALL = { "pnpm-workspace.yaml" => "packages: []\n", "pnpm-lock.yaml" => "lockfileVersion: '9.0'\n" }.freeze

  def self.open
    Dir.mktmpdir("hold-back-workspaces-") { |root| yield new(root) }
  end

  attr_reader :root

  def initialize(root)
    @root = root
    git("init", "--quiet")
    ([CONTRACT] + READERS).each { |relative| write(relative, File.read(File.join(SOURCE, relative))) }
    write("pnpm-workspace.yaml", "packages:\n  - \"workers/*\"\nminimumReleaseAge: 1440\n")
    hold(DATABASE_ACCESS, ["pnpm-workspace.yaml"])
    write(HoldBacks::FIXTURE, JSON.generate("refreshed" => "2026-12-05", "command" => "pnpm outdated -r --format json",
                                           "workspaces" => [".", DATABASE_ACCESS], "holdbacks" => []))
  end

  def write(relative, text)
    FileUtils.mkdir_p(File.dirname(File.join(@root, relative)))
    File.write(File.join(@root, relative), text)
  end

  # The files `names` of an install at `dir`, the whole install by default.
  def hold(dir, names = INSTALL.keys)
    names.each { |name| write(File.join(dir, name), INSTALL.fetch(name)) }
  end

  def git(*arguments)
    system(GIT_ENV, "git", *arguments, chdir: @root, exception: true)
  end

  # A linked worktree at `dir`, checked out from a commit of everything the repository holds: a second
  # copy of its workspaces, as `git worktree add .worktrees/<name>` leaves one in a checkout.
  def nest_worktree(dir)
    git("add", "--all")
    git("-c", "user.name=fixture", "-c", "user.email=fixture@test.invalid", "commit", "--quiet", "--message", "fixture")
    git("worktree", "add", "--quiet", dir)
  end
end
