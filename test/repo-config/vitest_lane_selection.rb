# frozen_string_literal: true
# The files a vitest lane selects, checked by test/repo-config/package-test-segments.test.rb and
# test/repo-config/vitest-lane-selection.test.rb.
#
# VitestLaneSelection turns a package's `--config <file>` into the files the lane runs: it reads the
# include through IncludeDeclaration, then expands those globs against the package tree with vitest's
# tinyglobby 0.2.17 semantics. When it cannot read a config form it reports `unreadable` rather than
# guessing a selection from it.
class VitestLaneSelection
  CONFIG = /--config\s+(\S+)/
  TRAILING_GLOBSTAR = %r{(?:\A|/)\*\*\z}
  DOT_ENTRY = /\A\.\.?\z/

  attr_reader :unreadable, :files

  def initialize(package, command)
    @package = package
    declaration = IncludeDeclaration.new(File.read(File.join(package, command[CONFIG, 1].to_s)))
    @files = readable_globs(declaration).flat_map { |glob| expand(glob) }.select { |path| File.file?(File.join(package, path)) }
  end

  private

  # tinyglobby follows a symlinked directory a `**` walks into and Ruby's glob does not, so a glob
  # that would is unreadable too — a filesystem fact IncludeDeclaration cannot see from the text alone.
  def readable_globs(declaration)
    @unreadable = declaration.unreadable
    globs = declaration.globs
    return [] if @unreadable
    return refuse("walks a ** into a symlinked directory, which this test cannot read") if globs.any?(&method(:linked?))
    globs
  end

  def refuse(reason)
    @unreadable = reason
    []
  end

  # Ruby's glob is brought into line with tinyglobby's (`dot: true`, case-sensitive, files only):
  # `FNM_DOTMATCH` with its `.` entries dropped, each hit re-matched case-sensitively, and a trailing
  # `**` read at any depth, where Ruby reads one level.
  def expand(glob)
    pattern = glob.sub(TRAILING_GLOBSTAR) { |globstar| "#{globstar}/*" }
    Dir.glob(pattern, File::FNM_DOTMATCH, base: @package).select do |path|
      path.split("/").none?(DOT_ENTRY) && File.fnmatch(pattern, path, File::FNM_PATHNAME | File::FNM_DOTMATCH)
    end
  end

  def linked?(glob)
    segments = glob.split("/")
    return false unless segments.include?("**")
    walk = [*segments.take_while { |segment| !segment.include?("*") }, "**", "*"].join("/")
    paths = Dir.glob(walk, File::FNM_DOTMATCH, base: @package).map { |path| File.join(@package, path) }
    paths.any? { |path| File.symlink?(path) && File.directory?(path) }
  end
end

# The include a vitest config declares, read from its text — `globs`, or `unreadable` with the reason
# it could not be read. The config is not evaluated; it is read only in one shape and refused in any
# other. Comments are dropped first (a line comment to its CR / LF / U+2028 / U+2029 terminator, or a
# `/* */`, never one inside a string) and every string is blanked, then the remaining skeleton must be
# an optional leading `import { defineConfig } from "vitest/config"` and one
# `export default defineConfig({ test: { <identifier>: <string | number | boolean | string array>,
# ... } })` — a computed or escaped key, a spread, a `mergeConfig` or other call, a different import,
# or a statement outside that export leaves a skeleton this reader refuses. Within the shape it still
# refuses an unquoted `exclude`, `root`, `dir` or `testNamePattern` key — read on the skeleton, so a
# word inside a string cannot trip it — and an `include` that is not one literal array of quoted
# globs (`include` must appear exactly once and not inside a string). Each glob is `/`-separated
# segments of lowercase letters, digits, `._-` and single `*`s, or a lone `**`, with no empty, `.`
# or `..` segment; a `!` exclusion is a glob it will not read. Uppercase is left out: on a
# case-insensitive disk tinyglobby opens a literal directory in any case.
class IncludeDeclaration
  STRING = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/m
  COMMENT = %r{#{STRING}|//[^\n\r\u2028\u2029]*|/\*.*?\*/}m
  IMPORT = %r{\A\s*import\s*\{\s*defineConfig\s*\}\s*from\s*["']vitest/config["']\s*;?}
  VALUE = %r{""|\[\s*(?:""\s*,\s*)*(?:"")?\s*\]|-?\d[\d_]*(?:\.\d+)?|true|false}
  ENTRY = %r{[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*#{VALUE}}
  SHAPE = %r{\A\s*export\s+default\s+defineConfig\(\s*\{\s*test\s*:\s*\{\s*(?:#{ENTRY}\s*,?\s*)*\}\s*,?\s*\}\s*\)\s*;?\s*\z}
  REFUSED_KEY = /\b(exclude|root|dir|testNamePattern)\b/
  INCLUDE_WORD = /\binclude\b/
  INCLUDE = /\binclude\s*:\s*\[([^\]]*)\]\s*[,}]/
  QUOTED_LIST = /\A\s*(?:(?:"[^"]*"|'[^']*')\s*(?:,\s*|\z))*\z/
  QUOTED = /"([^"]*)"|'([^']*)'/
  SEGMENT = %r{(?!\.\.?(?:/|\z))(?:\*\*(?=/|\z)|(?:[a-z0-9._-]|\*(?!\*))+)}
  GLOB = %r{\A#{SEGMENT}(?:/#{SEGMENT})*\z}

  attr_reader :unreadable, :globs

  def initialize(source)
    code = without_comments(source)
    reason = unreadable_reason(code, skeleton(code))
    @globs = reason ? refuse(reason) : globs_of(code)
  end

  private

  def unreadable_reason(code, skeletal)
    return "has a shape this test cannot read" unless SHAPE.match?(skeletal)
    return "uses #{skeletal[REFUSED_KEY, 1]}, which this test cannot read" if REFUSED_KEY.match?(skeletal)
    body = (code[INCLUDE, 1] if code.scan(INCLUDE_WORD).one? && skeletal.scan(INCLUDE_WORD).one?)
    "has an include array this test cannot read" unless body&.match?(QUOTED_LIST)
  end

  def skeleton(code)
    code.sub(IMPORT, " ").gsub(STRING, '""')
  end

  def globs_of(code)
    globs = code[INCLUDE, 1].scan(QUOTED).map { |double, single| double || single }
    globs.all?(GLOB) ? globs : refuse("has an include glob this test cannot read")
  end

  def without_comments(source)
    source.gsub(COMMENT) { |token| token.start_with?("/") ? " " : token }
  end

  def refuse(reason)
    @unreadable = reason
    []
  end
end
