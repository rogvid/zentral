// Shared presentational components. No inline styles (strict CSP) and no raw
// HTML: everything is rendered through React text nodes.

import { cloneElement, isValidElement, useEffect, useId, useRef, type ReactElement, type ReactNode } from "react";
import { Kite, Seedling } from "./brand";
import { hue, initials, titleCase } from "./lib";
import type { Priority, Status } from "./types";

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span className={`badge status-${status}`}>
      <span className="badge-dot" aria-hidden="true" />
      {titleCase(status)}
    </span>
  );
}

export function PriorityMark({ priority }: { priority: Priority }) {
  return (
    <span className={`priority priority-${priority}`} title={`${titleCase(priority)} priority`}>
      <span className="priority-dot" aria-hidden="true" />
      {titleCase(priority)}
    </span>
  );
}

export function Chip({ children, tone = "neutral" }: { children: ReactNode; tone?: string }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Avatar({ name, tone = "staff", size }: { name: string; tone?: string; size?: "sm" }) {
  return (
    <span className={`avatar avatar-${tone} hue-${hue(name)}${size ? ` avatar-${size}` : ""}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}…
    </div>
  );
}

export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="state state-error" role="alert">
      <Kite />
      <strong>That didn’t go to plan</strong>
      <span>{message}</span>
      {retry && (
        <button className="btn btn-quiet" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ title, hint, art }: { title: string; hint?: ReactNode; art?: ReactNode }) {
  return (
    <div className="state state-empty">
      {art ?? <Seedling />}
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </div>
  );
}

/** Placeholder rows shown while a list loads; avoids layout jump. */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="card skeleton-card" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row">
          <span className="skeleton skeleton-wide" />
          <span className="skeleton" />
          <span className="skeleton" />
          <span className="skeleton skeleton-narrow" />
        </div>
      ))}
    </div>
  );
}

export function Stat({
  label,
  value,
  icon,
  tone = "neutral",
  active = false,
  onClick,
}: {
  label: string;
  value: number | undefined;
  icon: ReactNode;
  tone?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button className={`stat stat-${tone}${active ? " stat-active" : ""}`} onClick={onClick} aria-pressed={active}>
      <span className="stat-icon">{icon}</span>
      <span className="stat-value">{value ?? "–"}</span>
      <span className="stat-label">{label}</span>
    </button>
  );
}

/**
 * A labelled form control. The hint is attached with `aria-describedby`, so a
 * screen reader announces "Mailbox, edit text" and then the explanation —
 * rather than reading the whole hint as the field's name.
 */
export function Field({
  label,
  children,
  hint,
  error,
}: {
  label: string;
  children: ReactElement;
  hint?: string;
  /** Why the value was refused; shown and announced below the control. */
  error?: string | null;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ");
  const control = isValidElement<Record<string, unknown>>(children)
    ? cloneElement(children, {
        id: (children.props.id as string | undefined) ?? id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error ? true : undefined,
      })
    : children;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {control}
      {error && (
        <span className="field-error" id={errorId} role="alert">
          {error}
        </span>
      )}
      {hint && (
        <span className="field-hint" id={hintId}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-label={title}>
      <header className="dialog-head">
        <h2>{title}</h2>
        <button className="btn btn-quiet" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function PageHead({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}
