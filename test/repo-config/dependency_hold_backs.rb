# frozen_string_literal: true
# SUT: the hold-back register — every pin that cannot take the release pnpm's own
# policy allows, with the gate its bump fails recorded beside the pin (#1736).
#
# `pnpm outdated -r --format json` is the registry view: the newest release whose age
# clears `minimumReleaseAge`, and the version the lockfile holds. It is not the
# register, because a specifier that already admits that release is a stale lockfile
# line rather than a decision — a plain `pnpm update` takes it and no comment belongs
# beside it. The register's set is therefore the rows whose DECLARED specifier does not
# admit the age-eligible latest. `refresh-hold-backs.rb` derives that set from the
# registry; the committed snapshot `fixtures/dependency-hold-backs.json` is what the
# contract reads, so no test needs the network.
#
# The register covers two workspaces, each read against its own declarations. The
# repository's own reads its root manifest and the manifest of every member its `packages:`
# names, infra's included. infra/database-access is a workspace of its own, with its own
# lockfile and outside those members, but Dependabot updates it as it updates the root
# (`.github/dependabot.yml`), so its pins fall behind the same way.
#
# The human half is one line per entry, in one shape, beside the pin:
#
#   # hold-back: <package>@<declared> -> <latest> fails <gate> — #<issue>, expires <YYYY-MM-DD>
#
# A `package.json` cannot carry a comment, so an entry whose specifier lives in a
# manifest registers in the `# Manifest pins:` block of the repository's
# `pnpm-workspace.yaml`, infra/database-access's manifest included, so the register stays one
# file; a catalog entry registers immediately above its catalog line. A line in that block names
# its manifest in parentheses after the declared range, `<package>@<declared> (<manifest>)`,
# because two manifests can hold one package at one range and each pin needs its own line;
# a line with no manifest named registers a catalog pin. `<issue>` is the
# follow-up card that retires the pin, never the card that recorded the register, and the
# committed snapshot records that number per entry, so a line citing any other issue fails the
# contract. The expiry is read, against the calendar, by `dependency_hold_back_expiry.rb`, and
# whether a declared range admits a release by `npm_range.rb`.
require "json"
require "pathname"
require "psych"
require_relative "npm_range"

