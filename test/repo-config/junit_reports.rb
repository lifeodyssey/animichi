# Reads the test script graph in workspace manifests. Each script starts in its
# own package, and each filtered exec starts in the selected package.
require "json"
require "psych"
require "shellwords"

class JunitRun
  attr_reader :package, :label

  def initialize(package, script, words, cwd)
    @package, @words, @cwd = package, words, cwd
    @label = "#{package}:#{script}"
  end

  private

  def values(name)
    prefix = "--#{name}="
    @words.grep(/\A#{Regexp.escape(prefix)}/).map { |word| word.delete_prefix(prefix) }
  end

  def resolve(path)
    File.expand_path(path, @cwd) unless path.nil? || path.empty?
  end
end

class NodeJunitRun < JunitRun
  attr_reader :created_directories

  def initialize(package, script, words, cwd, created_directories)
    super(package, script, words, cwd)
    @created_directories = created_directories.dup
  end

  def reporters = values("test-reporter")
  def destinations = values("test-reporter-destination")

  def destination_for(reporter)
    index = reporters.index(reporter)
    destinations[index] if index
  end

  def destination = resolve(destination_for("junit"))
end

class VitestJunitRun < JunitRun
  def reporters = values("reporter")
  def destination = resolve(values("outputFile.junit").first)
end

class JunitWorkspace
  attr_reader :directories

  def initialize(root)
    @root = root
    @manifests = read_manifests
    @directories = @manifests.keys
    @packages = @manifests.to_h { |dir, manifest| [manifest.fetch("name"), dir] }
  end

  def runs
    directories.flat_map { |package| entry_points(package).flat_map { |script| walk(package, script, []) } }
  end

  private

  def read_manifests
    patterns = Psych.safe_load_file(File.join(@root, "pnpm-workspace.yaml")).fetch("packages")
    paths = patterns.flat_map { |glob| Dir.glob(File.join(@root, glob, "package.json")) }.uniq.sort
    paths.to_h { |path| [File.dirname(path).delete_prefix("#{@root}/"), JSON.parse(File.read(path))] }
  end

  def scripts(package)
    @manifests.fetch(package).fetch("scripts", {})
  end

  def entry_points(package)
    %w[test test:integration] & scripts(package).keys
  end

  # The manifests chain simple commands with &&. Shellwords preserves quoted
  # globs and flag values and never evaluates the package script.
  def walk(package, script, ancestry)
    entry = [package, script]
    raise "recursive test script: #{entry.join(':')}" if ancestry.include?(entry)
    segments = scripts(package).fetch(script).split(/\s+&&\s+/).map { |segment| Shellwords.split(segment) }
    walk_segments(package, script, segments, ancestry + [entry])
  end

  def walk_segments(package, script, segments, ancestry)
    cwd = File.join(@root, package)
    created = []
    segments.flat_map do |words|
      case words
      in ["cd", directory]
        cwd = File.expand_path(directory, cwd)
        []
      in ["mkdir", "-p", *directories]
        created.concat(directories.map { |directory| File.expand_path(directory, cwd) })
        []
      in ["pnpm" | "npm", "run", delegated, *]
        walk(package, delegated, ancestry)
      in ["pnpm", "--filter", name, "run", delegated, *]
        walk(@packages.fetch(name), delegated, ancestry)
      else
        runner(package, script, words, cwd, created)
      end
    end
  end

  def runner(package, script, words, cwd, created)
    case words
    in ["node", *args] if args.include?("--test")
      [NodeJunitRun.new(package, script, args, cwd, created)]
    in ["vitest", "run", *args]
      [VitestJunitRun.new(package, script, args, cwd)]
    in ["pnpm", "--filter", name, "exec", "vitest", "run", *args]
      [VitestJunitRun.new(package, script, args, File.join(@root, @packages.fetch(name)))]
    else
      []
    end
  end
end
