import { SubNav } from "~/components/ui";

/** The Library's sections, shared by the list, the archive and authors. */
export function LibraryNav({
  current,
  view = "bookmarks",
}: {
  current: "library" | "archived" | "authors";
  /** The tab in force; Library and Archived keep it. */
  view?: "bookmarks" | "documents" | "pages";
}) {
  const tab = view === "bookmarks" ? "" : `view=${view}`;
  return (
    <SubNav
      items={[
        {
          href: tab ? `/library?${tab}` : "/library",
          label: "Library",
          current: current === "library",
        },
        {
          href: tab ? `/library?archived=1&${tab}` : "/library?archived=1",
          label: "Archived",
          current: current === "archived",
        },
        {
          href: "/library/authors",
          label: "Authors",
          current: current === "authors",
        },
      ]}
      label="Library"
    />
  );
}
