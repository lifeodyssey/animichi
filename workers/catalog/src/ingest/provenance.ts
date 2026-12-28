/**
 * Thin re-export of the provenance write owned by `src/enrich/provenance.ts`
 * for callers in the ingest layer; enrich imports its own module directly, so
 * `ingest/` and `enrich/` no longer depend on each other cyclically.
 */
export {
  assertProvenanceOwnership,
  captureProvenance,
  OwnershipConflictError,
  pointFieldMap,
  ROWS_PER_STATEMENT,
  type FieldSourceMap,
  type ProvenanceOwnerRow,
  type ProvenanceRecord,
  type ProvenanceScope,
} from "../enrich/provenance";
