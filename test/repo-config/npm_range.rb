# frozen_string_literal: true
# The npm half of the hold-back register: whether a declared specifier admits a release, read
# the way npm reads a range (a caret, a tilde, a floor with an optional ceiling, or one exact
# version) with SemVer's precedence for prereleases. `dependency_hold_backs.rb` asks it of every
# row the registry reports below its latest.
module HoldBacks
  # A release a registry hands over. Range bounds may be partial (`<5`), so only a
  # DECLARED specifier is required to be a full triple — a partial one is reported, not guessed.
  VERSION = /\A(?<major>\d+)(?:\.(?<minor>\d+))?(?:\.(?<patch>\d+))?(?:-(?<pre>.+))?\z/
  FULL_VERSION = /\A\d+\.\d+\.\d+(?:-.+)?\z/
  CARET = /\A\^(?<rest>\S+)\z/
  TILDE = /\A~(?<rest>\S+)\z/
  FLOOR = /\A>=(?<floor>\S+)(?:\s+<(?<ceiling>\S+))?\z/
  DECLARED_PROTOCOL = /\A[a-z]+:\z/

  Version = Struct.new(:major, :minor, :patch, :pre) do
    include Comparable

    # A release outranks its own prereleases; the prerelease part carries that ordering. The
    # range readers below start with `version < base`, so this ordering decides ranges, not
    # just the "latest" a registry hands over.
    def <=>(other)
      core = [major, minor, patch] <=> [other.major, other.minor, other.patch]
      return core unless core.zero?

      Prerelease.of(pre) <=> Prerelease.of(other.pre)
    end

    def to_s
      "#{major}.#{minor}.#{patch}#{pre.nil? ? '' : "-#{pre}"}"
    end
  end

  # The prerelease part of a version, ordered per SemVer §11: split into identifiers, numeric
  # ones compared as numbers and ranked below alphanumeric ones. A version with no prerelease
  # is modelled as no identifiers, which outranks every prerelease of the same core and equals
  # another such release — the answer `Comparable` reads for `==`.
  class Prerelease
    include Comparable

    def self.of(text)
      new(text.nil? ? [] : text.split("."))
    end

    def initialize(identifiers)
      @identifiers = identifiers
    end

    def <=>(other)
      return 0 if plain? && other.plain?
      return plain? ? 1 : -1 if plain? || other.plain?

      compare_identifiers(other)
    end

    def plain?
      @identifiers.empty?
    end

    protected

    attr_reader :identifiers

    def compare_identifiers(other)
      identifiers.zip(other.identifiers).each do |one, them|
        next if them.nil?

        found = compare_identifier(one, them)
        return found unless found.zero?
      end
      identifiers.length <=> other.identifiers.length
    end

    # Numeric identifiers compare numerically, a numeric identifier ranks below an
    # alphanumeric one, and alphanumeric identifiers compare in ASCII order.
    def compare_identifier(one, other)
      return one.to_i <=> other.to_i if numeric_identifier?(one) && numeric_identifier?(other)
      return -1 if numeric_identifier?(one)
      return 1 if numeric_identifier?(other)

      one <=> other
    end

    def numeric_identifier?(identifier)
      /\A\d+\z/.match?(identifier)
    end
  end

  def self.parse(text)
    match = VERSION.match(text)
    raise "#{text.inspect} is not a version this register can compare" if match.nil?

    Version.new(match[:major].to_i, match[:minor].to_i, match[:patch].to_i, match[:pre])
  end

  def self.parse_declared(text, name)
    raise "#{name}: #{text.inspect} is not a version this register can compare" unless FULL_VERSION.match?(text)

    parse(text)
  end

  def self.plain?(version)
    version.pre.nil?
  end

  # Whether a declared specifier admits a release. Every form is answered or raised, so a
  # specifier this reader does not know cannot be mistaken for "blocked".
  def self.admits?(specifier, text, name: "")
    version = parse(text)
    case specifier
    when CARET then admits_caret?(parse(Regexp.last_match[:rest]), version)
    when TILDE then admits_tilde?(parse(Regexp.last_match[:rest]), version)
    when FLOOR then admits_floor?(Regexp.last_match, version)
    else admits_exact?(specifier, version, name)
    end
  end

  # npm's rule: a prerelease is admitted only by a range that names a prerelease of the
  # same [major, minor, patch], never by a plain caret.
  def self.admits_caret?(base, version)
    return false if version < base
    return false if stray_prerelease?(base, version)
    return version.patch == base.patch if base.major.zero? && base.minor.zero?
    return version.minor == base.minor if base.major.zero?

    version.major == base.major
  end

  def self.admits_tilde?(base, version)
    return false if version < base
    return false if stray_prerelease?(base, version)

    version.major == base.major && version.minor == base.minor
  end

  def self.stray_prerelease?(base, version)
    return false if version.pre.nil?
    return true if base.pre.nil?

    [version.major, version.minor, version.patch] != [base.major, base.minor, base.patch]
  end

  def self.admits_floor?(match, version)
    return false if version < parse(match[:floor])
    return true if match[:ceiling].nil?

    version < parse(match[:ceiling])
  end

  def self.admits_exact?(specifier, version, name)
    raise "#{name}: #{specifier.inspect} is not a version this register can compare" if specifier.match?(DECLARED_PROTOCOL)

    parse_declared(specifier, name) == version
  end
end
