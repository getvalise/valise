import type { ComponentProps } from "react";
import { Combobox } from "~/components/combobox";
import { Editable } from "~/components/editable";
import { offer } from "~/components/list-filters";
import { ProjectChip } from "~/components/ui";

type Routing = Pick<
  ComponentProps<typeof Editable>,
  "action" | "cancelHref" | "editHref" | "editing" | "hidden" | "save"
>;

/**
 * A record's project, the same field on every page that has one: the chip
 * when set, "Add a project" when not (P8), and an editable combobox over the
 * owner's projects with create-on-miss (P9). The list stays closed when the
 * editor opens, so it does not cover Save; Down or typing opens it.
 */
export function ProjectField({
  project,
  projects,
  href,
  preventScrollReset,
  ...routing
}: Routing & {
  project: string | null;
  /** The owner's projects, most used first: `readVocabulary`. */
  projects: readonly string[];
  /** Where the chip leads: the list filtered to this project. */
  href?: string;
  preventScrollReset?: boolean;
}) {
  return (
    <Editable
      {...routing}
      defaultValue={project ?? ""}
      editor={
        <Combobox
          autoFocus
          creatable
          defaultValue={project ?? ""}
          label="Project"
          name="value"
          openOnFocus={false}
          options={offer(projects)}
        />
      }
      empty={project ? undefined : "Add a project"}
      label="Project"
    >
      {/* A span, as the held copy under the editor is: the chip then sits
          on the same line box open or closed (P6). */}
      {project ? (
        <span>
          <ProjectChip
            href={href}
            preventScrollReset={preventScrollReset}
            project={project}
          />
        </span>
      ) : null}
    </Editable>
  );
}
