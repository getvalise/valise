import { SubNav } from "~/components/ui";

/**
 * The Memories sections, shared by every page under /memories. Review carries
 * the number of questions nightly upkeep left for the person, so they learn
 * something waits without opening Review (J-0); none waiting draws nothing.
 */
export function MemorySections({
  current,
  waiting,
  questions,
}: {
  current: "all" | "subjects" | "review" | "tidy";
  /** Waiting questions; null when the count could not be read. */
  waiting: number | null;
  /** Open drift-hygiene questions, where the page read them. */
  questions?: number | null;
}) {
  return (
    <SubNav
      label="Memories sections"
      items={[
        {
          href: "/memories",
          label: "All memories",
          current: current === "all",
        },
        {
          href: "/memories/subjects",
          label: "Subjects",
          current: current === "subjects",
        },
        {
          href: "/memories?tab=review",
          label: "Review",
          current: current === "review",
          count: waiting ?? undefined,
          countLabel:
            waiting === 1
              ? "1 question waiting"
              : `${waiting} questions waiting`,
        },
        {
          href: "/memories/tidy",
          label: "Tidy",
          current: current === "tidy",
          count: questions || undefined,
          countLabel:
            questions === 1
              ? "1 question waiting"
              : `${questions} questions waiting`,
        },
      ]}
    />
  );
}
