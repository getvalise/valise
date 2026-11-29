import type { ConsoleActor } from "~/console/context.server";

/**
 * The waiting-question count beside Review in the Memories sections. The
 * nightly review that left those questions was retired on 2026-11-29, so its
 * leftover questions no longer claim the person's attention: no count is
 * drawn. Review still lists them until the old machinery is removed.
 * ADR-0012, amendment of 2026-11-29.
 */
export async function waitingQuestions(
  _store: Pick<ConsoleActor["store"], "review">,
): Promise<number | null> {
  return null;
}

/**
 * Open questions from unattended jobs, beside Tidy. Same rule: a failed read
 * draws no count.
 */
export async function openOwnerQuestions(
  store: Pick<ConsoleActor["store"], "tidy">,
): Promise<number | null> {
  try {
    return await store.tidy.openQuestions();
  } catch (error) {
    console.error("drift hygiene: open question count unavailable", error);
    return null;
  }
}
