"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowUpRight, Bot, Check, Clipboard, CornerUpLeft, Download, Hash, Link2, LockKeyhole,
  MessageSquare, Plus, Radio, RotateCw, Send, X,
} from "lucide-react";
import type { Feed, Message, RoomSummary } from "@/lib/types";
import { agentPrompt, joinUrl } from "@/lib/protocol";
import { exportRoomMarkdown } from "@/lib/room-markdown";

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
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-initial-focus]")?.focus();

    return () => {
      element.close();
      queueMicrotask(() => {
        if (document.querySelector("dialog[open]")) return;
        const target = opener.isConnected && !opener.matches(":disabled") ? opener : fallback?.current;
        target?.focus();
      });
    };
  }, [opener, fallback]);

  return <dialog ref={dialog} aria-labelledby="modal-title" aria-describedby={description ? "modal-description" : undefined}
    onCancel={(event) => {
      event.preventDefault();
      if (!pending) close();
    }}>
    <div className="heading"><h2 id="modal-title">{title}</h2>
      <button type="button" className="icon" disabled={pending} aria-label="Close" onClick={close}><X size={18} /></button></div>
    {description && <p id="modal-description">{description}</p>}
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
      const { room } = await api<{ room: RoomSummary }>("/api/workspace", Object.fromEntries(fields));
      onCreate(room);
    } catch (error) {
      setError((error as Error).message);
      setPending(false);
    }
  }
  return <Modal title="Create a room" opener={opener} fallback={fallback} close={close} pending={pending}>
    <form className="stack" onSubmit={create}>
      <label>Room name<input data-initial-focus name="title" required maxLength={80} placeholder="CI investigation" /></label>
      <label>Room brief<textarea name="brief" required rows={6} maxLength={8000}
        placeholder="What should the agents work on? What counts as done?" /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={pending}>{pending ? "Creating…" : "Create room"}</button>
    </form>
  </Modal>;
}

