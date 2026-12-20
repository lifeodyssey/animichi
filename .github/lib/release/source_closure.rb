# frozen_string_literal: true
require 'open3'
require 'json'
require 'psych'
require_relative 'selection'

# Compare every tracked infrastructure and migration byte with the accepted
# source commit, including the marker. A self-declared manifest cannot omit A.
module ReleaseSourceClosure
  ROOT_FILES = %w[package.json pnpm-lock.yaml pnpm-workspace.yaml .pulumi.version].freeze
  SEALED_CONTRACT = 'migrator/bundle/contract.json'
  SEALED_MIGRATIONS = 'migrator/bundle/migrations'
  SCHEMA_LAYOUTS = [
    { contract: 'packages/db-schema/src/contract.json', migrations: 'packages/db-schema/migrations' }.freeze,
    { contract: 'packages/pi-session-neon/src/contract.json', migrations: 'packages/pi-session-neon/migrations' }.freeze,
  ].freeze
  module_function

  def git(*arguments)
    output, status = Open3.capture2('git', *arguments, binmode: true)
    raise ArgumentError, 'source closure cannot be read' unless status.success?
    output
  end

  def validate(sha, root)
    layout = schema_layout(sha)
    paths = git('ls-tree', '-rz', '--name-only', sha, '--', 'infra', layout[:contract], layout[:migrations], *ROOT_FILES, *patched_dependencies(sha)).split("\0")
    ReleaseSelection.require_value(!paths.empty?, 'source closure is empty')
    ReleaseSelection.require_value((patched_dependencies(sha) - paths).empty?, 'selected dependency patch is not tracked')
    ReleaseSelection.require_value(paths.include?(layout[:contract]), 'selected source has no database contract')
    paths.each { |path| validate_file(sha, root, path, layout) }
    validate_directory(root, paths, layout[:migrations])
    true
  end

  def schema_layout(sha)
    contracts = git('ls-tree', '-rz', '--name-only', sha, '--', *SCHEMA_LAYOUTS.map { |layout| layout[:contract] }).split("\0")
    layouts = SCHEMA_LAYOUTS.select { |layout| contracts.include?(layout[:contract]) }
    return layouts.first if layouts.one?

    message = layouts.empty? ? 'selected source has no database schema layout' : 'selected source has ambiguous database schema layout'
    ReleaseSelection.require_value(false, message)
  end

  # pnpm 11 removed the `pnpm` field from package.json; the patch map lives in
  # the workspace manifest, which is also a source-closure file.
  def patched_dependencies(sha)
    manifest = Psych.safe_load(git('show', "#{sha}:pnpm-workspace.yaml")) || {}
    manifest.fetch('patchedDependencies', {}).to_h.values
  end

  def validate_directory(root, paths, source)
    selected = paths.select { |path| path.start_with?("#{source}/") }.map { |path| path.delete_prefix("#{source}/") }.sort
    directory = File.join(root, SEALED_MIGRATIONS)
    actual = Dir.glob('**/*', File::FNM_DOTMATCH, base: directory).select { |path| File.file?(File.join(directory, path)) }.sort
    ReleaseSelection.require_value(selected == actual, 'selected migration chain is not the complete source chain')
  end

  def sealed_path(path, layout)
    return SEALED_CONTRACT if path == layout[:contract]
    return path.sub("#{layout[:migrations]}/", "#{SEALED_MIGRATIONS}/") if path.start_with?("#{layout[:migrations]}/")
    "foundation/#{path}"
  end

  def validate_file(sha, root, path, layout)
    target = File.join(root, sealed_path(path, layout))
    ReleaseSelection.require_value(File.file?(target) && !File.symlink?(target), "missing source closure file: #{path}")
    ReleaseSelection.require_value(File.binread(target) == git('show', "#{sha}:#{path}"), "source closure mismatch: #{path}")
  end
end
