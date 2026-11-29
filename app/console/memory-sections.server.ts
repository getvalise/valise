import type { ConsoleActor } from "~/console/context.server";

/**
 * The waiting-question count beside Review in the Memories sections. A
 * failed read draws no count rather than failing the page it decorates.
 */
export async function waitingQuestions(
  store: Pick<ConsoleActor["store"], "review">,
): Promise<number | null> {
  try {
    return await store.review.waiting();
  } catch (error) {
    console.error("memory review: waiting count unavailable", error);
    return null;
  }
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