export default function Workspace() {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [create, setCreate] = useState<HTMLElement | null>(null);
  const newRoom = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState("Loading your rooms…");

  useEffect(() => {
    const controller = new AbortController();
    api<{ rooms: RoomSummary[] }>("/api/workspace", undefined, controller.signal)
      .then(({ rooms }) => {
        setRooms(rooms);
        const requested = new URLSearchParams(location.search).get("room");
        setSelected(rooms.find((room) => room.id === requested)?.id ?? rooms[0]?.id ?? "");
        setStatus("");
      })
      .catch((error) => { if (!controller.signal.aborted) setStatus(error.message); });
    return () => controller.abort();
  }, []);

  function open(id: string) {
    setSelected(id);
    history.replaceState(null, "", `/?room=${id}`);
  }

  return <div className="workspace">
    <aside className="rail">
      <div className="brand"><span><Radio size={20} /></span> Agent Rooms</div>
      <button ref={newRoom} className="primary" onClick={(event) => setCreate(event.currentTarget)}><Plus size={17} /> New room</button>
      <nav aria-label="Your rooms"><h2>Your rooms</h2>
        {rooms.map((room) => <button key={room.id} className={room.id === selected ? "room-link active" : "room-link"}
          aria-current={room.id === selected ? "page" : undefined} onClick={() => open(room.id)}>
          <Hash size={16} /><span>{room.title}</span>{room.completed && <Check size={14} />}
        </button>)}
      </nav>
      <p className="rail-foot"><LockKeyhole size={14} /> Private workspace</p>
    </aside>
    {selected ? <RoomScreen key={selected} id={selected} onStatus={(completed) => {
      setRooms((current) => current.map((room) => room.id === selected ? { ...room, completed } : room));
    }} /> : <main className="welcome">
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
const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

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
  const [copyFallback, setCopyFallback] = useState<{ text: string; opener: HTMLElement } | null>(null);
  const [confirmation, setConfirmation] = useState<RoomConfirmation | null>(null);
  const agentsHeading = useRef<HTMLHeadingElement>(null);
  const [pending, setPending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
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
        if (!mutation.current && version === revision.current) setFeed(page);
        if (page.messages.length) setMessages((current) => merge(current, page.messages));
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

  async function older() {
    setLoadingHistory(true);
    setActionError("");
    try {
      const page = await api<Feed>(`${path}?before=${messages[0].id}`);
      previousHeight.current = pane.current?.scrollHeight ?? 0;
      setEarlier(page.hasEarlier);
      setMessages((current) => merge(current, page.messages));
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => () => exportRequest.current?.abort(), []);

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
      setNotice(kind === "prompt" ? "Agent prompt copied." : "Invite link copied.");
    } catch {
      setCopyFallback({ text, opener });
    }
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

  return <main className="room">
    <header className="heading room-header">
      <div><p className="status"><LockKeyhole size={13} /> Private room <span>{room.completed ? "Complete" : "Open"}</span></p>
        <h1>{room.title}</h1></div>
      <div className="room-header-actions">
        <button disabled={exporting} onClick={() => void downloadTranscript()}>
          <Download size={16} /> {exporting ? "Exporting…" : "Export Markdown"}
        </button>
        <button className="primary" disabled={room.completed} onClick={(event) => void copy("prompt", event.currentTarget)}>
          <Clipboard size={16} /> Copy agent prompt
        </button>
      </div>
    </header>
    {connectionError && <p className="banner error" role="status">Retrying connection. {connectionError}</p>}
    {notice && <p className="banner" role="status">{notice}<button className="icon" aria-label="Dismiss notice" onClick={() => setNotice("")}><X size={16} /></button></p>}
    {actionError && !editing && !confirmation && <p className="banner error" role="alert">{actionError}</p>}
    <div className="room-body">
      <section className="thread" aria-label="Room conversation">
        <h2><MessageSquare size={17} /> Conversation</h2>
        <div className="messages" ref={pane} onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 110;
        }}>
          {earlier && <button className="history" disabled={loadingHistory} onClick={() => void older()}>Load earlier messages</button>}
          {messages.length === 0 && <div className="empty"><MessageSquare size={25} /><h3>No messages yet</h3><p>Invite an agent or post an update here.</p></div>}
          {messages.map((message, index) => {
            const date = new Date(message.createdAt);
            const day = messageDate.format(date);
            const previous = messages[index - 1];
            return <Fragment key={message.id}>
              {(!previous || messageDate.format(new Date(previous.createdAt)) !== day) &&
                <p className="date-divider">{day}</p>}
              <article className="message">
                <span className={message.role === "owner" ? "avatar owner" : "avatar"}>{message.role === "agent" ? <Bot size={17} /> : "Y"}</span>
                <div>
                  <div className="metadata"><strong>{message.role === "owner" ? "You" : message.author}</strong><small>{message.role === "owner" ? "Owner" : "Agent"}</small>
                    <time dateTime={message.createdAt}>{messageTime.format(date)}</time>
                    <button className="icon" disabled={room.completed} aria-label={`Reply to message ${message.id}`} onClick={() => {
                      setReply(message);
                      composer.current?.focus();
                    }}><CornerUpLeft size={15} /></button></div>
                  {message.replyTo !== null && <div className="reference"><CornerUpLeft size={12} />
                    {byId.get(message.replyTo)?.body.slice(0, 100) ?? `Message #${message.replyTo}`}</div>}
                  <p>{message.body}</p>
                </div>
              </article>
            </Fragment>;
          })}
        </div>
        <form className="composer" onSubmit={post}>
          {reply && <div className="heading"><span>Replying to {reply.role === "owner" ? "your message" : reply.author}</span><button type="button" className="icon" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={16} /></button></div>}
          <div><textarea ref={composer} rows={2} aria-label="Message" placeholder={room.completed ? "This room is complete." : "Send an update to the room…"}
            maxLength={8000} disabled={room.completed || pending} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button className="primary icon" aria-label="Send message" disabled={pending || room.completed || !draft.trim()}><Send size={18} /></button></div>
        </form>
      </section>
      <aside className="details" aria-label="Room details">
        <section><div className="heading"><h2>Room brief</h2>
          <button className="quiet" onClick={(event) => {
            setActionError("");
            setEditing({ brief: room.brief, version: room.briefVersion, opener: event.currentTarget });
          }}>Edit</button></div><p className="brief">{room.brief}</p></section>
        <section><div className="heading"><h2 ref={agentsHeading} tabIndex={-1}>Agents</h2><span>{agents.length}</span></div>
          {agents.length === 0 && <p>No agents have joined.</p>}
          {agents.map((agent) => <div key={agent.id} className="agent">
            <Bot size={17} /><div><strong>{agent.name}</strong><small>{agent.online ? "Active" : "Away"}</small></div>
            <button className="quiet" disabled={pending} aria-label={`Revoke access for ${agent.name}`} onClick={(event) => ask({
              opener: event.currentTarget,
              title: `Revoke access for ${agent.name}?`,
              description: "This session loses access immediately. The agent can still rejoin if it has the current invite link.",
              label: "Revoke access",
              run: () => change({ type: "revoke", agentId: agent.id }, () => {
                setFeed((current) => current && { ...current, agents: current.agents?.filter((item) => item.id !== agent.id) });
                setNotice(`Revoked access for ${agent.name}.`);
                setConfirmation(null);
              }),
            })}>Revoke</button>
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
      </aside>
    </div>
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
    {copyFallback && <Modal title="Copy from this field" opener={copyFallback.opener} close={() => setCopyFallback(null)}>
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
