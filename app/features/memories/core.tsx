import { Form, Link, useActionData, useNavigation } from "react-router";
import { Markdown } from "~/components/markdown";
import { Card } from "~/components/ui";
import { Button } from "~/components/ui/button";
import { type CoreMemory, coreCap } from "~/concepts/core-memory";
import { type ListFilters, listHref } from "~/concepts/list-filters";

/**
 * The core memory above a project's list, or the global one above the
 * unfiltered list: what every agent session there is told before it starts.
 * Read in place, edited in one field, created from the same editor when
 * there is none (ADR-0025, console contract; P2, P3, P6, P11).
 */
export function CoreMemoryBlock({
  project,
  memory,
  editing,
  filters,
}: {
  project: string | null;
  memory: CoreMemory | null;
  editing: boolean;
  filters: ListFilters;
}) {
  const returned = useActionData<{ coreError?: string; coreDraft?: string }>();
  const navigation = useNavigation();
  const saving = navigation.formData?.get("intent") === "core-save";
  const failed = returned?.coreError !== undefined;
  const cap = memory?.cap ?? coreCap(project);
  const closed = listHref("/memories", filters);
  const editHref = listHref("/memories", filters, { core: "edit" });
  const title = project === null ? "Global core memory" : "Core memory";

  // With nothing to read, one line: finding a memory is this page's job, so
  // the list is not pushed down by a card about an absent one. What a core
  // is for and its cap are in the editor Create opens (P8).
  if (!memory && !editing && !failed)
    return (
      <Card className="core-memory core-memory-empty">
        <h2>{title}</h2>
        <span className="core-memory-meta">None yet</span>
        <Link
          aria-label={`Create ${title.toLowerCase()}`}
          preventScrollReset
          to={editHref}
        >
          Create
        </Link>
      </Card>
    );

  return (
    <Card className="core-memory">
      <header className="core-memory-head">
        <h2>{title}</h2>
        <p className="core-memory-meta">
          {memory ? (
            <>
              {memory.chars.toLocaleString("en-US")} of{" "}
              {cap.toLocaleString("en-US")} characters · saved by{" "}
              {memory.saved_by},{" "}
              <time dateTime={new Date(memory.updated_at * 1000).toISOString()}>
                {new Date(memory.updated_at * 1000).toLocaleDateString(
                  "en-GB",
                  { day: "numeric", month: "short", year: "numeric" },
                )}
              </time>
            </>
          ) : (
            `Up to ${cap.toLocaleString("en-US")} characters`
          )}
        </p>
      </header>
      {editing || failed ? (
        <Form method="post" preventScrollReset>
          <input name="intent" type="hidden" value="core-save" />
          <input name="project" type="hidden" value={project ?? ""} />
          <input name="id" type="hidden" value={memory?.id ?? ""} />
          <input name="expected" type="hidden" value={memory?.text ?? ""} />
          {memory ? null : (
            <p>
              What every agent session{" "}
              {project === null ? "" : `in ${project} `}reads before it starts.
            </p>
          )}
          <label className="core-memory-field">
            <span className="sr-only">
              {project === null
                ? "Global core memory"
                : `Core memory for ${project}`}
            </span>
            <textarea
              defaultValue={returned?.coreDraft ?? memory?.text ?? ""}
              name="body"
              required
              rows={12}
            />
          </label>
          {failed ? <p role="alert">{returned.coreError}</p> : null}
          <div className="core-memory-actions">
            <Button disabled={saving} size="sm" type="submit">
              {saving ? "Saving…" : memory ? "Save" : "Create"}
            </Button>
            <Link className="secondary" preventScrollReset to={closed}>
              Cancel
            </Link>
          </div>
        </Form>
      ) : memory ? (
        <>
          <div className="core-memory-body">
            <Markdown>{memory.text}</Markdown>
          </div>
          <div className="core-memory-actions">
            <Link preventScrollReset to={editHref}>
              Edit
            </Link>
            <Link
              className="secondary"
              preventScrollReset
              to={listHref("/memories", filters, { open: memory.id })}
            >
              History and links
            </Link>
          </div>
        </>
      ) : null}
    </Card>
  );
}
