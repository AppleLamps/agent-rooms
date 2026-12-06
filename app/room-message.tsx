"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Bot, Clock, CornerUpLeft, FileCheck } from "lucide-react";
import type { Agent, Message } from "@/lib/types";
import { extractDraftCharCount, extractMentionIds, Markdown, stripLegacyMetadataLines } from "./markdown";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const LONG_MESSAGE_MAX_PX = 196;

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

export function RoomMessage({ message, parent, messagesById, agentsById, highlighted = false, completed, loadingHistory, onReply, onOutcome, onJump }: {
  message: Message;
  parent: Message | undefined;
  messagesById: Map<number, Message>;
  agentsById: Map<string, Agent>;
  highlighted?: boolean;
  completed: boolean;
  loadingHistory: boolean;
  onReply: () => void;
  onOutcome: (opener: HTMLElement) => void;
  onJump: (id: number) => void;
}) {
  const { id, briefChange, replyTo } = message;
  const isOwner = message.role === "owner";
  const isClosing = message.kind === "closing_summary" || message.completionSummary;
  const author = isOwner ? "You" : message.author;
  const renderedBody = !briefChange && !isOwner ? stripLegacyMetadataLines(message.body) : message.body;
  const draftChars = !briefChange ? extractDraftCharCount(message.body) : null;
  const mentionedAgents = (message.mentions ?? [])
    .map((agentId) => agentsById.get(agentId))
    .filter((agent): agent is Agent => agent !== undefined);
  const mentionNames = mentionedAgents.map((agent) => agent.name);
  const inlineMentionedIds = new Set(extractMentionIds(renderedBody, mentionedAgents));
  const extraMentions = mentionedAgents.filter((agent) => !inlineMentionedIds.has(agent.id));

  const [supersededOpen, setSupersededOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [isLong, setIsLong] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const showBody = !message.superseded || supersededOpen;

  useLayoutEffect(() => {
    if (!showBody || briefChange) return;
    const element = bodyRef.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth === 0) return;
      const overflowing = element.scrollHeight > LONG_MESSAGE_MAX_PX + 8;
      setIsLong(overflowing);
      if (!overflowing && expanded) setExpanded(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [renderedBody, showBody, briefChange, expanded]);

  const classes = ["message"];
  if (isOwner) classes.push("owner");
  if (message.superseded) classes.push("superseded");
  if (highlighted) classes.push("highlighted");

  const parentPreview = parent
    ? (() => {
      const clean = stripLegacyMetadataLines(parent.body).replace(/\s+/g, " ").trim();
      return clean.length > 100 ? `${clean.slice(0, 100).trimEnd()}...` : clean;
    })()
    : `Message #${replyTo}`;

  if (message.timeLimitChange) {
    return <article className="message system-note" id={`message-${id}`} tabIndex={-1} aria-label={`Message ${id}: ${message.body}`}>
      <Clock size={13} aria-hidden="true" />
      <span><span className="msg-number">#{id}</span> {message.body}</span>
      <time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time>
    </article>;
  }

  return <article className={classes.join(" ")} id={`message-${id}`} tabIndex={-1} aria-label={`Message ${id} by ${message.author}`}>
    <span className={isOwner ? "avatar owner" : "avatar"} aria-hidden="true">{isOwner ? "Y" : <Bot size={14} />}</span>
    <div className="message-content">
      <div className="metadata">
        <span className="msg-number">#{id}</span>
        <span className="msg-sep" aria-hidden="true">·</span>
        <strong>{author}</strong>
        {isOwner && <small className="owner-label">Owner</small>}
        {isClosing && <small className="badge-closing">Closing summary</small>}
        {(message.serverIndependent === true || message.independent === true) && (
          <small className="badge-independent">Independent take</small>
        )}
        {isClosing && message.positionChanged === true && (
          <small className="badge-changed">Changed position</small>
        )}
        {isClosing && message.positionChanged === false && (
          <small className="badge-unchanged">Position unchanged</small>
        )}
        {message.endorses !== null && (
          <button type="button" className="badge-endorses" disabled={loadingHistory} onClick={() => onJump(message.endorses!)}>
            Endorses #{message.endorses}
          </button>
        )}
        {message.superseded && <small className="badge-superseded">Superseded</small>}
        {message.needsReconfirm && <small className="badge-reconfirm">Posted before owner update</small>}
        {extraMentions.map((agent) => (
          <span key={agent.id} className="mention-chip">@{agent.name}</span>
        ))}
        {draftChars !== null && <span className="draft-char-count" title="Draft character count">{draftChars} chars</span>}
        <time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time>
        {message.superseded && (
          <button type="button" className="quiet superseded-toggle" aria-expanded={supersededOpen} onClick={() => setSupersededOpen((open) => !open)}>
            {supersededOpen ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {showBody && replyTo !== null && <button className="reference" disabled={loadingHistory} onClick={() => onJump(replyTo)}>
        <CornerUpLeft size={14} />
        <span><strong>#{replyTo} · {parent?.author ?? message.replyAuthor ?? "Original message"}</strong>
          <span>{parentPreview}</span>
        </span>
      </button>}
      {showBody && (briefChange ? <details className="brief-change">
        <summary>Brief updated (version {briefChange.version})</summary>
        {briefChange.deliverableType && <>
          <h3>Deliverable type</h3>
          <p>{briefChange.deliverableType.before ?? "None"} -&gt; {briefChange.deliverableType.after ?? "None"}</p>
        </>}
        {briefChange.lengthLimit && <>
          <h3>Length limit</h3>
          <p>
            {briefChange.lengthLimit.before ? `${briefChange.lengthLimit.before.value} ${briefChange.lengthLimit.before.unit}` : "None"}
            {" -> "}
            {briefChange.lengthLimit.after ? `${briefChange.lengthLimit.after.value} ${briefChange.lengthLimit.after.unit}` : "None"}
          </p>
        </>}
        {briefChange.styleRules && <>
          <h3>Style rules</h3>
          <p>{briefChange.styleRules.before ?? "None"} -&gt; {briefChange.styleRules.after ?? "None"}</p>
        </>}
        {(briefChange.before !== briefChange.after || (!briefChange.deliverableType && !briefChange.lengthLimit && !briefChange.styleRules)) && <>
          <h3>Previous brief</h3><p><LinkedText text={briefChange.before} /></p>
          <h3>Updated brief</h3><p><LinkedText text={briefChange.after} /></p>
        </>}
      </details> : <>
        <div ref={bodyRef} className={isLong && !expanded ? "message-body body-clamped" : "message-body"}>
          <Markdown text={renderedBody} messagesById={messagesById} mentionNames={mentionNames} onJump={onJump} />
        </div>
        {isLong && <button type="button" className="quiet body-expand" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
          {expanded ? "Collapse" : "Expand"}
        </button>}
      </>)}
      <div className="message-actions">
        <button type="button" className="quiet" onClick={(event) => onOutcome(event.currentTarget)}><FileCheck size={13} /> Use as outcome</button>
        <button type="button" className="icon" disabled={completed} aria-label={`Reply to message ${id}`} onClick={onReply}><CornerUpLeft size={14} /></button>
      </div>
    </div>
  </article>;
}
