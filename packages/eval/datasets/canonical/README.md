# Canonical eval datasets (frozen)

Byte-for-byte copies of the canonical sets that used to live in the retired Python agent's
`animichi/tests/eval/datasets/` (#1603). `@animichi/eval` reads them here:

- `packages/eval/src/gate/case-strata.ts` resolves this directory for a set's case strata.
- `packages/eval/test/gate-case-strata.test.ts` loads `agent_eval_v3`'s strata, proves every case
  and stratum count declared in `packages/eval/src/dataset-sets.ts` against the copy it names, and
  loads the pooled sets (`injection_g1_v1`, `input_guard_v1`, `phase1c_selection_v1`,
  `runtime_journey_v1`, `translation_v1`) for their one-stratum warning.
- `packages/eval/scripts/generate-agent-eval-v3-source.ts` re-derives
  `../source/agent_eval_v3.json` and its task-gap sidecar from `agent_eval_v3.json`.
- `packages/eval/src/dataset-export.ts` re-derives `../../fixtures/<set>.json` for the six exported
  sets, from the canonical copy here plus `EVALUATOR_NAMES` (#1746). `eval:regenerate-fixtures`
  runs it (`--write` re-emits) and `packages/eval/test/dataset-export.test.ts` holds the committed
  exports to it.
- `packages/eval/test/native-source-agent-eval-v3.test.ts` compares the two, and reads
  `agent_eval_v3.json` as the original corpus plus all seven siblings — `runtime_journey_v1.json`
  and `translation_v1.json` included — so the whole corpus still counts and no sibling case has
  leaked into `agent_eval_v3`.

These files are committed inputs, not generated output, and nothing in this package regenerates
them — everything here regenerates *from* them. `runtime_journey_v1.json` and
`translation_v1.json` have exactly two readers, both named above: the pooled-strata test and the
source-migration test. Changing a canonical set is an Eval Story (#1557–#1560) decision, not a
routine edit: it requires updating the copy here and whatever consumes it in the same change —
which for the six exported sets includes the fixture, re-emitted with `eval:regenerate-fixtures`.
