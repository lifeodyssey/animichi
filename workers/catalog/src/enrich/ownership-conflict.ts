/** A conflict when a write would change a row's owning work or leave ownership ambiguous. */
export class OwnershipConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnershipConflictError";
  }
}
