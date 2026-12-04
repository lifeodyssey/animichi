# frozen_string_literal: true
# The pin the hold-back register's mutation probes hold, in a throwaway copy of the register's tree.
# `probe-pin` is declared at 3.0.0 wherever a probe puts it and held below 99.0.0, a release no
# range admits. Each place it is held gets a snapshot entry and a register line of its own, and the
# line names the manifest when the place is a manifest, so a probe can hold one package at one
# range in two places and see each pin answered by its own line.
require "json"
require_relative "dependency_hold_backs"

module ProbePin
  PACKAGE = "probe-pin"
  DECLARED = "3.0.0"

  # The register line for the pin declared in `declared_in`, citing `issue`.
  def self.line(declared_in, issue)
    place = declared_in == HoldBacks::WORKSPACE_MANIFEST ? "" : " (#{declared_in})"
    "# hold-back: #{PACKAGE}@#{DECLARED}#{place} -> 99.0.0 fails nothing at all — ##{issue}, expires 2099-12-31"
  end

  # The snapshot entry for the pin declared in `declared_in`, citing `issue`.
  def self.enter(root, declared_in, issue)
    path = File.join(root, HoldBacks::FIXTURE)
    fixture = JSON.parse(File.read(path))
    fixture["holdbacks"].push("package" => PACKAGE, "declared" => DECLARED, "latest" => "99.0.0",
                              "declaredIn" => declared_in, "issue" => issue)
    File.write(path, "#{JSON.pretty_generate(fixture)}\n")
  end

  # Declared in a manifest's dependencies and held there, its line closing the `# Manifest pins:`
  # block that ends the workspace manifest.
  def self.hold_in_manifest(root, manifest, issue)
    path = File.join(root, manifest)
    File.write(path, JSON.generate(JSON.parse(File.read(path)).tap { |parsed| parsed.fetch("dependencies")[PACKAGE] = DECLARED }))
    enter(root, manifest, issue)
    File.write(File.join(root, HoldBacks::WORKSPACE_MANIFEST), "#{line(manifest, issue)}\n", mode: "a")
  end

  # Declared in the root catalog and held there, its line immediately above its catalog entry.
  def self.hold_in_catalog(root, issue)
    path = File.join(root, HoldBacks::WORKSPACE_MANIFEST)
    source = File.read(path)
    raise "#{path} has no catalog to hold #{PACKAGE} in" unless source.match?(/^catalog:\n/)

    File.write(path, source.sub(/^catalog:\n/, "catalog:\n  #{line(HoldBacks::WORKSPACE_MANIFEST, issue)}\n  \"#{PACKAGE}\": \"#{DECLARED}\"\n"))
    enter(root, HoldBacks::WORKSPACE_MANIFEST, issue)
  end
end
