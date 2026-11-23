export class SnapshotImmutabilityError extends Error {
  constructor(sourceId: string) {
    super(
      `Source snapshots are immutable once recorded. Attempted modification of snapshot for source ${sourceId} is rejected.`,
    );
    this.name = 'SnapshotImmutabilityError';
  }
}

export class RecordCollisionError extends Error {
  constructor(entity: string, id: string, reason: string) {
    super(`Cannot overwrite existing ${entity} record with id ${id}: ${reason}`);
    this.name = 'RecordCollisionError';
  }
}

export class CitationVerificationMismatchError extends Error {
  constructor(citationId: string, reason: string) {
    super(`Citation ${citationId} failed verification binding check: ${reason}`);
    this.name = 'CitationVerificationMismatchError';
  }
}

export class InvalidVerifiedGapError extends Error {
  constructor(gapId: string, reason: string) {
    super(`Missing-context gap ${gapId} cannot be published as verified: ${reason}`);
    this.name = 'InvalidVerifiedGapError';
  }
}
