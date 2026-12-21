/**
 * Typed refusal raised when the catalog reports that none of the requested
 * Point ids are known. The v2 HTTP and stream boundaries map it to the
 * non-retryable `invalid_input` outcome instead of a retryable 500/502.
 */
export class InvalidInputError extends Error {
  readonly missingPointIds: readonly string[];

  constructor(missingPointIds: readonly string[]) {
    super("No known Points matched the request.");
    this.name = "InvalidInputError";
    this.missingPointIds = missingPointIds;
  }
}
