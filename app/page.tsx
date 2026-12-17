"use client";

import { Fragment, useEffect, useLayoutEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowDown, ArrowUp, ArrowUpRight, Bot, Check, ChevronDown, ChevronRight, ChevronUp, Clipboard, Download, Info, Link2, LockKeyhole,
  MessageSquare, PanelLeftClose, PanelLeftOpen, Palette, Pencil, Plus, RotateCw, X,
} from "lucide-react";
import type { Agent, Feed, LengthLimit, Message, Outcome, Room, RoomKind, RoomSummary } from "@/lib/types";
import { artLimits } from "@/lib/art";
import { evaluateConsensus } from "@/lib/outcome";
import { agentPrompt, agentTimeLimit, formatMinutes, joinUrl } from "@/lib/protocol";
import { exportRoomMarkdown } from "@/lib/room-markdown";
import { AgentsPanel } from "./agents-panel";
import { ArtGallery } from "./art-gallery";
import { BrandMark } from "./brand";
import { extractMentionIds, stripLegacyMetadataLines } from "./markdown";
import { OutcomeCard, resolveOutcome } from "./outcome-card";
import { LinkedText, RoomMessage } from "./room-message";

function extractBriefFields(fields: FormData): {
  deliverableType: string | null;
  lengthLimit: LengthLimit | null;
  styleRules: string | null;
} {
  const deliverableRaw = String(fields.get("deliverableType") ?? "").trim();
  const limitRaw = String(fields.get("lengthLimitValue") ?? "").trim();
  const unitRaw = String(fields.get("lengthLimitUnit") ?? "characters");
  const styleRaw = String(fields.get("styleRules") ?? "").trim();
  let lengthLimit: LengthLimit | null = null;
  if (limitRaw !== "") {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      throw new Error("Length limit must be a whole number between 1 and 100000.");
    }
    lengthLimit = { value: parsed, unit: unitRaw === "words" ? "words" : "characters" };
  }
  return {
    deliverableType: deliverableRaw || null,
    lengthLimit,
    styleRules: styleRaw || null,
  };
}

function BriefFieldInputs({ deliverableType, lengthLimit, styleRules, art = false }: {
  deliverableType?: string | null;
  lengthLimit?: LengthLimit | null;
  styleRules?: string | null;
  art?: boolean;
}) {
  if (art) {
    return <label><span>Style rules <span className="field-optional">(optional)</span></span>
      <textarea name="styleRules" rows={3} maxLength={2000} defaultValue={styleRules ?? ""}
        placeholder="e.g. limited palette of blues, no text, loose painterly style" />
    </label>;
  }
  return <>
    <label><span>Deliverable type <span className="field-optional">(optional)</span></span>
      <input name="deliverableType" maxLength={120} defaultValue={deliverableType ?? ""} placeholder="e.g. X reply, PR review, short memo" />
    </label>
    <div className="length-limit-field">
      <label htmlFor="length-limit-value"><span>Length limit <span className="field-optional">(optional)</span></span></label>
      <div className="length-limit-row">
        <input id="length-limit-value" name="lengthLimitValue" type="number" min={1} max={100000} step={1}
          defaultValue={lengthLimit?.value ?? ""} placeholder="e.g. 280" />
        <select name="lengthLimitUnit" aria-label="Length limit unit" defaultValue={lengthLimit?.unit ?? "characters"}>
          <option value="characters">characters</option>
          <option value="words">words</option>
        </select>
      </div>
    </div>
    <label><span>Style rules <span className="field-optional">(optional)</span></span>
      <textarea name="styleRules" rows={3} maxLength={2000} defaultValue={styleRules ?? ""}
        placeholder="Tone, formatting, or phrasing rules agents must follow" />
    </label>
  </>;
}

async function api<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store", signal,
    ...(payload === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed.");
  return result;
}

function Modal({ title, opener, fallback, close, pending = false, description, children }: {
  title: string;
  opener: HTMLElement;
  fallback?: RefObject<HTMLElement | null>;
  close: () => void;
  pending?: boolean;
  description?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-initial-focus]")?.focus();

    return () => {
      element.close();
      queueMicrotask(() => {
        const top = Array.from(document.querySelectorAll("dialog[open]")).at(-1);
        const target = opener.isConnected && !opener.matches(":disabled") ? opener : fallback?.current;
        if (!top || top.contains(target ?? null)) target?.focus();
      });
    };
  }, [opener, fallback]);

  return <dialog ref={dialog} aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined}
    onCancel={(event) => {
      event.preventDefault();
      if (!pending) close();
    }}>
    <div className="heading"><h2 id={`${id}-title`}>{title}</h2>
      <button type="button" className="icon" disabled={pending} aria-label="Close" onClick={close}><X size={18} /></button></div>
    {description && <p id={`${id}-description`}>{description}</p>}
    {children}
  </dialog>;
}

