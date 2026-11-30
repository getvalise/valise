import type { ConsoleActor } from "~/console/context.server";

/**
 * Open questions from unattended jobs, beside Tidy. A failed read draws no
 * count.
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
