import { useEffect, useId, useRef, useState } from "react";
import { titleCase } from "../lib";
import type { Status, Ticket } from "../types";
import { Dialog, Field, StatusBadge } from "../ui";

export const STATUSES: Status[] = ["new", "open", "pending", "resolved", "closed"];

const MEANING: Record<Status, string> = {
  new: "Nobody has picked it up yet",
  open: "Someone is working on it",
  pending: "Waiting on the requester; the resolution clock pauses",
  resolved: "Done; a reply from the requester reopens it",
  closed: "Finished; a reply starts a new ticket",
};

/**
 * Whether the page offers a status change. It mirrors the server: the comment
 * is a note, so it needs ticket:note, and a merged or scrubbed ticket takes none.
 */
export function canChangeStatus(ticket: Pick<Ticket, "merged_into_id" | "scrubbed">, can: (permission: string) => boolean): boolean {
  return can("ticket:update") && can("ticket:note") && !ticket.merged_into_id && !ticket.scrubbed;
}

/** What the main button says for each new status. */
export function statusAction(status: Status | null): string {
  if (status === "resolved") return "Resolve ticket";
  if (status === "open") return "Reopen ticket";
  if (status === "closed") return "Close ticket";
  if (status === "pending") return "Set to pending";
  if (status === "new") return "Set back to new";
  return "Change status";
}

/**
 * Every change of status goes through here: the new status and a comment that
 * says why. The comment is an internal note, seen by staff only.
 */
export function StatusDialog({
  title,
  current,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  current: Status;
  /** The status to start from, or null to let the agent pick one. */
  initial: Status | null;
  /** Saves the change; a rejection's message is shown in the dialog. */
  onSave: (status: Status, comment: string) => Promise<void>;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<Status | null>(initial);
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const commentBox = useRef<HTMLTextAreaElement>(null);
  const firstChoice = useRef<HTMLInputElement>(null);
  const statusErrorId = useId();

  // The dialog opens first (its effect runs before this one), then focus goes
  // where the agent starts typing or choosing.
  useEffect(() => {
    (initial ? commentBox.current : firstChoice.current)?.focus();
  }, [initial]);

  async function save() {
    if (busy) return;
    const text = comment.trim();
    setStatusError(status ? null : "Choose the new status.");
    setCommentError(text ? null : "Write a comment: say why the status changes.");
    if (!status) {
      firstChoice.current?.focus();
      return;
    }
    if (!text) {
      commentBox.current?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await onSave(status, text);
      onClose();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Could not change the status");
    } finally {
      setBusy(false);
    }
  }

  const choices = STATUSES.filter((s) => s !== current);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="status-choice" aria-describedby={statusError ? statusErrorId : undefined}>
          <legend className="field-label">
            New status <span className="muted">· now {titleCase(current)}</span>
          </legend>
          {choices.map((s, index) => (
            <label key={s} className={`status-option${status === s ? " status-option-on" : ""}`}>
              <input
                ref={index === 0 ? firstChoice : undefined}
                type="radio"
                name="status"
                value={s}
                checked={status === s}
                onChange={() => {
                  setStatus(s);
                  setStatusError(null);
                }}
              />
              <StatusBadge status={s} />
              <span className="status-option-text">{MEANING[s]}</span>
            </label>
          ))}
          {statusError && (
            <span className="field-error" id={statusErrorId} role="alert">
              {statusError}
            </span>
          )}
        </fieldset>
        <Field
          label="Comment"
          error={commentError}
          hint="Saved as an internal note: only staff see it, never the requester. The ticket's history links it to this change."
        >
          <textarea
            ref={commentBox}
            rows={4}
            maxLength={100000}
            value={comment}
            placeholder="What was done, or what are we waiting for?"
            onChange={(e) => {
              setComment(e.target.value);
              if (e.target.value.trim()) setCommentError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void save();
              }
            }}
          />
        </Field>
        {failure && (
          <p className="danger-banner flush" role="alert">
            {failure}
          </p>
        )}
        <footer className="form-actions">
          <span className="muted small push">Ctrl+Enter to save.</span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : statusAction(status)}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
