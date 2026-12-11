# SUT: test/repo-config/vitest_lane_selection.rb — how the guard reads a vitest lane config.
#
# Three keys change which tests a lane runs while looking like ordinary entries in the one shape
# the guard reads, so each is refused rather than read literally: `root` and `dir` move the root
# the include globs resolve against, and `testNamePattern` sifts tests by their runtime
# `describe`/`it` names — a filter no static read of file paths can evaluate, so the sealed suite
# may be sifted out while every lane stays green. The refusal names the key it found and still
# reads as `cannot read`, like every other form this guard fails closed on. Words inside strings
# and longer key names these keys are a substring of must not trip it.
require "minitest/autorun"
require "tmpdir"
require "fileutils"
require_relative "vitest_lane_selection"

class VitestLaneSelectionTest < Minitest::Test
  SEALED_SUITE = "test/sealed-bundle.node.test.ts"

  # A selection-changing key as an unquoted `test:` block key with a legal string value: the
  # shape the guard otherwise reads, so without the refusal each would select the sealed suite.
  REFUSED_KEYS = {
    "root" => "sub",
    "dir" => "sub",
    "testNamePattern" => "only-other"
  }.freeze

  # Strings holding one of the refused words, and key names one of them is a prefix or suffix of:
  # the refusal reads unquoted keys on the skeleton whose strings are blanked, so none of these
  # may be refused. `rootDir` is a real vitest option; the other long keys stand in for any
  # identifier the shape does not know.
  READABLE_BODIES = {
    "include_path_holding_root" => %(include: ["test/root-cause/**/*.node.test.ts", "test/**/*.node.test.ts"]),
    "setup_files_holding_dir" => %(setupFiles: ["./test/dir/setup.ts"], include: ["test/**/*.node.test.ts"]),
    "setup_files_holding_exclude" => %(setupFiles: ["./test/exclude/setup.ts"], include: ["test/**/*.node.test.ts"]),
    "name_holding_testNamePattern" => %(name: "the testNamePattern lane", include: ["test/**/*.node.test.ts"]),
    "key_starting_with_root" => %(rootDir: "x", include: ["test/**/*.node.test.ts"]),
    "key_ending_with_dir" => %(workdir: "x", include: ["test/**/*.node.test.ts"]),
    "key_starting_with_exclude" => %(excludes: "x", include: ["test/**/*.node.test.ts"]),
    "key_starting_with_testNamePattern" => %(testNamePatternExtra: "x", include: ["test/**/*.node.test.ts"])
  }.freeze

  # Forms already outside SHAPE/VALUE: top-level `root` and a regexp `testNamePattern` must stay
  # refused by SHAPE rather than reaching key inspection.
  SHAPE_REFUSED_CONFIGS = {
    "top_level_root" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ root: "sub", test: { include: ["test/**/*.node.test.ts"] } });\n),
    "regexp_testNamePattern" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { testNamePattern: /only-other/, include: ["test/**/*.node.test.ts"] } });\n)
  }.freeze

  # Config forms VitestLaneSelection must refuse rather than read: a read would keep the sealed suite
  # selected (or silently drop it) while the lane stays green. The guard reads the include only from a
  # config in the one shape it recognizes — an optional `import { defineConfig } from "vitest/config"`
  # then `export default defineConfig({ test: { <identifier>: <literal>, ... } })`, no `exclude`,
  # `root`, `dir` or `testNamePattern` key, and one literal include of quoted globs — and refuses
  # every shape below, which this test holds red.
  UNREADABLE_NODE_CONFIGS = {
    "an exclude array" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], exclude: ["test/sealed-bundle.node.test.ts"] } });\n),
    "a quoted exclude key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], "exclude": ["test/sealed-bundle.node.test.ts"] } });\n),
    "a configDefaults.exclude reference" => %(import { defineConfig, configDefaults } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], exclude: configDefaults.exclude } });\n),
    "a computed exclude key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], ["ex" + "clude"]: ["test/sealed-bundle.node.test.ts"] } });\n),
    "an escaped exclude key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], \\u0065xclude: ["test/sealed-bundle.node.test.ts"] } });\n),
    "a spread beside the include" => %(import { defineConfig } from "vitest/config";\nconst base = { environment: "node" };\nexport default defineConfig({ test: { ...base, include: ["test/**/*.node.test.ts"] } });\n),
    "a spread inside the include" => %(import { defineConfig } from "vitest/config";\nconst shared = ["test/**/*.node.test.ts"];\nexport default defineConfig({ test: { include: [...shared] } });\n),
    "a computed include key overriding the literal" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], ["inc" + "lude"]: ["test/other.node.test.ts"] } });\n),
    "a mergeConfig wrapper" => %(import { defineConfig, mergeConfig } from "vitest/config";\nconst base = defineConfig({ test: {} });\nexport default mergeConfig(base, defineConfig({ test: { include: ["test/**/*.node.test.ts"] } }));\n),
    "an import of another module (no semicolons)" => %(import { shared } from "./shared"\nimport { defineConfig } from "vitest/config"\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"] } });\n),
    "a bang exclusion glob" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["!test/sealed-bundle.node.test.ts"] } });\n),
    "an include only in a line comment" => %(import { defineConfig } from "vitest/config";\n// include: ["test/**/*.node.test.ts"],\nexport default defineConfig({ test: { environment: "node" } });\n),
    "an include only in a block comment" => %(import { defineConfig } from "vitest/config";\n/* leftover config:\n   include: ["test/sealed-bundle.node.test.ts"], */\nexport default defineConfig({ test: { environment: "node" } });\n),
    "an exclude after a CR-terminated line comment" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], // note\rexclude: ["test/sealed-bundle.node.test.ts"],\n} });\n),
    "an exclude after a U+2028-terminated line comment" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], // note\u2028exclude: ["test/sealed-bundle.node.test.ts"],\n} });\n),
    "an exclude after a U+2029-terminated line comment" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], // note\u2029exclude: ["test/sealed-bundle.node.test.ts"],\n} });\n),
    "a template literal hiding an exclude" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { name: `a//b`, exclude: ["x"],\n  include: ["test/**/*.node.test.ts"] } });\n),
    "a regexp option hiding an exclude" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { testNamePattern: /\\//, exclude: ["x"],\n  include: ["test/**/*.node.test.ts"] } });\n),
    "a getter computed key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], get ["ex" + "clude"]() { return ["test/sealed-bundle.node.test.ts"]; } } });\n),
    "a statement before the default export" => %(import { defineConfig } from "vitest/config";\nconst config = defineConfig({ test: { include: ["test/**/*.node.test.ts"] } });\nconfig.test["ex" + "clude"] = ["test/sealed-bundle.node.test.ts"];\nexport default config;\n),
    "a statement after the default export" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"] } });\nexport const unused = 1;\n),
    "an import of defineConfig from another module" => %(import { defineConfig } from "./define";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"] } });\n),
    "a quoted escaped exclude key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], "\\u0065xclude": ["test/sealed-bundle.node.test.ts"] } });\n),
    "a second include key overriding the first" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { include: ["test/**/*.node.test.ts"], include: ["test/other.node.test.ts"] } });\n),
    "a string holding an include before the key" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { name: 'include: ["test/**/*.node.test.ts"],', include: ["test/other.node.test.ts"] } });\n),
    "an include only inside a string value" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { name: 'include: ["test/**/*.node.test.ts"],' } });\n),
    "an include only inside a nested object" => %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { typecheck: { include: ["test/**/*.node.test.ts"] } } });\n),
    "an imported test block beside a stale comment" => %(import { defineConfig } from "vitest/config";\nimport { nodeTestOptions } from "./options";\n// include: ["test/**/*.node.test.ts"],\nexport default defineConfig({ test: nodeTestOptions });\n)
  }.freeze

  def lane_config(body)
    %(import { defineConfig } from "vitest/config";\nexport default defineConfig({ test: { #{body} } });\n)
  end

  def selection_for(source)
    Dir.mktmpdir do |package|
      FileUtils.mkdir_p(File.join(package, "test"))
      File.write(File.join(package, SEALED_SUITE), "")
      File.write(File.join(package, "vitest.node.config.ts"), source)
      yield VitestLaneSelection.new(package, "vitest run --config vitest.node.config.ts")
    end
  end

  REFUSED_KEYS.each do |key, value|
    define_method("test_refuses_#{key}_key_and_names_it") do
      body = %(#{key}: #{value.inspect}, include: ["test/**/*.node.test.ts"])
      selection_for(lane_config(body)) do |selection|
        assert_match(/cannot read/, selection.unreadable.to_s, "#{key}: must refuse as cannot read, not read the include")
        assert_includes selection.unreadable.to_s, key, "#{key}: the refusal must name the key"
        refute_includes selection.files, SEALED_SUITE, "#{key}: a refused config selects nothing"
      end
    end
  end

  READABLE_BODIES.each do |name, body|
    define_method("test_reads_#{name}") do
      selection_for(lane_config(body)) do |selection|
        assert_nil selection.unreadable, "#{name}: must read, got #{selection.unreadable}"
        assert_includes selection.files, SEALED_SUITE, "#{name}: must still select the sealed suite"
      end
    end
  end

  SHAPE_REFUSED_CONFIGS.each do |name, source|
    define_method("test_shape_refuses_#{name}") do
      selection_for(source) do |selection|
        assert_equal "has a shape this test cannot read", selection.unreadable, "#{name}: must stay refused by SHAPE"
        refute_includes selection.files, SEALED_SUITE, "#{name}: a refused config selects nothing"
      end
    end
  end

  def test_unreadable_configs_refuse_rather_than_guess
    UNREADABLE_NODE_CONFIGS.each do |form, source|
      selection_for(source) do |selection|
        assert_match(/cannot read/, selection.unreadable.to_s, "#{form}: must refuse as cannot read, not guess or raise another error")
        refute_includes selection.files, SEALED_SUITE, "#{form}: a refused config selects nothing"
      end
    end
  end
end
