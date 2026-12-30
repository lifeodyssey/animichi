---
root: false
targets:
  - "*"
globs:
  - "**/*"
antigravity:
  trigger: "glob"
  globs:
    - "**/*"
---
# Naming and ownership: `helper` / `util` / `manager` are design smells

- **Never use `helper`, `util(s)`, `manager`, `common`, or `misc` as a file or function name**, nor
  generic names such as `handler`, `_do_*`, or `process_*`. Those names admit "I do not know who owns
  this logic" and indicate unfinished OOP/SOLID modeling.
- **Name by ownership**: logic belonging to an existing type becomes a method on that type or a
  module-private function beside it; logic belonging to an unnamed concept **names that concept**
  (value object, strategy, specification), with file name = concept name. Name test builders after
  **what they construct** (`make_selected_route_result`, `makeChatShellProps`), never `_helper` or
  `_setup`.
- **When 1-10-50 conflicts with SOLID, SOLID wins.** Carving out an unowned fragment just to fit ≤10
  lines is line-count slicing rather than cohesion; inspect whether the original function holds
  multiple responsibilities and **split by responsibility, never by line count**.
- Exceptions (not smells): framework-conventional locations — fixtures in `conftest.py` and Vitest
  `setup` files.
- **Never prefix file names with an underscore** (owner, 2026-08-03: leading underscores are hard to
  read and strongly disliked). TanStack Router's `__root.tsx` is a framework convention covered by
  the exception above; the 9 underscore-prefixed test support files under `apps/web/tests/unit/`
  predate this rule and belong to a separate rename card; the 3 archived files under `docs/archive/`
  are read-only history and stay untouched.

## Test construction: prefer fixtures first, builders second

- **Zero-argument canonical instances** -> `@pytest.fixture` (TypeScript: `test.extend`). Fixtures
  provide scoped caching and cross-file reuse while naturally naming **what they supply**. When a
  resource needs teardown, use the **`yield` form** (generator fixture) rather than scattered manual
  cleanup.
- **Parameterized variants** -> Builder / Object Mother named after the constructed concept; do not
  force parameters through a `request.param` indirection layer inside a fixture.
- **Multiple variants along one dimension** -> `@pytest.mark.parametrize` / `fixture(params=...)`; do
  not copy-paste test bodies.

## Meet line limits by design, never by trimming (owner, 2026-09-17)

"The 200-line file limit is met through clean-code refactoring, SOLID, and design patterns — not by
mechanically adding files just to stay under 200 lines." Line limits are design-smell detectors, not
targets. Exceeding a limit signals that a file or function carries multiple responsibilities; the
right response is to abstract by responsibility (value object, strategy, builder, fixture) so every
piece of code has an explicit owner.

- **Never** meet a line limit by deleting comments, inlining single-use local variables, or
  mechanically moving a slice into a new file — that only silences the detector while leaving the
  smell intact.
- Reviewers must return `CHANGES REQUIRED` on line-trimming workarounds and point to the real
  responsibility boundary.
- Two counterexamples (2026-09-17): a test file compressed comments to drop from 202 lines to 199; a
  source file inlined three single-use `const db` bindings to stay under 300 lines. Positive
  example: filtering a predicate once — deduplication is simplification, not line-trimming.
