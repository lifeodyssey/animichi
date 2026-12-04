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

  # The register line for the pin the root catalog declares, citing `issue`.
  def self.catalog_line(issue)
    "# hold-back: #{PACKAGE}@#{DECLARED} #{held_below(issue)}"
  end

  # The register line for the pin `manifest` declares, naming that manifest, citing `issue`.
  def self.manifest_line(manifest, issue)
    "# hold-back: #{PACKAGE}@#{DECLARED} (#{manifest}) #{held_below(issue)}"
  end

  # What follows the pin's place on its line: held below 99.0.0, citing `issue`, lapsing long after any run.
  def self.held_below(issue)
    "-> 99.0.0 fails nothing at all — ##{issue}, expires 2099-12-31"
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
    File.write(File.join(root, HoldBacks::WORKSPACE_MANIFEST), "#{manifest_line(manifest, issue)}\n", mode: "a")
  end

  # Declared in the root catalog and held there, its line immediately above its catalog entry.
  # `String#[]=` raises when the workspace manifest has no catalog, so a missing one is loud.
  def self.hold_in_catalog(root, issue)
    path = File.join(root, HoldBacks::WORKSPACE_MANIFEST)
    source = File.read(path)
    source[/^catalog:\n/] = "catalog:\n  #{catalog_line(issue)}\n  \"#{PACKAGE}\": \"#{DECLARED}\"\n"
    File.write(path, source)
    enter(root, HoldBacks::WORKSPACE_MANIFEST, issue)
  end
end