module HoldBacks
  ROOT = ENV.fetch("TEST_REPOSITORY_ROOT", File.expand_path("../..", __dir__))
  WORKSPACE_MANIFEST = "pnpm-workspace.yaml"
  FIXTURE = "test/repo-config/fixtures/dependency-hold-backs.json"
  DEPENDENCY_FIELDS = %w[dependencies devDependencies optionalDependencies peerDependencies].freeze
  # The workspaces the register covers, by directory. The repository's own comes first: its
  # workspace manifest is the register.
  WORKSPACES = [".", "infra/database-access"].freeze
  # A `packages:` member this reader mirrors: a directory, or each directory directly under one.
  WORKSPACE_MEMBER = %r{\A[\w.-]+(?:/[\w.-]+)*(?:/\*)?\z}
  # The register line, in its one shape. The manifest is named only on a manifest pin's line; the
  # gate is free text up to the issue ref and the expiry.
  REGISTER_LINE = /\A# hold-back: (?<package>\S+)@(?<declared>\S+)(?: \((?<manifest>[^()\s]+)\))? -> (?<latest>\S+) fails (?<gate>.+?) — #(?<issue>\d+), expires (?<expires>\d{4}-\d{2}-\d{2})\z/
  # The comment block manifest-declared entries register in, and the sentinel that opens it.
  MANIFEST_PINS_MARKER = "# Manifest pins:"
  MINIMUM_RELEASE_AGE_KEY = "minimumReleaseAge"

  # One workspace's package.json manifests, by path from the repository root: the workspace
  # root's, and the manifest of each member its `packages:` names.
  class Manifests
    def initialize(root, dir, members)
      @parsed = Dir.glob(globs(members), base: File.join(root, dir)).sort.to_h do |relative|
        path = Pathname.new(dir).join(relative).to_s
        [path, JSON.parse(File.read(File.join(root, path)))]
      end
    end

    def paths
      @parsed.keys
    end

    # The versions the manifests name themselves, as [specifier, manifest, package]. A
    # `catalog:` specifier is a pointer rather than a version, so it is not one of these.
    def declarations
      @declarations ||= @parsed.flat_map do |path, manifest|
        DEPENDENCY_FIELDS.flat_map { |field| manifest.fetch(field, {}).to_a }
                         .reject { |(_, specifier)| specifier.match?(DECLARED_PROTOCOL) }
                         .map { |(package, specifier)| [specifier, path, package] }
      end
    end

    private

    # A member is a directory or each directory directly under one (`e2e`, `workers/*`). A form
    # this reader cannot mirror, a negation or a `**`, is refused rather than half-read.
    def globs(members)
      ["package.json"] + members.map do |member|
        raise "#{member.inspect} is a workspace member this register cannot read" unless WORKSPACE_MEMBER.match?(member)

        "#{member}/package.json"
      end
    end
  end

  # Every declaration in one workspace that can hold a version: its catalog, and each
  # manifest's own dependency blocks, by path from the repository root.
  class Declarations
    attr_reader :workspace, :dir

    def initialize(root = ROOT, dir = ".")
      @root = root
      @dir = dir
      @workspace = Psych.safe_load(File.read(File.join(root, workspace_manifest))) || {}
      @manifests = Manifests.new(root, dir, @workspace.fetch("packages", []))
    end

    # The workspace manifest, from the repository root: where the catalog lives.
    def workspace_manifest
      Pathname.new(@dir).join(WORKSPACE_MANIFEST).to_s
    end

    def manifest_paths
      @manifests.paths
    end

    # Whether this workspace declares versions in the file at `path`.
    def declares_in?(path)
      path == workspace_manifest || manifest_paths.include?(path)
    end

    def catalog
      @workspace.fetch("catalog", {})
    end

    def overrides
      @workspace.fetch("overrides", {})
    end

    def minimum_release_age_minutes
      @workspace[MINIMUM_RELEASE_AGE_KEY]
    end

    def register_source
      File.read(File.join(@root, workspace_manifest))
    end

    # Where a dependency's version is declared: the catalog when it is catalogued, else the
    # one manifest that names a version itself.
    def specifier_for(package)
      return [catalog[package], workspace_manifest] if catalog.key?(package)

      found = @manifests.declarations.find { |(_, _, name)| name == package }
      found.nil? ? nil : found.first(2)
    end
  end

  # Each workspace the register covers, the repository's own first.
  def self.workspaces(root = ROOT)
    WORKSPACES.map { |dir| Declarations.new(root, dir) }
  end

  # The register lines of a workspace manifest's source, each with its 0-based line and the file
  # declaring the pin it registers: the manifest it names, else the catalog. A pin is an entry by
  # package and declaring file, so a line answers only the entry declared where the line says.
  def self.register_lines(source)
    source.lines.each_with_index.map do |text, index|
      match = REGISTER_LINE.match(text.strip)
      next if match.nil?

      { index: index, package: match[:package], declared: match[:declared], latest: match[:latest],
        declaredIn: match[:manifest] || WORKSPACE_MANIFEST, issue: match[:issue] }
    end.compact
  end

  # What an entry's declaring file says of its package today, read in the workspace that owns
  # that file, so a pin of infra/database-access is never answered by the root catalog.
  def self.declaration_of(entry, workspaces)
    owner = workspaces.find { |workspace| workspace.declares_in?(entry.fetch("declaredIn")) }
    owner&.specifier_for(entry.fetch("package"))
  end

  # The drift between the committed register and a derivation of the tree, as instructions
  # for the hand that refreshes it. `before` is the register (the committed snapshot) and
  # `after` is the tree (what the derivation found), so a pin only the register has is a
  # line to delete and one only the tree has is a line to write. A shared entry is compared on
  # the derived keys alone: `issue` is a follow-up card the registry cannot know, so it is the
  # register line's business, not drift. Round 1, must-fix 1: the two labels were swapped,
  # which told the reader the opposite of the fix.
  def self.drift_between(before, after)
    registered = before.to_h { |entry| [place_of(entry), entry] }
    derived = after.to_h { |entry| [place_of(entry), entry] }
    (derived.keys - registered.keys).map { |place| "add #{label(place)}" } +
      (registered.keys - derived.keys).map { |place| "drop #{label(place)}" } +
      moved_between(registered, derived)
  end

  def self.moved_between(registered, derived)
    (registered.keys & derived.keys).reject { |place| registered[place].slice(*derived[place].keys) == derived[place] }
                                   .map { |place| "move #{label(place)}: #{registered[place].inspect} -> #{derived[place].inspect}" }
  end

  # Which pin an entry is: its package where it is declared, since two workspaces can hold one
  # package and each pin is an entry of its own.
  def self.place_of(entry)
    entry.values_at("package", "declaredIn")
  end

  def self.label(place)
    "#{place.first} (#{place.last})"
  end

  # `--write` rewrites the machine half from the registry, which cannot know which follow-up
  # card a human opened: an entry the snapshot already carries keeps the issue it recorded,
  # and a new entry is written without one — the contract reports it until a card exists.
  def self.with_carried_issues(derived, registered)
    known = registered.to_h { |entry| [place_of(entry), entry["issue"]] }
    derived.map { |entry| entry.merge("issue" => known[place_of(entry)]).compact }
  end

  # The committed snapshot: what the derivation produced, plus the follow-up issue a `--write`
  # carried over, in the shape the contract reads.
  class Snapshot
    def initialize(path = File.join(ROOT, FIXTURE))
      @raw = JSON.parse(File.read(path))
    end

    def refreshed
      @raw.fetch("refreshed")
    end

    def command
      @raw.fetch("command")
    end

    def entries
      @raw.fetch("holdbacks")
    end

    def packages
      entries.map { |entry| entry.fetch("package") }
    end
  end
end
