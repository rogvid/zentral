import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { FileList } from "../components/Files";
import { refreshNotifications } from "../components/Notifications";
import { useApp, useLoad } from "../context";
import { channelName, fillTemplate, pastedFiles, percent, relativeTime, titleCase, until } from "../lib";
import type { Activity, AttachmentInfo, Message, Priority, Status, SystemInfo, TargetState, Team, Template, Ticket, User } from "../types";
import { firstName } from "../brand";
import { ChannelIcon, CheckIcon, SparkIcon } from "../icons";
import { useConfirm } from "../components/Confirm";
import { canChangeStatus, StatusDialog } from "../components/StatusDialog";
import { Avatar, Chip, ErrorState, Field, PriorityMark, Spinner, StatusBadge } from "../ui";

const PRIORITIES: Priority[] = ["low", "normal", "high", "urgent"];

// Unsent text survives moving between tickets, but only in memory: it is never
// written to browser storage, and it is gone when the tab closes.
const drafts = new Map<number, string>();

const ACTIVITY_TEXT: Record<string, string> = {
  "ticket.created": "created the ticket",
  "ticket.ingested": "Ticket received",
  "ticket.message_received": "New message from the requester",
  "ticket.classified": "AI triage suggested labels",
  "automation.rule_applied": "An automation rule was applied",
  "ticket.note_added": "added an internal note",
  "ticket.replied": "replied to the requester",
  "ticket.acknowledged": "Receipt acknowledged to the requester",
  "ticket.auto_closed": "Closed automatically after the grace period",
  "ticket.merged": "merged this ticket into another",
  "ticket.merge_received": "merged a duplicate into this ticket",
  "ticket.classification_skipped": "AI triage skipped — the requester objected",
  "ticket.rated": "The requester rated the help in the portal",
  "message.delivered": "Reply delivered",
  "message.delivery_failed": "Reply could not be delivered",
};

function describeActivity(entry: Activity): string {
  if (entry.action === "ticket.updated") {
    const changes = (entry.details.changes ?? {}) as Record<string, unknown>;
    const parts = Object.entries(changes).map(([field, value]) => {
      const label = field.replace(/_id$/, "").replace(/_/g, " ");
      const to = Array.isArray(value) && typeof value[1] === "string" && !/^[0-9a-f-]{20,}$/.test(value[1]) ? value[1] : "";
      return to ? `${label} → ${to}` : label;
    });
    return `changed ${parts.join(", ") || "the ticket"}`;
  }
  if (entry.action === "ticket.escalated") {
    const target = entry.details.target === "response" ? "First reply" : "Resolution";
    const level = entry.details.level === "breached" ? "missed — the team was told" : "due soon — a reminder was sent";
    return `${target} ${level}`;
  }
  return ACTIVITY_TEXT[entry.action] ?? entry.action;
}

/** The note an entry points to: the comment that came with a change of status. */
function noteOf(entry: Activity, notes: Map<string, Message>): Message | undefined {
  const id = entry.details.message_id;
  return entry.action === "ticket.updated" && typeof id === "string" ? notes.get(id) : undefined;
}

const SHOWN = 2;

/**
 * What happened to the ticket. The history itself carries no content: the
 * comment on a change of status is the internal note it points to, taken from
 * the conversation the page has already loaded.
 *
 * Folded, it is the latest two entries, at most two lines each, so its
 * height never grows with the ticket's history; screen readers still get
 * every word.
 * "Show all" lists up to twelve in full.
 */
