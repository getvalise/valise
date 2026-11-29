/**
 * Daily reconciliation of a delivered vector asks Vectorize what it holds
 * instead of embedding the passage again. A vector id is the SHA-256 stamp
 * of its model, partition and text, so an id that is present in the expected
 * partition with the expected metadata is the vector delivery would write.
 * Only a missing, misplaced or stale one goes back to delivery, and only
 * delivery calls bge-m3.
 */

/** Ids per `getByIds` call; the drains verify at most this many a minute. */
export const VECTOR_VERIFY_LIMIT = 20;

export type VectorPresenceIndex = Pick<Vectorize, "getByIds">;

/** What one ledger row should look like in Vectorize; null means absent. */
export type ExpectedVector = {
  id: string;
  namespace: string;
  metadata: Record<string, string | number>;
} | null;

/** The stored vectors among `ids`, keyed by id. Throws if Vectorize does. */
export async function storedVectors(
  index: VectorPresenceIndex,
  ids: string[],
  timeoutMs: number,
): Promise<Map<string, VectorizeVector>> {
  const stored = new Map<string, VectorizeVector>();
  for (let start = 0; start < ids.length; start += VECTOR_VERIFY_LIMIT) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const page = await Promise.race([
        index.getByIds(ids.slice(start, start + VECTOR_VERIFY_LIMIT)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("vector presence timeout")),
            timeoutMs,
          );
        }),
      ]);
      for (const vector of page) stored.set(vector.id, vector);
    } finally {
      clearTimeout(timer);
    }
  }
  return stored;
}

/**
 * True when Vectorize holds what the ledger says it should: the expected
 * partition and exactly the expected metadata, or nothing for a row whose
 * vector should be gone.
 */
export function vectorInPlace(
  stored: Map<string, VectorizeVector>,
  id: string,
  expected: ExpectedVector,
): boolean {
  const vector = stored.get(id);
  if (!expected) return !vector;
  if (!vector || vector.namespace !== expected.namespace) return false;
  const metadata = vector.metadata ?? {};
  const keys = Object.keys(expected.metadata);
  return (
    Object.keys(metadata).length === keys.length &&
    keys.every((key) => metadata[key] === expected.metadata[key])
  );
}
