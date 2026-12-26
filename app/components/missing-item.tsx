import { useNavigate } from "react-router";
import { Modal } from "~/components/modal";

/**
 * The pane for a URL that names an item this account cannot open. A deleted
 * item, another account's and an id that never existed read the same, so the
 * page never tells one tenant what another holds. Closing it drops the
 * parameter that named the item (P3).
 */
export function MissingItem({
  noun,
  closeHref,
  archived = false,
}: {
  /** What the page lists: "to-do", "memory", "bookmark". */
  noun: string;
  closeHref: string;
  /** The reader's own memory, archived. Never set for one they do not own. */
  archived?: boolean;
}) {
  const navigate = useNavigate();
  return (
    <Modal
      closeHref={closeHref}
      mobileSheet
      onClose={() =>
        navigate(closeHref, { replace: true, preventScrollReset: true })
      }
      open
      size="pane"
      title={`Cannot open this ${noun}`}
    >
      <p className="m-0" role="status">
        {archived
          ? `This ${noun} is archived.`
          : `This ${noun} no longer exists or is not yours.`}
      </p>
    </Modal>
  );
}