function ActivityList({ entries, notes }: { entries: Activity[]; notes: Map<string, Message> }) {
  const [all, setAll] = useState(false);
  if (entries.length === 0) return null;
  const list = entries.slice(0, all ? 12 : SHOWN);
  return (
    <div className="card panel panel-side">
      <div className="panel-head">
        <h2>Activity</h2>
        <button className="btn btn-quiet btn-small" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </button>
      </div>
      <ol className={`timeline${all ? "" : " timeline-folded"}`}>
        {list.map((entry, index) => {
          const personal = entry.actor_kind !== "system" && /^(created|changed|added|replied|merged)/.test(describeActivity(entry));
          const note = noteOf(entry, notes);
          return (
            <li key={index}>
              <span className="timeline-text">
                {personal && <strong>{entry.actor_name} </strong>}
                {describeActivity(entry)}
                {entry.channel === "mcp" && <Chip tone="ai">agent</Chip>}
                {note && !all && <> <q className="timeline-note">{note.body}</q></>}
              </span>
              <time dateTime={entry.occurred_at} title={new Date(entry.occurred_at).toLocaleString()}>
                {relativeTime(entry.occurred_at)}
              </time>
              {note && all && <q className="timeline-note">{note.body}</q>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const TARGET_TEXT: Record<TargetState, string> = {
  met: "Met",
  late: "Met late",
  due: "Due",
  breached: "Overdue",
  paused: "Paused — waiting on requester",
  none: "",
};

/** The two promises on every ticket, and where they stand. */
function Targets({ ticket: t }: { ticket: Ticket }) {
  const { config } = useApp();
  const [explain, setExplain] = useState(false);
  const explanationId = useId();
  const rows = [
    { label: "First reply", state: t.response_state, due: t.response_due_at, done: t.first_response_at },
    { label: "Resolution", state: t.resolve_state, due: t.resolve_due_at, done: t.resolved_at },
  ].filter((row) => row.state !== "none");
  if (rows.length === 0) return null;
  return (
    <div className="card panel panel-side">
      <div className="panel-head">
        <h2>Targets</h2>
        <button className="btn btn-quiet btn-small" aria-expanded={explain} aria-controls={explanationId} onClick={() => setExplain(!explain)}>
          How counted
        </button>
      </div>
      <dl className="targets">
        {rows.map((row) => (
          <div key={row.label} className={`target target-${row.state}`}>
            <dt>{row.label}</dt>
            <dd>
              <strong>{TARGET_TEXT[row.state]}</strong>
              {row.due && (row.state === "due" || row.state === "breached" || row.state === "paused") && (
                <span>
                  {row.state === "paused" ? "would be due " : "due "}
                  {until(row.due).text} · {new Date(row.due).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
              {row.done && (row.state === "met" || row.state === "late") && <span>{relativeTime(row.done)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className="muted small" id={explanationId} hidden={!explain}>
        Set by priority{t.system_name ? " and system" : ""}.{" "}
        {t.target_clock === "business"
          ? `Counted in working hours (${config.business_hours}, ${config.timezone}).`
          : "Counted around the clock."}{" "}
        The resolution clock pauses while waiting on the requester.
      </p>
    </div>
  );
}

/** Fold this ticket into another one from the same requester. */
function MergePanel({ ticket }: { ticket: Ticket }) {
  const { api, notify } = useApp();
  const confirm = useConfirm();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const number = /^(?:[A-Za-z]+-)?(\d{1,12})$/.exec(target.trim())?.[1];

  async function merge() {
    if (!number) return;
    const ok = await confirm({
      title: `Merge ${ticket.key} into #${number}?`,
      message:
        "The conversation moves to the other ticket and this one is closed. Replies to this ticket's thread will land there. This cannot be undone.",
      confirmLabel: "Merge",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const merged = await api.post<Ticket>(`/tickets/${ticket.id}/merge`, { into_ticket_id: Number(number) });
      notify(`Merged into ${merged.key}`);
      window.location.hash = `#/tickets/${merged.id}`;
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not merge", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="fold merge">
      <summary>Merge a duplicate</summary>
      <form
        className="tag-add"
        onSubmit={(e) => {
          e.preventDefault();
          void merge();
        }}
      >
        <input value={target} maxLength={30} placeholder="Ticket to keep, e.g. ZEN-12" aria-label="Ticket to merge into" onChange={(e) => setTarget(e.target.value)} />
        <button className="btn" disabled={!number || busy}>
          Merge
        </button>
      </form>
      <p className="muted small">Only tickets from the same requester. This ticket closes and points to the other.</p>
    </details>
  );
}

/**
 * Folded, the first two tags share one row (each cut with an ellipsis if need
 * be) and "+N more" and "+ Add tag" fit on the next, so tags take at most two
 * rows whatever their names. When a tag is folded away or cut, a toggle shows
 * every tag in full.
 */
const TAGS_SHOWN = 2;

export function Tags({ ticket, editable, onChange }: { ticket: Ticket; editable: boolean; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  // The tag just added shows first, so it is never folded out of sight.
  const [added, setAdded] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const valid = /^[\w.-]{1,40}$/.test(draft);
  const hidden = all ? 0 : Math.max(0, ticket.tags.length - TAGS_SHOWN);
  const ordered = added && ticket.tags.includes(added) ? [added, ...ticket.tags.filter((t) => t !== added)] : ticket.tags;
  const shown = ordered.slice(0, ordered.length - hidden);
  const firstRow = useRef<HTMLSpanElement>(null);
  // Whether a folded chip shows only part of its name; then the toggle shows them whole.
  const [cut, setCut] = useState(false);
  const shownKey = shown.join("\n");

  useLayoutEffect(() => {
    const row = firstRow.current;
    if (all || !row) {
      if (!all) setCut(false);
      return;
    }
    const texts = [...row.querySelectorAll<HTMLElement>(".chip-text")];
    const measure = () => setCut(texts.some((text) => text.scrollWidth > text.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const element of [row, ...texts]) observer.observe(element);
    return () => observer.disconnect();
  }, [all, shownKey]);

  const chips = shown.map((tag) => (
    <span key={tag} className="chip">
      <span className="chip-text" title={tag}>
        {tag}
      </span>
      {editable && (
        <button className="chip-x" aria-label={`Remove tag ${tag}`} onClick={() => onChange(ticket.tags.filter((t) => t !== tag))}>
          ×
        </button>
      )}
    </span>
  ));

  function close() {
    setAdding(false);
    setDraft("");
    window.setTimeout(() => opener.current?.focus());
  }

  return (
    <div className="field">
      <span className="field-label">Tags</span>
      <div className="field-value">
        <div className={all ? "tags tags-open" : "tags"}>
          {all
            ? chips
            : shown.length > 0 && (
                <span ref={firstRow} className="tags-first">
                  {chips}
                </span>
              )}
          {(ticket.tags.length > TAGS_SHOWN || cut || all) && (
            <button className="chip chip-more" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? (ticket.tags.length > TAGS_SHOWN ? "Fewer" : "Show less") : hidden > 0 ? `+${hidden} more` : "Show tags"}
            </button>
          )}
          {ticket.tags.length === 0 && !editable && <span className="muted">None</span>}
          {editable && !adding && (
            <button ref={opener} className="chip chip-add" onClick={() => setAdding(true)}>
              + Add tag
            </button>
          )}
        </div>
        {editable && adding && (
          <form
            className="tag-add"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !ticket.tags.includes(draft)) onChange([...ticket.tags, draft]);
              if (valid) setAdded(draft);
              setDraft("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
            onBlur={(e) => {
              if (!draft && !e.currentTarget.contains(e.relatedTarget as Node | null)) setAdding(false);
            }}
          >
            <input
              autoFocus
              value={draft}
              maxLength={40}
              placeholder="New tag"
              aria-label="New tag"
              aria-describedby={hintId}
              onChange={(e) => setDraft(e.target.value.trim())}
            />
            <button className="btn btn-small" disabled={!valid}>
              Add
            </button>
          </form>
        )}
        {editable && adding && (
          <span id={hintId} className="field-hint">
            Letters, digits, dot, dash. Tags are not encrypted — no names.
          </span>
        )}
      </div>
    </div>
  );
}

function Composer({ ticket, onSent }: { ticket: Ticket; onSent: () => void }) {
  const { api, can, notify, me, config } = useApp();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const canAttach = config.attachments_enabled && can("ticket:note");
  const canReply = can("ticket:reply") && ticket.requester !== null;
  const templates = useLoad(() => api.get<Template[]>("/templates").catch(() => []), []);
  const canNote = can("ticket:note");
  const canAttachToReply = config.attachments_enabled && canReply;
  const [kind, setKind] = useState<"outbound" | "note">(canReply ? "outbound" : "note");
  const [body, setBodyState] = useState(() => drafts.get(ticket.id) ?? "");
  const [busy, setBusy] = useState(false);
  // Files waiting to go out with the next reply, with their malware-check status.
  const [held, setHeld] = useState<AttachmentInfo[]>([]);
  const checking = held.some((f) => f.status === "scanning");
  useEffect(() => {
    if (!checking) return;
    const timer = window.setInterval(() => {
      api
        .get<AttachmentInfo[]>(`/tickets/${ticket.id}/attachments`)
        .then((all) => setHeld((current) => current.map((f) => all.find((a) => a.id === f.id) ?? f)))
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [api, checking, ticket.id]);
  if (!canReply && !canNote) return null;

  function setBody(text: string) {
    setBodyState(text);
    if (text) drafts.set(ticket.id, text);
    else drafts.delete(ticket.id);
  }

  function insertTemplate(id: string) {
    const template = (templates.data ?? []).find((t) => t.id === id);
    if (!template) return;
    const requester = ticket.requester?.email ? firstName(ticket.requester.display_name) : null;
    const text = fillTemplate(template.body, { ticketKey: ticket.key, requester, agent: me.display_name });
    setBody(body.trim() ? `${body.trimEnd()}\n\n${text}` : text);
  }

  async function attach(files: File[]) {
    if (files.length === 0) return;
    const forReply = kind === "outbound";
    if (forReply ? !canAttachToReply : !canAttach) return;
    setUploading((n) => n + files.length);
    for (const file of files) {
      try {
        if (file.size > config.attachment_max_bytes) throw new Error(`${file.name} is too large`);
        const path = `/tickets/${ticket.id}/attachments?filename=${encodeURIComponent(file.name)}&purpose=${forReply ? "reply" : "note"}`;
        const added = await api.upload<AttachmentInfo>(path, file);
        if (forReply) setHeld((current) => [...current, added]);
      } catch (e) {
        notify(e instanceof Error ? e.message : "Could not attach the file", "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
    if (!forReply) {
      notify("Attached. It can be opened once the malware check has passed.");
      onSent();
    }
  }

  async function send() {
    const text = body;
    setBusy(true);
    setBody(""); // clear now, so text typed while this is in flight is never wiped
    try {
      const sending = kind === "outbound" ? held.filter((f) => f.status === "clean").map((f) => f.id) : [];
      await api.post(`/tickets/${ticket.id}/messages`, { kind, body: text, attachment_ids: sending });
      if (sending.length) setHeld((current) => current.filter((f) => !sending.includes(f.id)));
      onSent();
    } catch (e) {
      // Give the text back unless the person has already started something new.
      if (!drafts.has(ticket.id)) setBody(text);
      notify(e instanceof Error ? e.message : "Could not send", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`composer composer-${kind}`}>
      <div className="tabs" role="tablist">
        {canReply && (
          <button role="tab" aria-selected={kind === "outbound"} className={`tab${kind === "outbound" ? " tab-active" : ""}`} onClick={() => setKind("outbound")}>
            Reply to requester
          </button>
        )}
        {canNote && (
          <button role="tab" aria-selected={kind === "note"} className={`tab${kind === "note" ? " tab-active" : ""}`} onClick={() => setKind("note")}>
            Internal note
          </button>
        )}
      </div>
      <textarea
        rows={4}
        maxLength={100000}
        value={body}
        aria-label={kind === "outbound" ? "Reply" : "Internal note"}
        placeholder={
          kind === "outbound"
            ? `Write to ${(ticket.requester?.email && firstName(ticket.requester.display_name)) || "the requester"}…`
            : "A note for colleagues — it never leaves the desk."
        }
        onChange={(e) => setBody(e.target.value)}
        onPaste={(e) => {
          const files = pastedFiles([...e.clipboardData.items]);
          if (files.length > 0 && (kind === "outbound" ? canAttachToReply : canAttach)) {
            e.preventDefault();
            void attach(files);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && body.trim() && !busy) void send();
        }}
      />
      {kind === "outbound" && held.length > 0 && (
        <ul className="held-files" aria-label="Files to send with this reply">
          {held.map((f) => (
            <li key={f.id} className={`chip held-${f.status}`}>
              {f.filename}
              <span className="muted">
                {f.status === "scanning" ? " · checking…" : f.status === "blocked" ? " · blocked, will not be sent" : ""}
              </span>
              <button className="chip-x" aria-label={`Do not send ${f.filename}`} onClick={() => setHeld((current) => current.filter((x) => x.id !== f.id))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-foot">
        {(templates.data ?? []).length > 0 && (
          <select
            className="composer-templates"
            aria-label="Insert a saved reply"
            value=""
            onChange={(e) => insertTemplate(e.target.value)}
          >
            <option value="">Saved replies…</option>
            {(templates.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.team_name ? ` · ${t.team_name}` : ""}
              </option>
            ))}
          </select>
        )}
        {(kind === "outbound" ? canAttachToReply : canAttach) && (
          <>
            <input
              ref={fileInput}
              type="file"
              hidden
              multiple
              accept="image/png,image/jpeg,image/gif,application/pdf,text/plain,.log,.txt"
              onChange={(e) => {
                void attach([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <button className="btn btn-quiet" disabled={uploading > 0} onClick={() => fileInput.current?.click()} title={kind === "outbound" ? "Sent with your reply once checked for malware. You can also paste a screenshot." : "Added as an internal note. You can also paste a screenshot."}>
              {uploading > 0 ? "Attaching…" : "Attach file"}
            </button>
          </>
        )}
        <span className="muted">
          {kind === "outbound" ? "Leaves the organisation through the ticket's channel." : "Never leaves the service desk."} Ctrl+Enter to send.
        </span>
        <button className="btn btn-primary" disabled={busy || !body.trim() || (kind === "outbound" && checking)} onClick={() => void send()}>
          {kind === "outbound" ? "Send reply" : "Add note"}
        </button>
      </div>
    </div>
  );
}

function Thread({ ticketId, messages, reasons }: { ticketId: number; messages: Message[]; reasons: Map<string, string> }) {
  const { api, can } = useApp();
  const fetchFile = useCallback(
    (file: AttachmentInfo) => api.blob(`/tickets/${ticketId}/attachments/${file.id}`),
    [api, ticketId],
  );
  return (
    <ol className="thread">
      {messages.map((m) => (
        <li key={m.id} className={`msg msg-${m.kind}`}>
          <Avatar name={m.author_name} tone={m.author_type} />
          <div className="msg-bubble">
            <header>
              <strong>{m.author_name}</strong>
              {m.kind === "note" && <Chip tone="note">Internal note</Chip>}
              {reasons.has(m.id) && <Chip tone="neutral">Status → {titleCase(reasons.get(m.id) ?? "")}</Chip>}
              {m.kind === "outbound" && m.delivery_status !== "not_applicable" && (
                <Chip tone={m.delivery_status === "failed" ? "danger" : "neutral"}>{titleCase(m.delivery_status)}</Chip>
              )}
              <time dateTime={m.created_at} title={new Date(m.created_at).toLocaleString()}>
                {relativeTime(m.created_at)}
              </time>
            </header>
            {/* Plain text only; React escapes it. */}
            <p className="msg-body">{m.body}</p>
            <FileList files={m.attachments ?? []} fetchFile={fetchFile} canOpen={can("ticket:read_pii")} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/** How an agent changes the status: one obvious button, every other status one click away. */
function StatusActions({ ticket: t, onOpen }: { ticket: Ticket; onOpen: (initial: Status | null) => void }) {
  const done = t.status === "resolved" || t.status === "closed";
  return (
    <div className="ticket-actions">
      {done ? (
        <button className="btn" onClick={() => onOpen("open")}>
          Reopen
        </button>
      ) : (
        <button className="btn btn-primary" onClick={() => onOpen("resolved")}>
          <CheckIcon /> Resolve
        </button>
      )}
      <button className="btn" onClick={() => onOpen(null)}>
        Change status
      </button>
    </div>
  );
}

export function TicketPage({ id }: { id: number }) {
  const { api, config, can, notify } = useApp();
  const ticket = useLoad(() => api.get<Ticket>(`/tickets/${id}`), [id]);
  const messages = useLoad(() => api.get<Message[]>(`/tickets/${id}/messages`), [id]);
  const teams = useLoad(() => api.get<Team[]>("/teams"), []);
  const systems = useLoad(() => api.get<SystemInfo[]>("/systems"), []);
  const users = useLoad(() => (can("ticket:assign") ? api.get<User[]>("/users") : Promise.resolve([])), []);
  // The history reloads when the ticket or its conversation changes, and only
  // once both are here: one request per change.
  const loaded = ticket.data !== null && messages.data !== null;
  const version = loaded ? `${ticket.data?.updated_at}:${messages.data?.length}` : null;
  const activity = useLoad(
    () => (version === null ? Promise.resolve(null) : api.get<Activity[]>(`/tickets/${id}/activity`)),
    [id, version],
  );
  // The status dialog, and the status it starts from (null: the agent picks one).
  const [changing, setChanging] = useState<{ initial: Status | null } | null>(null);

  // Opening a ticket is reading its news.
  useEffect(() => {
    api
      .post("/notifications/read", { ticket_id: id })
      .then(refreshNotifications)
      .catch(() => undefined);
  }, [api, id]);

  if (ticket.error) return <ErrorState message={ticket.error} retry={ticket.reload} />;
  if (!ticket.data) return <Spinner />;
  const t = ticket.data;
  const editable = can("ticket:update");
  const statusChangeable = canChangeStatus(t, can);

  async function update(patch: Record<string, unknown>) {
    try {
      ticket.setData(await api.patch<Ticket>(`/tickets/${id}`, patch));
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not update the ticket", "error");
    }
  }

  async function changeStatus(status: Status, comment: string) {
    ticket.setData(await api.patch<Ticket>(`/tickets/${id}`, { status, comment }));
    messages.reload();
    notify(status === "resolved" ? "Resolved — one less thing on the list." : `Status set to ${titleCase(status)}.`);
  }

  const notes = new Map((messages.data ?? []).filter((m) => m.kind === "note").map((m) => [m.id, m]));
  // Which notes explain a change of status, and to what.
  const reasons = new Map<string, string>();
  for (const entry of activity.data ?? []) {
    const changes = entry.details.changes as Record<string, unknown> | undefined;
    const status = Array.isArray(changes?.status) ? changes.status[1] : undefined;
    if (typeof entry.details.message_id === "string" && typeof status === "string") reasons.set(entry.details.message_id, status);
  }

  const suggestion = t.ai_category && t.ai_category !== t.category ? t.ai_category : null;
  const suggestedSystem =
    t.ai_system_key && t.ai_system_key !== t.system_key
      ? (systems.data ?? []).find((s) => s.key === t.ai_system_key)
      : undefined;
  const staff = (users.data ?? []).filter((u) => u.kind === "user");

  return (
    <div className="ticket">
      <section className="ticket-main">
        <div className="ticket-bar">
          <a className="back" href="#/">
            ← Inbox
          </a>
          {statusChangeable && <StatusActions ticket={t} onOpen={(initial) => setChanging({ initial })} />}
        </div>
        <header className="ticket-head">
          <span className="ticket-key">{t.key}</span>
          <h1>{t.subject}</h1>
          <div className="ticket-meta">
            <StatusBadge status={t.status} />
            <PriorityMark priority={t.priority} />
            {t.system_name ? <Chip tone="system">{t.system_name}</Chip> : <Chip tone="note">No system</Chip>}
            {t.ai_excluded && <Chip tone="neutral">No AI — requester objected</Chip>}
            <span className="muted meta-inline">
              <ChannelIcon channel={t.channel} />
              opened {relativeTime(t.created_at)} via {channelName(t.channel)}
            </span>
          </div>
        </header>
        {changing && (
          <StatusDialog
            title={changing.initial === "resolved" ? `Resolve ${t.key}` : changing.initial === "open" ? `Reopen ${t.key}` : `Change the status of ${t.key}`}
            current={t.status}
            initial={changing.initial}
            onSave={changeStatus}
            onClose={() => setChanging(null)}
          />
        )}
        {t.merged_into_id && (
          <p className="info-banner">
            Merged into <a href={`#/tickets/${t.merged_into_id}`}>{t.merged_into_key}</a>. The conversation continues there.
          </p>
        )}
        {t.pii_redacted && (
          <p className="info-banner">
            Personal data is masked for your role. Placeholders such as [EMAIL] replace identifiers.
          </p>
        )}
        {messages.error ? (
          <ErrorState message={messages.error} retry={messages.reload} />
        ) : !messages.data ? (
          <Spinner />
        ) : (
          <Thread ticketId={t.id} messages={messages.data} reasons={reasons} />
        )}
        {!t.merged_into_id && (
          <Composer
            ticket={t}
            onSent={() => {
              messages.reload();
              ticket.reload();
            }}
          />
        )}
      </section>

      <aside className="ticket-side">
        <div className="card panel panel-side">
          <h2>Details</h2>
          <div className="props">
            <Field label="System" hint={t.system_id ? undefined : "Which system is this ticket about?"}>
              <select value={t.system_id ?? ""} disabled={!editable} onChange={(e) => void update({ system_id: e.target.value || null })}>
                <option value="">Not specified</option>
                {(systems.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                {t.system_id && !(systems.data ?? []).some((s) => s.id === t.system_id) && (
                  <option value={t.system_id}>{t.system_name} (retired)</option>
                )}
              </select>
            </Field>
            <Field label="Priority">
              <select value={t.priority} disabled={!editable} onChange={(e) => void update({ priority: e.target.value })}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {titleCase(p)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Category">
              <select value={t.category ?? ""} disabled={!editable} onChange={(e) => void update({ category: e.target.value || null })}>
                <option value="">Uncategorised</option>
                {config.categories.map((c) => (
                  <option key={c} value={c}>
                    {titleCase(c)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Team">
              <select value={t.team_id ?? ""} disabled={!editable} onChange={(e) => void update({ team_id: e.target.value || null })}>
                <option value="">Triage</option>
                {(teams.data ?? []).map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Assignee">
              {can("ticket:assign") ? (
                <select value={t.assignee_id ?? ""} onChange={(e) => void update({ assignee_id: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {staff.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name || u.email}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="field-value">{t.assignee_name ?? "Unassigned"}</span>
              )}
            </Field>
            <div className="field">
              <span className="field-label">Requester</span>
              {t.requester ? (
                <div className="user">
                  <Avatar name={t.requester.display_name} tone="requester" size="sm" />
                  <div className="user-text">
                    <strong>{t.requester.display_name}</strong>
                    <span>{t.requester.email ?? "Contact details hidden"}</span>
                  </div>
                </div>
              ) : (
                <span className="muted field-value">Internal ticket</span>
              )}
            </div>
            {t.rating_score !== null && (
              <div className="field">
                <span className="field-label">Their rating</span>
                <div className="field-value">
                  {t.rating_comment ? (
                    // One line until opened; the whole comment is in the summary for screen readers.
                    <details className="rating">
                      <summary>
                        <strong>{t.rating_score} / 5</strong> <span className="rating-comment">“{t.rating_comment}”</span>
                      </summary>
                    </details>
                  ) : (
                    <strong>{t.rating_score} / 5</strong>
                  )}
                </div>
              </div>
            )}
            <Tags ticket={t} editable={editable} onChange={(tags) => void update({ tags })} />
          </div>
          {editable && !t.merged_into_id && t.status !== "closed" && <MergePanel ticket={t} />}
        </div>

        <Targets ticket={t} />

        <ActivityList entries={activity.data ?? []} notes={notes} />

        {t.ai_category && (
          <details className="card panel panel-side panel-ai fold">
            <summary>
              <SparkIcon /> AI triage
              <span className="fold-summary">
                {(suggestion || suggestedSystem) && editable ? "A suggestion to apply" : `${titleCase(t.ai_category)} · ${percent(t.ai_confidence)}`}
              </span>
            </summary>
            {t.ai_summary && <p>{t.ai_summary}</p>}
            <dl className="facts">
              <dt>Suggested category</dt>
              <dd>{titleCase(t.ai_category)}</dd>
              <dt>Suggested priority</dt>
              <dd>{t.ai_priority ? titleCase(t.ai_priority) : "–"}</dd>
              <dt>Suggested system</dt>
              <dd>{t.ai_system_key ?? "–"}</dd>
              <dt>Confidence</dt>
              <dd className="confidence">
                <meter min={0} max={1} low={0.4} high={0.75} optimum={1} value={t.ai_confidence ?? 0} />
                {percent(t.ai_confidence)}
              </dd>
            </dl>
            {suggestion && editable && (
              <button className="btn btn-block" onClick={() => void update({ category: suggestion })}>
                Apply “{titleCase(suggestion)}”
              </button>
            )}
            {suggestedSystem && editable && (
              <button className="btn btn-block" onClick={() => void update({ system_id: suggestedSystem.id })}>
                Set system to “{suggestedSystem.name}”
              </button>
            )}
            <p className="muted small">A suggestion, not a decision. Personal data was masked before analysis.</p>
          </details>
        )}
      </aside>
    </div>
  );
}