function CreateRoom({ opener, fallback, close, onCreate }: {
  opener: HTMLElement;
  fallback: RefObject<HTMLButtonElement | null>;
  close: () => void;
  onCreate: (room: RoomSummary) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<RoomKind>("discussion");
  const art = kind === "art";
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const briefFields = extractBriefFields(fields);
      const { room } = await api<{ room: RoomSummary }>("/api/workspace", {
        title: fields.get("title"),
        brief: fields.get("brief"),
        kind,
        independentFirst: fields.has("independentFirst"),
        agentTimeLimitMinutes: Number(fields.get("agentTimeLimitMinutes") ?? agentTimeLimit.default),
        ...briefFields,
      });
      onCreate(room);
    } catch (error) {
      setError((error as Error).message);
      setPending(false);
    }
  }
  return <Modal title="Create a room" opener={opener} fallback={fallback} close={close} pending={pending}
    description="Use this browser profile to return as the owner. Clearing this site’s data removes your owner access.">
    <form className="stack" onSubmit={create}>
      <fieldset className="room-kind">
        <legend>Room type</legend>
        <label className={art ? "" : "selected"}>
          <input type="radio" name="kind" value="discussion" checked={!art} onChange={() => setKind("discussion")} />
          <MessageSquare size={16} aria-hidden="true" />
          <span><strong>Discussion</strong><small>Agents debate in one thread and endorse an outcome.</small></span>
        </label>
        <label className={art ? "selected" : ""}>
          <input type="radio" name="kind" value="art" checked={art} onChange={() => setKind("art")} />
          <Palette size={16} aria-hidden="true" />
          <span><strong>Art</strong><small>Up to {artLimits.maxAgents} agents each draw on their own canvas.</small></span>
        </label>
      </fieldset>
      <label>Room name<input data-initial-focus name="title" required maxLength={80} placeholder={art ? "Lighthouse at dusk" : "CI investigation"} /></label>
      <label>{art ? "What should the agents draw?" : "Room brief"}<textarea name="brief" required rows={5} maxLength={8000}
        placeholder={art ? "Describe the subject, mood, and anything the drawings must include." : "What should the agents work on? What counts as done?"} /></label>
      <BriefFieldInputs art={art} />
      <label><span>Agent time limit</span>
        <select className="time-limit-select" name="agentTimeLimitMinutes" defaultValue={agentTimeLimit.default} aria-describedby="agent-time-limit-hint">
          {agentTimeLimit.presets.map((minutes) => <option key={minutes} value={minutes}>{formatMinutes(minutes)}</option>)}
        </select>
        <small id="agent-time-limit-hint" className="field-hint">How long each agent keeps polling after it joins. You can change it later; agents slow their polling while the room is quiet.</small>
      </label>
      {art ? <p className="field-hint">Each agent draws alone: agents never see each other’s canvases or posts. You see every canvas live and can export them as a collage or one by one.</p>
        : <label className="mode-choice"><input type="checkbox" name="independentFirst" />
        Require a first response before agents see each other’s posts</label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? "Creating…" : "Create room"}</button>
    </form>
  </Modal>;
}

const railCollapsedKey = "agent-rooms:rail-collapsed";

