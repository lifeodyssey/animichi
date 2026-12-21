/**
 * Explicit failures surfaced by the durable v2 ownership claim seam. A
 * conflict means another account already holds the guest resource; a storage
 * failure means the Durable Object did not acknowledge the write and the
 * caller must retry.
 */

export class V2ClaimConflictError extends Error {
  constructor(message = "This guest resource belongs to another account.") {
    super(message);
    this.name = "V2ClaimConflictError";
  }
}

export class V2ClaimStorageError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "V2ClaimStorageError";
    this.status = status;
  }
}
