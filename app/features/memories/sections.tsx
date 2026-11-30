import { SubNav } from "~/components/ui";

/**
 * The Memories sections, shared by every page under /memories. Tidy carries
 * the number of questions drift hygiene left for the person, so they learn
 * something waits without opening it; none waiting draws nothing. The
 * nightly review's Review section was removed with it (ADR-0025).
 */
export function MemorySections({
  current,
  questions,
}: {
  current: "all" | "subjects" | "tidy";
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
