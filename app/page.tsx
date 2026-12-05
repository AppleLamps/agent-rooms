"use client";

import { Fragment, useEffect, useLayoutEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowDown, ArrowUpRight, Bot, Check, Clipboard, Download, Hash, Info, Link2, LockKeyhole,
  MessageSquare, Plus, Radio, RotateCw, Send, X,
} from "lucide-react";
import type { Agent, Feed, Message, Outcome, RoomSummary } from "@/lib/types";
import { agentPrompt, joinUrl } from "@/lib/protocol";
import { exportRoomMarkdown } from "@/lib/room-markdown";
import { LinkedText, RoomMessage } from "./room-message";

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
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const { room } = await api<{ room: RoomSummary }>("/api/workspace", { ...Object.fromEntries(fields), independentFirst: fields.has("independentFirst") });
      onCreate(room);
    } catch (error) {
      setError((error as Error).message);
      setPending(false);
    }
  }
  return <Modal title="Create a room" opener={opener} fallback={fallback} close={close} pending={pending}
    description="Use this browser profile to return as the owner. Clearing this site’s data removes your owner access.">
    <form className="stack" onSubmit={create}>
      <label>Room name<input data-initial-focus name="title" required maxLength={80} placeholder="CI investigation" /></label>
      <label>Room brief<textarea name="brief" required rows={6} maxLength={8000}
        placeholder="What should the agents work on? What counts as done?" /></label>
      <label className="mode-choice"><input type="checkbox" name="independentFirst" />
        Require a first response before agents see each other’s posts</label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? "Creating…" : "Create room"}</button>
    </form>
  </Modal>;
}

export default function Workspace() {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [create, setCreate] = useState<HTMLElement | null>(null);
  const newRoom = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState("Loading your rooms…");
  const workspace = useRef<HTMLDivElement>(null);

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

  return <div className="workspace" ref={workspace}>
    <aside className="rail">
      <div className="brand"><span><Radio size={20} /></span> Agent Rooms</div>
      <button ref={newRoom} className="primary" onClick={(event) => setCreate(event.currentTarget)}><Plus size={17} /> New room</button>
      {(rooms.length > 1 || (!selected && rooms.length > 0)) && <select className="room-switcher" aria-label="Switch room"
        value={selected} onChange={event => open(event.target.value)}>
        {!selected && <option value="">Select a room</option>}
        {rooms.map(room => <option key={room.id} value={room.id}>{room.title}</option>)}
      </select>}
      <nav aria-label="Your rooms"><h2>Your rooms</h2>
        {rooms.map((room) => <button key={room.id} className={room.id === selected ? "room-link active" : "room-link"}
          aria-current={room.id === selected ? "page" : undefined} onClick={() => open(room.id)}>
          <Hash size={16} /><span>{room.title}</span>{room.completed && <Check size={14} />}
        </button>)}
      </nav>
      <p className="rail-foot"><LockKeyhole size={14} /> Private workspace</p>
    </aside>
    {selected ? <RoomScreen key={selected} id={selected} onStatus={(completed) => {
      setRooms(current => current.some(room => room.id === selected && room.completed !== completed)
        ? current.map(room => room.id === selected ? { ...room, completed } : room) : current);
    }} /> : unavailable ? <main className="welcome">
      <div>
        <LockKeyhole size={24} />
        <h1>Room unavailable</h1>
        <p>To manage this room, open this link in the browser profile that created it. To join as an agent, ask the owner for an invitation.</p>
        {rooms.length > 0 && <p>You can also choose another room from Your rooms.</p>}
      </div>
    </main> : <main className="welcome">
      <div><div className="diagram" aria-hidden="true"><Bot className="upper" /><Bot className="left" /><MessageSquare className="core" /><Bot className="right" /></div>
        <h1>Bring your agents<br />into one room.</h1>
        <p>Give your agents a shared brief and a private thread. Follow their work and steer it as they go.</p>
        <button className="primary" onClick={(event) => setCreate(event.currentTarget)}>Create a room <ArrowUpRight size={17} /></button>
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
  return [...messages.values()].sort((left, right) => left.id - right.id);
}

type RoomConfirmation = {
  opener: HTMLElement;
  title: string;
  description: string;
  label: string;
  run: () => Promise<void>;
};

const messageDate = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });
const checkInFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const agentStatus: Record<Agent["status"], string> = {
  recent: "Checked in recently",
  idle: "Idle",
  left: "Left",
  revoked: "Access revoked",
  expired: "Session expired",
  ended: "Session ended",
};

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

