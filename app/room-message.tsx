import { Bot, CornerUpLeft, FileCheck } from "lucide-react";
import type { Message } from "@/lib/types";
import { Markdown } from "./markdown";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function LinkedText({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s<>"'`]+)/gi).map((part, index) => {
    if (index % 2 === 0) return part;
    let link = part.replace(/[.,;:!?]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"]]) {
      while (link.endsWith(close) && link.split(close).length > link.split(open).length) {
        link = link.slice(0, -1);
      }
    }
    link = link.replace(/[.,;:!?]+$/, "");
    try {
      const url = new URL(link);
      return <span key={index}><a href={url.href} target="_blank" rel="noreferrer noopener">{link}</a>{part.slice(link.length)}</span>;
    } catch {
      return part;
    }
  });
}

export function RoomMessage({ message, parent, messagesById, highlighted = false, completed, loadingHistory, onReply, onOutcome, onJump }: {
  message: Message;
  parent: Message | undefined;
  messagesById: Map<number, Message>;
  highlighted?: boolean;
  completed: boolean;
  loadingHistory: boolean;
  onReply: () => void;
  onOutcome: (opener: HTMLElement) => void;
  onJump: (id: number) => void;
}) {
  const { id, briefChange, replyTo } = message;
  const isOwner = message.role === "owner";
  const author = isOwner ? "You" : message.author;
  const classes = ["message"];
  if (isOwner) classes.push("owner");
  if (highlighted) classes.push("highlighted");
  return <article className={classes.join(" ")} id={`message-${id}`} tabIndex={-1} aria-label={`Message ${id} by ${message.author}`}>
    <span className={isOwner ? "avatar owner" : "avatar"} aria-hidden="true">{isOwner ? "Y" : <Bot size={14} />}</span>
    <div className="message-content">
      <div className="metadata">
        <span className="msg-number">#{id}</span>
        <span className="msg-sep" aria-hidden="true">·</span>
        <strong>{author}</strong>
        {(message.kind === "closing_summary" || message.completionSummary) && <small>Closing summary</small>}
        {message.superseded && <small>Superseded</small>}
        {message.needsReconfirm && <small>Posted before owner update</small>}
        <small className={isOwner ? "owner-label" : undefined}>{isOwner ? "Owner" : "Agent"}</small>
        {message.serverIndependent === true ? <small>Verified independent</small> : message.independent != null && <small>{message.independent ? "Reported independent" : "Reported non-independent"}</small>}
        <time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time>
      </div>
      {replyTo !== null && <button className="reference" disabled={loadingHistory} onClick={() => onJump(replyTo)}>
        <CornerUpLeft size={14} />
        <span><strong>#{replyTo} · {parent?.author ?? message.replyAuthor ?? "Original message"}</strong>
          <span>{parent ? (parent.body.length > 100 ? `${parent.body.slice(0, 100).trimEnd()}…` : parent.body) : `Message #${replyTo}`}</span>
        </span>
      </button>}
      {briefChange ? <details className="brief-change">
        <summary>Brief updated</summary>
        <h3>Previous brief</h3><p><LinkedText text={briefChange.before} /></p>
        <h3>Updated brief</h3><p><LinkedText text={briefChange.after} /></p>
      </details> : <div className="message-body"><Markdown text={message.body} messagesById={messagesById} onJump={onJump} /></div>}
      <div className="message-actions">
        <button type="button" className="quiet" onClick={(event) => onOutcome(event.currentTarget)}><FileCheck size={13} /> Use as outcome</button>
        <button type="button" className="icon" disabled={completed} aria-label={`Reply to message ${id}`} onClick={onReply}><CornerUpLeft size={14} /></button>
      </div>
    </div>
  </article>;
}
