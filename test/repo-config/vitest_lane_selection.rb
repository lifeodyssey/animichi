# frozen_string_literal: true
# The files a vitest lane selects, checked by test/repo-config/package-test-segments.test.rb.
#
# The include is read only in a form whose meaning to vitest's tinyglobby 0.2.17 this class matches
# exactly; anything else sets `unreadable` and selects nothing. The form: the word `include` once in
# the config (a later key, quoted or computed, would win), as a key whose value is an array literal
# that ends it (`,` or `}` follows) and holds only quoted strings, commas and whitespace. Each glob
# is `/`-separated segments of lowercase letters, digits, `._-` and single `*`s, or a lone `**`, with
# no empty, `.` or `..` segment. A `!` would be an exclusion, and none is read. Uppercase is left
# out: on a case-insensitive disk tinyglobby opens a literal directory in any case.
#
# Ruby's glob is brought into line with tinyglobby's (`dot: true`, case-sensitive, files only):
# `FNM_DOTMATCH` with its `.` entries dropped, each hit re-matched by a case-sensitive
# `File.fnmatch`, and a trailing `**` read at any depth, where Ruby reads one level. tinyglobby
# follows a symlinked directory that a `**` walks into and Ruby's glob does not, so such a glob is
# unreadable too.
class VitestLaneSelection
  CONFIG = /--config\s+(\S+)/
  INCLUDE_WORD = /\binclude\b/
  INCLUDE = /\binclude\s*:\s*\[([^\]]*)\]\s*[,}]/
  QUOTED_LIST = /\A\s*(?:(?:"[^"]*"|'[^']*')\s*(?:,\s*|\z))*\z/
  QUOTED = /"([^"]*)"|'([^']*)'/
  SEGMENT = %r{(?!\.\.?(?:/|\z))(?:\*\*(?=/|\z)|(?:[a-z0-9._-]|\*(?!\*))+)}
  GLOB = %r{\A#{SEGMENT}(?:/#{SEGMENT})*\z}
  TRAILING_GLOBSTAR = %r{(?:\A|/)\*\*\z}
  DOT_ENTRY = /\A\.\.?\z/

  attr_reader :unreadable, :files

  def initialize(package, command)
    @package = package
    globs = include_globs(File.read(File.join(package, command[CONFIG, 1].to_s)))
    @files = globs.flat_map { |glob| expand(glob) }.select { |path| File.file?(File.join(package, path)) }
  end

  private

  def include_globs(source)
    body = (source[INCLUDE, 1] if source.scan(INCLUDE_WORD).one?)
    return refuse("has an include array this test cannot read") unless body&.match?(QUOTED_LIST)
    globs = body.scan(QUOTED).map { |double, single| double || single }
    return refuse("has an include glob this test cannot read") unless globs.all?(GLOB)
    return refuse("walks a ** into a symlinked directory, which this test cannot read") if globs.any?(&method(:linked?))
    globs
  end

  def refuse(reason)
    @unreadable = reason
    []
  end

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