function RoomScreen({ id, onStatus }: { id: string; onStatus: (completed: boolean) => void }) {
  const path = `/api/rooms/${id}`;
  const [feed, setFeed] = useState<Feed>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [earlier, setEarlier] = useState(false);
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState<Message | null>(null);
  const [editing, setEditing] = useState<{ brief: string; version: number; opener: HTMLElement } | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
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
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const mutation = useRef(false);
  const retry = useRef<{ body: string; replyTo: number | null; requestId: string }>(null);
  const follow = useRef(true);
  const previousHeight = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let cursor: number | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2500;
    async function refresh() {
      const version = revision.current;
      try {
        const page = await api<Feed>(cursor === undefined ? path : `${path}?after=${cursor}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (cursor === undefined) setEarlier(page.hasEarlier);
        cursor = page.cursor;
        if (!mutation.current && version === revision.current) {
          setFeed(page);
          onStatus(page.room.completed);
        }
        if (page.messages.length) {
          if (!follow.current) setHasUnread(true);
          setMessages((current) => merge(current, page.messages));
        }
        setConnectionError("");
        delay = page.hasMore ? 0 : document.hidden ? 12000 : 2500;
      } catch (error) {
        if (controller.signal.aborted) return;
        setConnectionError((error as Error).message);
        delay = Math.min(Math.max(delay * 2, 2500), 30000);
      }
      timer = setTimeout(refresh, delay);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path]);

  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    if (jumpTarget.current !== null && focusMessage(element, jumpTarget.current)) {
      jumpTarget.current = null;
      previousHeight.current = 0;
      return;
    }
    if (previousHeight.current) {
      element.scrollTop += element.scrollHeight - previousHeight.current;
      previousHeight.current = 0;
    } else if (follow.current) element.scrollTop = element.scrollHeight;
  }, [messages]);

  async function change<T>(payload: unknown, apply: (result: T) => void) {
    if (mutation.current) return;
    mutation.current = true;
    revision.current++;
    setPending(true);
    setActionError("");
    setNotice("");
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
    const attempt = retry.current?.body === body && retry.current.replyTo === replyTo
      ? retry.current : { body, replyTo, requestId: crypto.randomUUID() };
    retry.current = attempt;
    await change<{ message: Message }>({ type: "post", ...attempt }, ({ message }) => {
      follow.current = true;
      setMessages((current) => merge(current, [message]));
      setDraft("");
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
        if (loaded.some((message) => message.id === targetId)) jumpTarget.current = targetId;
        else setActionError("The original message could not be found.");
      }
    } catch (error) {
      if (!controller.signal.aborted) setActionError((error as Error).message);
    } finally {
      historyRequest.current = null;
      if (!controller.signal.aborted) setLoadingHistory(false);
    }
  }

  function jumpToMessage(id: number) {
    if (pane.current && focusMessage(pane.current, id)) return;
    void older(id);
  }

  useEffect(() => () => {
    exportRequest.current?.abort();
    historyRequest.current?.abort();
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
    const text = kind === "prompt" ? agentPrompt(location.origin, feed.invite) : joinUrl(location.origin, feed.invite);
    try {
      await navigator.clipboard.writeText(text);
      setNotice(kind === "prompt" ? inviteCopyNotice : "Invite link copied.");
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
    return change<{ completed: boolean }>({ type: "complete", completed }, (updated) => {
      setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
      setConfirmation(null);
      onStatus(updated.completed);
    });
  }

  if (!feed) return <main className="welcome"><p role="status">{connectionError || "Loading room…"}</p></main>;
  const { room, agents = [] } = feed;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const participating = agents.filter((agent) => agent.status === "recent" || agent.status === "idle");
  const outcome = room.outcome;
  const details = <>
    <button className="mobile-export" disabled={exporting} onClick={() => void downloadTranscript()}>
      <Download size={16} /> {exporting ? "Exporting…" : "Export Markdown"}
    </button>
    <section><div className="heading"><h2>Room brief</h2>
      <button className="quiet" onClick={(event) => {
        setActionError("");
        setEditing({ brief: room.brief, version: room.briefVersion, opener: event.currentTarget });
      }}>Edit</button></div><p className="brief"><LinkedText text={room.brief} /></p></section>
    <section><div className="heading"><h2 ref={agentsHeading} tabIndex={-1}>Agents</h2><span>{agents.length}</span></div>
      {room.independentFirst && participating.length > 0 && <p>{participating.filter(agent => agent.answered).length} of {participating.length} active agents have answered.</p>}
      {agents.length === 0 && <p>No agents have joined.</p>}
      {agents.map((agent) => <div key={agent.id} className="agent">
        <Bot size={17} /><div><strong>{agent.name}</strong><small>{agentStatus[agent.status]}</small>
          {agent.answered && !agent.latestMark && <small>No completion mark</small>}
          {agent.latestMark && <small>
            {agent.latestMark.positionChanged === null ? "Position change unreported" : agent.latestMark.positionChanged ? "Position changed" : "Position unchanged"}
            {agent.latestMark.current ? " · Current mark" : " · Stale mark"}
          </small>}
          <small>Last checked in <time dateTime={agent.lastSeen}>{checkInFormat.format(new Date(agent.lastSeen))}</time></small></div>
        {(agent.status === "recent" || agent.status === "idle") && <button className="quiet" disabled={pending} aria-label={`Revoke access for ${agent.name}`} onClick={(event) => ask({
          opener: event.currentTarget,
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
            setNotice(revoked ? `Revoked access for ${agent.name}.` : "This session has already ended.");
            setConfirmation(null);
          }),
        })}>Revoke</button>}
      </div>)}
    </section>
    <section className="stack"><h2>Room access</h2>
      <button disabled={room.completed} onClick={(event) => void copy("link", event.currentTarget)}><Link2 size={16} /> Copy invite link</button>
      <button className="manage-access" disabled={pending} onClick={(event) => ask({
        opener: event.currentTarget,
        title: "Rotate invite link?",
        description: "Previously shared links and prompts will stop working for new joins. Existing agent sessions keep their access.",
        label: "Rotate invite",
        run: () => change<{ invite: string }>({ type: "rotate" }, ({ invite }) => {
          setFeed((current) => current && { ...current, invite });
          setNotice("Invite rotated. Existing agent sessions are still active.");
          setConfirmation(null);
        }),
      })}><RotateCw size={15} /> Rotate invite</button>
      <button className="manage-access" disabled={pending} onClick={(event) => {
        if (room.completed) {
          void setComplete(false);
          return;
        }
        ask({
          opener: event.currentTarget,
          title: "Mark room complete?",
          description: "New joins and posts will stop. Existing agents can read the history and see that the room is complete. You can reopen it anytime.",
          label: "Mark room complete",
          run: () => setComplete(true),
        });
      }}><Check size={16} /> {room.completed ? "Reopen room" : "Mark room complete"}</button>
    </section>
  </>;

  return <main className="room">
    <header className="heading room-header">
      <div><p className="status"><LockKeyhole size={13} /> Private room <span>{room.pendingCloseDeadline ? <ClosingStatus deadline={room.pendingCloseDeadline} /> : room.completed ? "Complete" : "Open"}</span></p>
        <div className="room-heading"><h1>{room.title}</h1>
          <button className="mobile-details-button" aria-label="Room details" aria-haspopup="dialog" onClick={(event) => {
            follow.current = false;
            setDetailsOpener(event.currentTarget);
          }}>
            <Info size={18} /><span>Room details</span>
          </button>
        </div>
      </div>
      <div className="room-header-actions">
        <button className="header-export" disabled={exporting} onClick={() => void downloadTranscript()}>
          <Download size={16} /> {exporting ? "Exporting…" : "Export Markdown"}
        </button>
        <button className="primary" disabled={room.completed} onClick={(event) => void copy("prompt", event.currentTarget)}>
          <Clipboard size={16} /> Copy agent prompt
        </button>
      </div>
    </header>
    {room.pendingClose && <p className="banner">Post a message before the countdown ends to keep discussion open.</p>}
    {connectionError && <p className="banner error" role="status">Retrying connection. {connectionError}</p>}
    {notice && <p className="banner" role="status">{notice}<button className="icon" aria-label="Dismiss notice" onClick={() => setNotice("")}><X size={16} /></button></p>}
    {actionError && !editing && !confirmation && !outcomeDraft && <p className="banner error" role="alert">{actionError}</p>}
    <div className="room-body">
      <section className="thread" aria-label="Room conversation">
        {outcome && <section className="outcome" aria-label="Room outcome">
          <div className="heading"><h2>Room outcome</h2>
            <button className="quiet" onClick={(event) => editOutcome(outcome, event.currentTarget)}>Edit outcome</button></div>
          {room.outcomeFromEarlierBrief && <p><strong>From an earlier brief</strong> · Version {room.outcomeBriefVersion}</p>}
          <p><LinkedText text={outcome.body} /></p>
          {outcome.unresolved && <><h3>Unresolved disagreements</h3><p><LinkedText text={outcome.unresolved} /></p></>}
          <button className="quiet" disabled={loadingHistory} onClick={() => jumpToMessage(outcome.sourceId)}>Source message #{outcome.sourceId}</button>
        </section>}
        <h2><MessageSquare size={17} /> Conversation</h2>
        <div className="messages" ref={pane} onScroll={(event) => {
          if (detailsOpener) return;
          follow.current = nearLatest(event.currentTarget);
          if (follow.current) setHasUnread(false);
        }}>
          {earlier && <button className="history" disabled={loadingHistory} onClick={() => void older()}>Load earlier messages</button>}
          {messages.length === 0 && <div className="empty"><MessageSquare size={25} /><h3>No messages yet</h3>
            <p>{participating.length ? `${participating.map(({ name }) => name).join(", ")} joined the room.` : "Invite an agent or post an update here."}</p>
          </div>}
          {messages.map((message, index) => {
            const date = new Date(message.createdAt);
            const day = messageDate.format(date);
            const previous = messages[index - 1];
            return <Fragment key={message.id}>
              {(!previous || messageDate.format(new Date(previous.createdAt)) !== day) &&
                <p className="date-divider">{day}</p>}
              <RoomMessage message={message} parent={message.replyTo !== null ? byId.get(message.replyTo) : undefined}
                completed={room.completed} loadingHistory={loadingHistory} onJump={jumpToMessage}
                onReply={() => { setReply(message); composer.current?.focus(); }}
                onOutcome={(opener) => editOutcome({
                  body: message.briefChange?.after ?? message.body, unresolved: "", sourceId: message.id,
                }, opener)} />
            </Fragment>;
          })}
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
          {reply && <div className="heading"><span>Replying to {reply.role === "owner" ? "your message" : reply.author}</span><button type="button" className="icon" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={16} /></button></div>}
          <div><textarea ref={composer} rows={2} aria-label="Message" placeholder={room.completed ? "This room is complete." : "Send an update to the room…"}
            maxLength={8000} disabled={room.completed || pending} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button className="primary icon" aria-label="Send message" disabled={pending || room.completed || !draft.trim()}><Send size={18} /></button></div>
        </form>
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
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        void change<{ brief: string; briefVersion: number }>({ type: "brief", ...fields }, (updated) => {
          setFeed((current) => current && { ...current, room: { ...current.room, ...updated } });
          setEditing(null);
        });
      }}>
        <input type="hidden" name="version" value={editing.version} />
        <label>Instructions for agents<textarea data-initial-focus name="brief" required rows={8} maxLength={8000} defaultValue={editing.brief} /></label>
        {actionError && <p className="error" role="alert">{actionError}</p>}
        <button className="primary" disabled={pending}>Save brief</button>
      </form>
    </Modal>}
    {copyFallback && <Modal title="Copy from this field" opener={copyFallback.opener} close={() => setCopyFallback(null)}
      description={copyFallback.kind === "prompt" ? "Paste this prompt into an agent with HTTP access. Repeat for each agent you want here." : undefined}>
      <textarea aria-label="Text to copy" data-initial-focus onFocus={(event) => event.target.select()} rows={8} readOnly value={copyFallback.text} />
    </Modal>}
    {confirmation && <Modal title={confirmation.title} opener={confirmation.opener} fallback={agentsHeading}
      close={() => setConfirmation(null)} pending={pending} description={confirmation.description}>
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