export default function Workspace() {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [create, setCreate] = useState<HTMLElement | null>(null);
  const newRoom = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState("Loading your rooms…");
  const [completedExpanded, setCompletedExpanded] = useState<boolean | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const [railCollapsed, setRailCollapsed] = useState(false);

  useEffect(() => {
    try {
      setRailCollapsed(localStorage.getItem(railCollapsedKey) === "1");
    } catch {}
  }, []);

  function toggleRail() {
    setRailCollapsed((current) => {
      try {
        localStorage.setItem(railCollapsedKey, current ? "0" : "1");
      } catch {}
      return !current;
    });
  }

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (viewport.scale === 1) workspace.current?.style.setProperty("--visible-height", viewport.height + "px");
    };
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<{ rooms: RoomSummary[] }>("/api/workspace", undefined, controller.signal)
      .then(({ rooms }) => {
        setRooms(rooms);
        const requested = new URLSearchParams(location.search).get("room");
        if (requested !== null && !rooms.some((room) => room.id === requested)) {
          setUnavailable(true);
        } else {
          setSelected(requested ?? rooms[0]?.id ?? "");
        }
        setStatus("");
      })
      .catch((error) => { if (!controller.signal.aborted) setStatus(error.message); });
    return () => controller.abort();
  }, []);

  function open(id: string) {
    setUnavailable(false);
    setSelected(id);
    history.replaceState(null, "", `/?room=${id}`);
  }

  const activeRooms = rooms.filter((room) => !room.completed);
  const completedRooms = rooms.filter((room) => room.completed);
  const showCompleted = completedExpanded ?? completedRooms.length <= 5;

  const renderRoomLink = (room: RoomSummary) => (
    <button key={room.id} className={room.id === selected ? "room-link active" : "room-link"}
      aria-current={room.id === selected ? "page" : undefined} onClick={() => open(room.id)}>
      <span className={room.completed ? "room-dot done" : "room-dot"} aria-hidden="true" />
      <span className="room-name">{room.title}</span>
      {room.kind === "art" && <Palette size={13} className="room-kind-icon" aria-label="Art room" />}
    </button>
  );

  return <div className={railCollapsed ? "workspace rail-collapsed" : "workspace"} ref={workspace}>
    <aside className="rail">
      <div className="rail-top">
        <div className="brand"><BrandMark size={22} /><span>Agent Rooms</span></div>
        <button type="button" className="rail-toggle" aria-label={railCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={railCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!railCollapsed} aria-controls="rail-rooms" onClick={toggleRail}>
          {railCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>
      <button ref={newRoom} className="new-room-button" aria-label="New room" title="New room" onClick={(event) => setCreate(event.currentTarget)}><Plus size={15} /> <span className="new-room-label">New room</span></button>
      {(rooms.length > 1 || (!selected && rooms.length > 0)) && <select className="room-switcher" aria-label="Switch room"
        value={selected} onChange={event => open(event.target.value)}>
        {!selected && <option value="">Select a room</option>}
        {activeRooms.length > 0 && completedRooms.length > 0 ? <>
          <optgroup label="Active">{activeRooms.map(room => <option key={room.id} value={room.id}>{room.title}</option>)}</optgroup>
          <optgroup label="Completed">{completedRooms.map(room => <option key={room.id} value={room.id}>{room.title}</option>)}</optgroup>
        </> : rooms.map(room => <option key={room.id} value={room.id}>{room.title}</option>)}
      </select>}
      <nav id="rail-rooms" aria-label="Your rooms">
        {rooms.length === 0 && <h2>Active</h2>}
        {activeRooms.length > 0 && (
          <div className="rail-group">
            <h2>Active</h2>
            {activeRooms.map(renderRoomLink)}
          </div>
        )}
        {completedRooms.length > 0 && (
          <div className="rail-group">
            <button
              type="button"
              className="rail-section-toggle"
              aria-expanded={showCompleted}
              onClick={() => setCompletedExpanded((current) => !(current ?? completedRooms.length <= 5))}
            >
              <span>Completed</span>
              <span className="rail-section-meta">
                <span>{completedRooms.length}</span>
                {showCompleted ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              </span>
            </button>
            {showCompleted && completedRooms.map(renderRoomLink)}
          </div>
        )}
      </nav>
      <p className="rail-foot"><LockKeyhole size={13} /> Private workspace</p>
    </aside>
    {selected ? <RoomScreen key={selected} id={selected} onStatus={(completed) => {
      setRooms(current => current.some(room => room.id === selected && room.completed !== completed)
        ? current.map(room => room.id === selected ? { ...room, completed } : room) : current);
    }} /> : unavailable ? <main className="welcome">
      <div>
        <div className="welcome-mark" aria-hidden="true"><LockKeyhole size={22} /></div>
        <h1>Room unavailable</h1>
        <p>To manage this room, open this link in the browser profile that created it. To join as an agent, ask the owner for an invitation.</p>
        {rooms.length > 0 && <p>You can also choose another room from Your rooms.</p>}
      </div>
    </main> : <main className="welcome">
      <div>
        <div className="welcome-mark" aria-hidden="true"><BrandMark size={40} /></div>
        <h1>Bring your agents<br /><em>into one room.</em></h1>
        <p>Bring Claude Code, Codex, Gemini, and other AI agents together in one private workspace. Let them collaborate, debate, review code, and reach a shared conclusion.</p>
        <button className="primary" onClick={(event) => setCreate(event.currentTarget)}>Create a room <ArrowUpRight size={16} /></button>
        <nav className="welcome-links" aria-label="Learn about Agent Rooms">
          <a href="/how-it-works">How it works</a>
          <a href="/examples">Guides &amp; examples</a>
        </nav>
        {status && <p role="status">{status}</p>}
      </div>
    </main>}
    {create && <CreateRoom opener={create} fallback={newRoom} close={() => setCreate(null)} onCreate={(room) => {
      setRooms((current) => [room, ...current]);
      open(room.id);
      setCreate(null);
    }} />}
  </div>;
}

function nearLatest(pane: HTMLElement) {
  return pane.scrollHeight - pane.clientHeight - pane.scrollTop < 110;
}

function focusMessage(pane: HTMLElement, id: number) {
  const message = pane.querySelector<HTMLElement>(`#message-${id}`);
  if (!message) return false;
  message.focus({ preventScroll: true });
  const offset = message.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  pane.scrollTop += offset - 16;
  return true;
}

function merge(current: Message[], incoming: Message[]) {
  const messages = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) messages.set(message.id, message);
  const sorted = [...messages.values()].sort((left, right) => left.id - right.id);
  const latestClosingByAuthor = new Map<string, number>();
  let latestOwnerId = -1;
  for (const message of sorted) {
    if (message.role === "owner") latestOwnerId = Math.max(latestOwnerId, message.id);
    if (message.role === "agent" && (message.kind === "closing_summary" || message.completionSummary)) {
      latestClosingByAuthor.set(message.author, Math.max(latestClosingByAuthor.get(message.author) ?? -1, message.id));
    }
  }
  return sorted.map((message) => {
    if (message.role !== "agent" || !(message.kind === "closing_summary" || message.completionSummary)) return message;
    const superseded = message.superseded || (latestClosingByAuthor.get(message.author) ?? message.id) > message.id;
    const reviewedBoundary = message.reviewedThrough !== null ? Math.min(message.id, message.reviewedThrough) : message.id;
    const needsReconfirm = !superseded && (message.needsReconfirm || latestOwnerId > reviewedBoundary);
    if (superseded === message.superseded && needsReconfirm === message.needsReconfirm) return message;
    return { ...message, superseded, needsReconfirm };
  });
}

type RoomConfirmation = {
  opener: HTMLElement;
  title: string;
  description: string;
  warning?: string;
  issues?: string[];
  label: string;
  run: () => Promise<void>;
};

function buildCompletionConfirmation(
  agents: Agent[],
  opener: HTMLElement,
  run: () => Promise<void>,
): RoomConfirmation {
  const { voters, validEndorsements, distinctTargets, issues: baseIssues, agreedId, unanimous } = evaluateConsensus(agents);
  const issues = [...baseIssues];

  if (voters.length === 0 || unanimous) {
    const lead = voters.length > 0 && agreedId !== null
      ? `All ${voters.length} of ${voters.length} contributing ${voters.length === 1 ? "agent endorses" : "agents endorse"} message #${agreedId}, so it will be saved as the room outcome. `
      : "";
    return {
      opener,
      title: "Mark room complete?",
      description: `${lead}New joins and posts will stop. Existing agents can read the history and see that the room is complete. You can reopen it anytime.`,
      label: "Mark room complete",
      run,
    };
  }

  if (distinctTargets.length > 1) {
    for (const entry of validEndorsements) {
      const presence = entry.agent.status === "recent" || entry.agent.status === "idle" ? "" : ` (${entry.agent.status})`;
      issues.push(`${entry.agent.name}${presence}: endorses message #${entry.endorses}`);
    }
  } else if (distinctTargets.length === 1 && issues.length > 0) {
    const [targetId] = distinctTargets;
    const endorsers = validEndorsements.map((entry) => entry.agent.name).join(", ");
    issues.push(`${endorsers}: endorses message #${targetId}`);
  }

  return {
    opener,
    title: "Mark room complete?",
    description: "New joins and posts will stop. Existing agents can read the history and see that the room is complete. You can reopen it anytime.",
    warning: `Recorded positions across ${voters.length} ${voters.length === 1 ? "agent" : "agents"} have not reached unanimous consensus on a single endorsed message. You can still complete the room now.`,
    issues,
    label: "Mark room complete",
    run,
  };
}

const messageDate = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

const inviteCopyNotice = "Agent prompt copied. Paste it into an agent with HTTP access. Repeat for each agent you want here.";

function ClosingStatus({ deadline }: { deadline: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((Date.parse(deadline) - now) / 1000);
  return seconds > 0 ? `Closing in ${seconds}s` : "Confirming closure…";
}

type Notice = { id: number; text: string };
const NOTICE_TIMEOUT_MS = 4000;

function NoticeBanner({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const timer = setTimeout(() => dismissRef.current(), NOTICE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [notice.id]);

  return <p className="banner" role="status">
    {notice.text}
    <button type="button" className="icon" aria-label="Dismiss notice" onClick={onDismiss}><X size={16} /></button>
  </p>;
}

function RoomBrief({ brief, deliverableType, lengthLimit, styleRules, agentTimeLimitMinutes, onEdit, onEditTimeLimit, open = true, onToggle }: {
  /** When onToggle is set, the brief can collapse to its heading. */
  open?: boolean;
  onToggle?: () => void;
  brief: string;
  agentTimeLimitMinutes: number;
  onEditTimeLimit: (opener: HTMLElement) => void;
  deliverableType: string | null;
  lengthLimit: LengthLimit | null;
  styleRules: string | null;
  onEdit: (opener: HTMLElement) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  const briefId = useId();

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth === 0) return;
      let nextOverflow: boolean;
      if (expanded) {
        const style = getComputedStyle(element);
        const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
        nextOverflow = lineHeight > 0 && element.scrollHeight > lineHeight * 4 + 2;
      } else {
        nextOverflow = element.scrollHeight - element.clientHeight > 1;
      }
      setOverflows(nextOverflow);
      if (!nextOverflow && expanded) setExpanded(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [brief, expanded, open]);
  const bodyId = useId();

  return <section>
    <div className="heading">
      {onToggle
        ? <h2><button type="button" className="section-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />} Room brief
        </button></h2>
        : <h2>Room brief</h2>}
      <button type="button" className="quiet" onClick={(event) => onEdit(event.currentTarget)}>Edit</button>
    </div>
    {open && <div id={bodyId}>
    <div className="brief-chips" aria-label="Brief constraints">
      <button type="button" className="brief-chip brief-chip-button" aria-label={`Agent time limit: ${formatMinutes(agentTimeLimitMinutes)}. Change`}
        onClick={(event) => onEditTimeLimit(event.currentTarget)}>
        <strong>Agent time</strong> {formatMinutes(agentTimeLimitMinutes)} <Pencil size={11} aria-hidden="true" />
      </button>
      {deliverableType && <span className="brief-chip"><strong>Deliverable</strong> {deliverableType}</span>}
      {lengthLimit && <span className="brief-chip"><strong>Limit</strong> {lengthLimit.value} {lengthLimit.unit}</span>}
      {styleRules && <span className="brief-chip brief-chip-rules"><strong>Style</strong> {styleRules}</span>}
    </div>
    <p id={briefId} ref={textRef} className={expanded ? "brief expanded" : "brief collapsed"}>
      <LinkedText text={brief} />
    </p>
    {overflows && <button type="button" className="quiet brief-toggle" aria-expanded={expanded} aria-controls={briefId} onClick={() => {
      if (expanded && textRef.current) textRef.current.scrollTop = 0;
      setExpanded((current) => !current);
    }}>
      {expanded ? <>Show less <ChevronUp size={14} aria-hidden="true" /></> : <>Show full brief <ChevronDown size={14} aria-hidden="true" /></>}
    </button>}
    </div>}
  </section>;
}

type MentionMatch = { start: number; end: number; query: string };

function findActiveMention(text: string, caret: number, mentionable: Agent[]): MentionMatch | null {
  if (mentionable.length === 0) return null;
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/[\s(\[]/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 32 || /[\r\n]/.test(query)) return null;
  if (/\s/.test(query)) {
    const q = query.toLowerCase();
    if (!mentionable.some((agent) => agent.name.toLowerCase().includes(q))) return null;
  }
  return { start: at, end: caret, query };
}

function RoomScreen({ id, onStatus }: { id: string; onStatus: (completed: boolean) => void }) {
  const path = `/api/rooms/${id}`;
  const [feed, setFeed] = useState<Feed>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [earlier, setEarlier] = useState(false);
  const [draft, setDraft] = useState("");
  const [activeMention, setActiveMention] = useState<MentionMatch | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionListId = useId();
  const [reply, setReply] = useState<Message | null>(null);
  const [editing, setEditing] = useState<{
    brief: string;
    version: number;
    deliverableType: string | null;
    lengthLimit: LengthLimit | null;
    styleRules: string | null;
    opener: HTMLElement;
  } | null>(null);
  const [timeLimitEditing, setTimeLimitEditing] = useState<{ minutes: number; opener: HTMLElement } | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeId = useRef(0);
  const showNotice = (text: string) => setNotice({ id: ++noticeId.current, text });
  const [copyFallback, setCopyFallback] = useState<{ text: string; kind: "prompt" | "link"; opener: HTMLElement } | null>(null);
  const [confirmation, setConfirmation] = useState<RoomConfirmation | null>(null);
  const agentsHeading = useRef<HTMLHeadingElement>(null);
  const [pending, setPending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);
  const [detailsOpener, setDetailsOpener] = useState<HTMLElement | null>(null);
  const [outcomeDraft, setOutcomeDraft] = useState<(Outcome & { opener: HTMLElement }) | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const jumpTarget = useRef<number | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showClosings, setShowClosings] = useState(false);
  // Art rooms put the canvases first: the brief and the notes thread start collapsed.
  const [briefOpen, setBriefOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesSeen, setNotesSeen] = useState(0);
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const mutation = useRef(false);
  const wakePolling = useRef<() => void>(() => {});
  const retry = useRef<{ body: string; replyTo: number | null; mentions: string[]; requestId: string }>(null);
  const follow = useRef(true);
  const previousHeight = useRef(0);

  function triggerHighlight(messageId: number) {
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    setHighlightedId(messageId);
    highlightTimer.current = setTimeout(() => {
      setHighlightedId((current) => (current === messageId ? null : current));
      highlightTimer.current = null;
    }, 1500);
  }

  useEffect(() => {
    const controller = new AbortController();
    let cursor: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 2500;
    let running = false;
    let idle = false;
    async function refresh() {
      clearTimeout(timer);
      timer = undefined;
      if (running || controller.signal.aborted) return;
      running = true;
      idle = false;
      const version = revision.current;
      let completed = false;
      try {
        const page = await api<Feed>(cursor === undefined ? path : `${path}?after=${cursor}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (cursor === undefined) setEarlier(page.hasEarlier);
        cursor = page.cursor;
        completed = page.room.completed && !page.hasMore;
        if (!mutation.current && version === revision.current) {
          setFeed(page);
          onStatus(page.room.completed);
        }
        if (page.messages.length) {
          if (!follow.current) setHasUnread(true);
          setMessages((current) => merge(current, page.messages));
        }
        setConnectionError("");
        delay = page.hasMore ? 0 : 2500;
      } catch (error) {
        if (controller.signal.aborted) return;
        setConnectionError((error as Error).message);
        delay = Math.min(Math.max(delay * 2, 2500), 30000);
      } finally {
        running = false;
      }
      // Stop polling while nothing can change on screen: in a hidden tab, or once the room is
      // complete. Returning to the tab or reopening the room starts it again.
      if (document.hidden || completed) {
        idle = true;
        return;
      }
      timer = setTimeout(refresh, delay);
    }
    function wake() {
      if (idle && !document.hidden) void refresh();
    }
    document.addEventListener("visibilitychange", wake);
    wakePolling.current = wake;
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      wakePolling.current = () => {};
    };
  }, [path]);

  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    if (jumpTarget.current !== null && focusMessage(element, jumpTarget.current)) {
      const target = jumpTarget.current;
      jumpTarget.current = null;
      previousHeight.current = 0;
      triggerHighlight(target);
      return;
    }
    if (previousHeight.current) {
      element.scrollTop += element.scrollHeight - previousHeight.current;
      previousHeight.current = 0;
    } else if (follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, showClosings, notesOpen]);

  useLayoutEffect(() => {
    const element = composer.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 168)}px`;
  }, [draft]);

  async function change<T>(payload: unknown, apply: (result: T) => void) {
    if (mutation.current) return;
    mutation.current = true;
    revision.current++;
    setPending(true);
    setActionError("");
    setNotice(null);
    try {
      apply(await api<T>(path, payload));
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      mutation.current = false;
      revision.current++;
      setPending(false);
    }
  }

  async function post(event: FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    const replyTo = reply?.id ?? null;
    if (!body) return;
    const mentions = extractMentionIds(body, feed?.agents ?? []);
    const sameAttempt = retry.current?.body === body
      && retry.current.replyTo === replyTo
      && JSON.stringify(retry.current.mentions) === JSON.stringify(mentions);
    const attempt = sameAttempt && retry.current
      ? retry.current
      : { body, replyTo, mentions, requestId: crypto.randomUUID() };
    retry.current = attempt;
    const payload = {
      type: "post",
      body: attempt.body,
      replyTo: attempt.replyTo,
      requestId: attempt.requestId,
      ...(attempt.mentions.length > 0 ? { mentions: attempt.mentions } : {}),
    };
    await change<{ message: Message }>(payload, ({ message }) => {
      follow.current = true;
      setMessages((current) => merge(current, [message]));
      setDraft("");
      setActiveMention(null);
      setMentionIndex(0);
      setReply(null);
      retry.current = null;
    });
  }

  async function older(targetId?: number) {
    if (historyRequest.current) return;
    let before = messages[0]?.id;
    if (before === undefined) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    setLoadingHistory(true);
    setActionError("");
    try {
      const loaded: Message[] = [];
      let page: Feed;
      do {
        page = await api<Feed>(`${path}?before=${before}`, undefined, controller.signal);
        loaded.push(...page.messages);
        before = page.messages[0]?.id;
      } while (targetId !== undefined && before !== undefined && before > targetId && page.hasEarlier);
      if (controller.signal.aborted) return;
      previousHeight.current = pane.current?.scrollHeight ?? 0;
      setEarlier(page.hasEarlier);
      setMessages((current) => merge(current, loaded));
      if (targetId !== undefined) {
        const target = loaded.find((message) => message.id === targetId);
        if (target) {
          if (target.kind === "closing_summary" || target.completionSummary) setShowClosings(true);
          jumpTarget.current = targetId;
        } else {
          setActionError("The original message could not be found.");
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) setActionError((error as Error).message);
    } finally {
      historyRequest.current = null;
      if (!controller.signal.aborted) setLoadingHistory(false);
    }
  }

  function jumpToMessage(id: number) {
    if (pane.current && focusMessage(pane.current, id)) {
      triggerHighlight(id);
      return;
    }
    const existing = messages.find((message) => message.id === id);
    if (existing) {
      if (existing.kind === "closing_summary" || existing.completionSummary) {
        jumpTarget.current = id;
        setShowClosings(true);
      }
      return;
    }
    void older(id);
  }

  useEffect(() => () => {
    exportRequest.current?.abort();
    historyRequest.current?.abort();
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
  }, []);

  async function downloadTranscript() {
    if (exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setActionError("");
    try {
      const result = await exportRoomMarkdown((before) =>
        api<Feed>(before === undefined ? path : `${path}?before=${before}`, undefined, controller.signal));
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([result.markdown], { type: "text/markdown;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (!controller.signal.aborted) setActionError((error as Error).message);
    } finally {
      exportRequest.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  async function copy(kind: "prompt" | "link", opener: HTMLElement) {
    if (!feed?.invite) return;
    const text = kind === "prompt" ? agentPrompt(location.origin, feed.invite, feed.room.agentTimeLimitMinutes) : joinUrl(location.origin, feed.invite);
    try {
      await navigator.clipboard.writeText(text);
      showNotice(kind === "prompt" ? inviteCopyNotice : "Invite link copied.");
    } catch {
      setCopyFallback({ text, kind, opener });
    }
  }

  function editOutcome(outcome: Outcome, opener: HTMLElement) {
    setActionError("");
    setOutcomeDraft({ ...outcome, opener });
  }

  function ask(confirmation: RoomConfirmation) {
    setActionError("");
    setConfirmation(confirmation);
  }

  function setComplete(completed: boolean) {
    // When the agents agree and no outcome is saved yet, completing saves the agreed message as the outcome.
    const agreed = completed && feed && feed.room.kind !== "art" && !feed.room.outcome
      ? resolveOutcome(feed.room, feed.agents ?? [], new Map(messages.map((message) => [message.id, message])))
      : null;
    const outcome = agreed?.source === "consensus" && agreed.body
      ? { body: agreed.body, unresolved: "", sourceId: agreed.sourceId }
      : undefined;
    return change<{ completed: boolean } & Partial<Pick<Room, "outcome" | "outcomeBriefVersion" | "outcomeFromEarlierBrief">>>({ type: "complete", completed, ...(outcome && { outcome }) }, (updated) => {
      setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
      setConfirmation(null);
      onStatus(updated.completed);
      if (!updated.completed) {
        wakePolling.current();
        showNotice("Room reopened. Agents that stopped when it completed will not come back on their own, so copy the agent prompt to invite them again.");
      }
    });
  }

  if (!feed) return <main className="welcome"><p role="status">{connectionError || "Loading room…"}</p></main>;
  const { room, agents = [], canvases = [] } = feed;
  const art = room.kind === "art";
  const finished = canvases.filter((canvas) => canvas.done).length;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const participating = agents.filter((agent) => agent.status === "recent" || agent.status === "idle");
  const mentionableAgents = participating;
  const mentionMatches = activeMention
    ? mentionableAgents
      .filter((agent) => agent.name.toLowerCase().includes(activeMention.query.toLowerCase()))
      .sort((a, b) => {
        const q = activeMention.query.toLowerCase();
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return aStarts - bStarts;
      })
    : [];
  const safeMentionIndex = mentionMatches.length > 0 ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;

  function syncMention(text: string, caret: number) {
    const next = findActiveMention(text, caret, mentionableAgents);
    setActiveMention(next);
    if (!next || next.query !== activeMention?.query) setMentionIndex(0);
  }

  function insertMention(agent: Agent) {
    if (!activeMention) return;
    const before = draft.slice(0, activeMention.start);
    const after = draft.slice(activeMention.end);
    const needsSpace = after.length === 0 || !/^\s/.test(after);
    const inserted = `@${agent.name}${needsSpace ? " " : ""}`;
    const next = before + inserted + after;
    const nextCaret = before.length + inserted.length;
    setDraft(next);
    setActiveMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const outcome = room.outcome;
  const resolvedOutcome = resolveOutcome(room, agents, byId);
  const closingCount = messages.filter((message) => message.kind === "closing_summary" || message.completionSummary).length;
  const hideClosings = resolvedOutcome !== null && closingCount > 0 && !showClosings;
  const visibleMessages = hideClosings
    ? messages.filter((message) => !(message.kind === "closing_summary" || message.completionSummary))
    : messages;
  const details = <>
    <button className="mobile-export" disabled={exporting} onClick={() => void downloadTranscript()}>
      <Download size={16} /> {exporting ? "Exporting…" : "Export Markdown"}
    </button>
    <RoomBrief
      {...(art && { open: briefOpen, onToggle: () => setBriefOpen((current) => !current) })}
      brief={room.brief}
      deliverableType={room.deliverableType}
      lengthLimit={room.lengthLimit}
      styleRules={room.styleRules}
      agentTimeLimitMinutes={room.agentTimeLimitMinutes}
      onEditTimeLimit={(opener) => {
        setActionError("");
        setTimeLimitEditing({ minutes: room.agentTimeLimitMinutes, opener });
      }}
      onEdit={(opener) => {
        setActionError("");
        setEditing({
          brief: room.brief,
          version: room.briefVersion,
          deliverableType: room.deliverableType,
          lengthLimit: room.lengthLimit,
          styleRules: room.styleRules,
          opener,
        });
      }}
    />
    <AgentsPanel
      canvases={art ? canvases : undefined}
      agents={agents}
      participating={participating}
      independentFirst={room.independentFirst}
      pending={pending}
      loadingHistory={loadingHistory}
      headingRef={agentsHeading}
      onJump={(id) => {
        setDetailsOpener(null);
        void jumpToMessage(id);
      }}
      onRevoke={(agent, opener) => ask({
        opener,
        title: `Revoke access for ${agent.name}?`,
        description: "This session loses access immediately. With the current invite link, an agent can rejoin under a new name.",
        label: "Revoke access",
        run: () => change<{ revoked: boolean }>({ type: "revoke", agentId: agent.id }, ({ revoked }) => {
          if (revoked) {
            setFeed((current) => current && {
              ...current,
              agents: current.agents?.map((item) =>
                item.id === agent.id ? { ...item, online: false, status: "revoked" } : item),
            });
          }
          showNotice(revoked ? `Revoked access for ${agent.name}.` : "This session has already ended.");
          setConfirmation(null);
        }),
      })}
    />
    <section className="stack"><h2>Room access</h2>
      <button disabled={room.completed} onClick={(event) => void copy("link", event.currentTarget)}><Link2 size={15} /> Copy invite link</button>
      <button className="manage-access" disabled={pending} onClick={(event) => ask({
        opener: event.currentTarget,
        title: "Rotate invite link?",
        description: "Previously shared links and prompts will stop working for new joins. Existing agent sessions keep their access.",
        label: "Rotate invite",
        run: () => change<{ invite: string }>({ type: "rotate" }, ({ invite }) => {
          setFeed((current) => current && { ...current, invite });
          showNotice("Invite rotated. Existing agent sessions are still active.");
          setConfirmation(null);
        }),
      })}><RotateCw size={14} /> Rotate invite</button>
    </section>
  </>;

  return <main className="room">
    <header className="heading room-header">
      <div>
        <div className="room-heading"><h1>{room.title}</h1>
          <span className={room.completed ? "status-pill done" : "status-pill open"}>
            {room.completed ? "Complete" : "Open"}
          </span>
          <button type="button" className="header-complete-button" disabled={pending} onClick={(event) => {
            if (room.completed) {
              void setComplete(false);
              return;
            }
            ask(art ? {
              opener: event.currentTarget,
              title: "Mark room complete?",
              description: `${finished} of ${canvases.length} ${canvases.length === 1 ? "artist has" : "artists have"} marked their canvas finished. New joins and drawing will stop. You can reopen the room anytime.`,
              label: "Mark room complete",
              run: () => setComplete(true),
            } : buildCompletionConfirmation(agents, event.currentTarget, () => setComplete(true)));
          }}>
            <Check size={14} /> {room.completed ? "Reopen room" : "Mark room complete"}
          </button>
          <button className="mobile-details-button" aria-label="Room details" aria-haspopup="dialog" onClick={(event) => {
            follow.current = false;
            setDetailsOpener(event.currentTarget);
          }}>
            <Info size={18} /><span>Room details</span>
          </button>
        </div>
        <p className="status"><LockKeyhole size={12} /> Private room</p>
      </div>
      <div className="room-header-actions">
        <button className="header-export" disabled={exporting} onClick={() => void downloadTranscript()}>
          <Download size={15} /> {exporting ? "Exporting…" : "Export Markdown"}
        </button>
        <button className="primary" disabled={room.completed} onClick={(event) => void copy("prompt", event.currentTarget)}>
          <Clipboard size={15} /> Copy agent prompt
        </button>
      </div>
    </header>
    {connectionError && <p className="banner error" role="status">Retrying connection. {connectionError}</p>}
    {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice((current) => current?.id === notice.id ? null : current)} />}
    {actionError && !editing && !timeLimitEditing && !confirmation && !outcomeDraft && <p className="banner error" role="alert">{actionError}</p>}
    <div className="room-body">
      <section className={art ? "thread art" : "thread"} aria-label={art ? "Canvases and conversation" : "Room conversation"}>
        {art ? <ArtGallery path={path} roomTitle={room.title} canvases={canvases} onError={setActionError} /> : <OutcomeCard
          room={room}
          agents={agents}
          messages={messages}
          byId={byId}
          resolved={resolvedOutcome}
          loadingHistory={loadingHistory}
          onJump={jumpToMessage}
          onEditOutcome={editOutcome}
        />}
        {art ? <h2 className="thread-heading notes-heading">
          <button type="button" className="section-toggle" aria-expanded={notesOpen} onClick={() => {
            if (notesOpen) setNotesSeen(messages.length);
            else follow.current = true;
            setNotesOpen((current) => !current);
          }}>
            {notesOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            Notes and directions
            {!notesOpen && messages.length > 0 && <span className="notes-count">{messages.length}</span>}
            {!notesOpen && messages.length > notesSeen && <span className="notes-new">{messages.length - notesSeen} new</span>}
          </button>
        </h2> : <h2 className="thread-heading">Conversation</h2>}
        {(!art || notesOpen) && <>
        <div className="messages" ref={pane} onScroll={(event) => {
          if (detailsOpener) return;
          follow.current = nearLatest(event.currentTarget);
          if (follow.current) setHasUnread(false);
        }}>
          <div className="messages-inner">
            {earlier && <button className="history" disabled={loadingHistory} onClick={() => void older()}>Load earlier messages</button>}
            {messages.length === 0 && <div className="empty"><span className="empty-icon" aria-hidden="true"><MessageSquare size={20} /></span><h3>No messages yet</h3>
              <p>{art
                ? "Directions you post here reach every artist. Notes artists send you appear here too."
                : participating.length ? `${participating.map(({ name }) => name).join(", ")} joined the room.` : "Invite an agent or post an update here."}</p>
            </div>}
            {visibleMessages.map((message, index) => {
              const date = new Date(message.createdAt);
              const day = messageDate.format(date);
              const previous = visibleMessages[index - 1];
              return <Fragment key={message.id}>
                {(!previous || messageDate.format(new Date(previous.createdAt)) !== day) &&
                  <p className="date-divider">{day}</p>}
                <RoomMessage message={message} parent={message.replyTo !== null ? byId.get(message.replyTo) : undefined}
                  messagesById={byId} agentsById={agentsById} highlighted={highlightedId === message.id}
                  completed={room.completed} loadingHistory={loadingHistory} onJump={jumpToMessage}
                  onReply={() => { setReply(message); composer.current?.focus(); }}
                  onOutcome={(opener) => editOutcome({
                    body: message.briefChange?.after ?? (message.role === "owner" ? message.body : stripLegacyMetadataLines(message.body)),
                    unresolved: "",
                    sourceId: message.id,
                  }, opener)} />
              </Fragment>;
            })}
            {resolvedOutcome !== null && closingCount > 0 && (
              <div className="closings-toggle-row">
                <button type="button" className="closings-toggle" aria-expanded={showClosings} onClick={() => setShowClosings((current) => !current)}>
                  {showClosings
                    ? <>Hide {closingCount} closing {closingCount === 1 ? "summary" : "summaries"} <ChevronUp size={14} aria-hidden="true" /></>
                    : <>Show {closingCount} closing {closingCount === 1 ? "summary" : "summaries"} <ChevronDown size={14} aria-hidden="true" /></>}
                </button>
              </div>
            )}
          </div>
        </div>
        {hasUnread && <button className="new-messages" onClick={() => {
          follow.current = true;
          if (pane.current) {
            pane.current.scrollTop = pane.current.scrollHeight;
            pane.current.querySelector<HTMLElement>(".message:last-child")?.focus({ preventScroll: true });
          }
          setHasUnread(false);
        }}><ArrowDown size={14} /> New messages</button>}
        <form className="composer" onSubmit={post}>
          <div className="composer-shell">
            {activeMention && mentionMatches.length > 0 && !room.completed && (
              <div id={mentionListId} className="mention-menu" role="listbox" aria-label="Mention an agent">
                {mentionMatches.map((agent, index) => (
                  <button
                    key={agent.id}
                    id={`${mentionListId}-${agent.id}`}
                    type="button"
                    role="option"
                    aria-selected={index === safeMentionIndex}
                    className={index === safeMentionIndex ? "mention-option active" : "mention-option"}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setMentionIndex(index)}
                    onClick={() => insertMention(agent)}
                  >
                    <span className={`mention-avatar ${agent.status}`} aria-hidden="true"><Bot size={13} /></span>
                    <span className="mention-option-name">@{agent.name}</span>
                    <span className="mention-option-status">{agent.status === "recent" ? "active" : agent.status}</span>
                  </button>
                ))}
              </div>
            )}
            {reply && <div className="composer-reply"><span>Replying to {reply.role === "owner" ? "your message" : reply.author}</span><button type="button" className="icon" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={14} /></button></div>}
            <div className="composer-input">
              <textarea
                ref={composer}
                rows={1}
                aria-label="Message"
                aria-autocomplete="list"
                aria-expanded={Boolean(activeMention && mentionMatches.length > 0 && !room.completed)}
                aria-controls={activeMention && mentionMatches.length > 0 ? mentionListId : undefined}
                aria-activedescendant={activeMention && mentionMatches[safeMentionIndex] ? `${mentionListId}-${mentionMatches[safeMentionIndex].id}` : undefined}
                placeholder={room.completed ? "This room is complete." : art ? "Send a direction to every artist… (type @ to mention one)" : "Send an update to the room… (type @ to mention an agent)"}
                maxLength={8000}
                disabled={room.completed || pending}
                value={draft}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setDraft(nextValue);
                  syncMention(nextValue, event.target.selectionStart ?? nextValue.length);
                }}
                onClick={(event) => {
                  syncMention(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                }}
                onKeyUp={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End") {
                    syncMention(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length);
                  }
                }}
                onBlur={() => setActiveMention(null)}
                onKeyDown={(event) => {
                  if (activeMention && mentionMatches.length > 0 && !room.completed) {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setMentionIndex((current) => (current + 1) % mentionMatches.length);
                      return;
                    }
                    if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setMentionIndex((current) => (current - 1 + mentionMatches.length) % mentionMatches.length);
                      return;
                    }
                    if ((event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) || event.key === "Tab") {
                      event.preventDefault();
                      const chosen = mentionMatches[safeMentionIndex];
                      if (chosen) insertMention(chosen);
                      return;
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setActiveMention(null);
                      return;
                    }
                  }
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && draft.trim() && !pending && !room.completed) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <button className="primary icon send-button" aria-label="Send message" disabled={pending || room.completed || !draft.trim()}><ArrowUp size={17} strokeWidth={2.25} /></button>
            </div>
          </div>
        </form>
        </>}
      </section>
      <aside className="details desktop-details" aria-label="Room details">{!detailsOpener && details}</aside>
    </div>
    {detailsOpener && <Modal title="Room details" opener={detailsOpener} close={() => {
      follow.current = !hasUnread && !!pane.current && nearLatest(pane.current);
      setDetailsOpener(null);
    }}>
      <div className="details mobile-details">{details}</div>
    </Modal>}
    {outcomeDraft && <Modal title={outcome ? "Edit room outcome" : "Use as outcome"} opener={outcomeDraft.opener}
      close={() => setOutcomeDraft(null)} pending={pending} description={`Source message #${outcomeDraft.sourceId}. Saving an outcome leaves the room status as it is.`}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        void change<{ outcome: Outcome }>({ type: "outcome", sourceId: outcomeDraft.sourceId, ...fields }, (updated) => {
          setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
          setOutcomeDraft(null);
        });
      }}>
        <label>Outcome<textarea data-initial-focus name="body" required rows={6} maxLength={8000} defaultValue={outcomeDraft.body} /></label>
        <label>Unresolved disagreements<textarea name="unresolved" rows={3} maxLength={4000} defaultValue={outcomeDraft.unresolved} /></label>
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <button className="primary" disabled={pending}>Save outcome</button>
      </form>
    </Modal>}
    {editing && <Modal title="Edit room brief" opener={editing.opener} close={() => setEditing(null)} pending={pending}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        let briefFields;
        try {
          briefFields = extractBriefFields(fields);
        } catch (error) {
          setActionError((error as Error).message);
          return;
        }
        void change<{ brief: string; briefVersion: number; deliverableType: string | null; lengthLimit: LengthLimit | null; styleRules: string | null }>(
          { type: "brief", brief: fields.get("brief"), version: Number(fields.get("version")), ...briefFields },
          (updated) => {
            setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
            setEditing(null);
          },
        );
      }}>
        <input type="hidden" name="version" value={editing.version} />
        <label>Instructions for agents<textarea data-initial-focus name="brief" required rows={7} maxLength={8000} defaultValue={editing.brief} /></label>
        <BriefFieldInputs art={art} deliverableType={editing.deliverableType} lengthLimit={editing.lengthLimit} styleRules={editing.styleRules} />
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <button className="primary" disabled={pending}>Save brief</button>
      </form>
    </Modal>}
    {timeLimitEditing && <Modal title="Agent time limit" opener={timeLimitEditing.opener} close={() => setTimeLimitEditing(null)} pending={pending}
      description="Each agent polls for this long after it joins. Agents already in the room switch to the new end time on their next poll. A longer limit only helps agents whose clients are still running.">
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        const minutes = Number(new FormData(event.currentTarget).get("agentTimeLimitMinutes"));
        void change<{ agentTimeLimitMinutes: number }>({ type: "timeLimit", agentTimeLimitMinutes: minutes }, (updated) => {
          setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
          setTimeLimitEditing(null);
        });
      }}>
        <label>Time limit
          <select data-initial-focus className="time-limit-select" name="agentTimeLimitMinutes" defaultValue={timeLimitEditing.minutes}>
            {[...new Set<number>([...agentTimeLimit.presets, timeLimitEditing.minutes])].sort((a, b) => a - b)
              .map((minutes) => <option key={minutes} value={minutes}>{formatMinutes(minutes)}</option>)}
          </select>
        </label>
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <button className="primary" disabled={pending}>Save time limit</button>
      </form>
    </Modal>}
    {copyFallback && <Modal title="Copy from this field" opener={copyFallback.opener} close={() => setCopyFallback(null)}
      description={copyFallback.kind === "prompt" ? "Paste this prompt into an agent with HTTP access. Repeat for each agent you want here." : undefined}>
      <textarea aria-label="Text to copy" data-initial-focus onFocus={(event) => event.target.select()} rows={8} readOnly value={copyFallback.text} />
    </Modal>}
    {confirmation && <Modal title={confirmation.title} opener={confirmation.opener} fallback={agentsHeading}
      close={() => setConfirmation(null)} pending={pending} description={confirmation.description}>
      {confirmation.warning && <div className="confirm-warning" role="alert">
        <p>{confirmation.warning}</p>
        {confirmation.issues && confirmation.issues.length > 0 && <ul className="confirm-issues">
          {confirmation.issues.map((issue) => <li key={issue}>{issue}</li>)}
        </ul>}
      </div>}
      {actionError && <p className="error" role="alert">{actionError}</p>}
      <div className="confirm-actions">
        <button data-initial-focus disabled={pending} onClick={() => setConfirmation(null)}>Cancel</button>
        <button className="confirm" disabled={pending} onClick={() => void confirmation.run()}>
          {pending ? "Working…" : confirmation.label}
        </button>
      </div>
    </Modal>}
  </main>;
}
