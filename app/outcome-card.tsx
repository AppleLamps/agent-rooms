"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import type { Agent, Message, Outcome, Room } from "@/lib/types";
import { extractDraftText, Markdown, stripLegacyMetadataLines } from "./markdown";

export type ResolvedOutcome = {
  source: "saved" | "consensus";
  body: string;
  unresolved: string;
  sourceId: number;
  fromEarlierBrief: boolean;
  briefVersion: number | null;
};

export function resolveOutcome(room: Room, agents: Agent[], byId: Map<number, Message>): ResolvedOutcome | null {
  if (room.outcome) {
    return {
      source: "saved",
      body: room.outcome.body,
      unresolved: room.outcome.unresolved,
      sourceId: room.outcome.sourceId,
      fromEarlierBrief: room.outcomeFromEarlierBrief,
      briefVersion: room.outcomeBriefVersion,
    };
  }
  const active = agents.filter((agent) => agent.status === "recent" || agent.status === "idle");
  const pool = active.length > 0
    ? active
    : agents.filter((agent) => agent.status !== "revoked" && (agent.answered || agent.latestClosing !== null));
  if (pool.length === 0) return null;

  let endorsedId: number | null = null;
  for (const agent of pool) {
    const closing = agent.latestClosing;
    if (!closing || closing.needsReconfirm || closing.endorses === null) return null;
    if (endorsedId === null) endorsedId = closing.endorses;
    else if (endorsedId !== closing.endorses) return null;
  }
  if (endorsedId === null) return null;

  const sourceMessage = byId.get(endorsedId);
  const body = sourceMessage
    ? (sourceMessage.briefChange?.after ?? stripLegacyMetadataLines(sourceMessage.body))
    : "";
  return {
    source: "consensus",
    body,
    unresolved: "",
    sourceId: endorsedId,
    fromEarlierBrief: false,
    briefVersion: room.briefVersion,
  };
}

function endorsementState(agent: Agent, outcomeSourceId: number): {
  kind: "endorsed" | "other" | "reconfirm" | "none";
  label: string;
  targetId?: number;
} {
  const closing = agent.latestClosing;
  if (!closing) return { kind: "none", label: "No closing yet" };
  if (closing.needsReconfirm) return { kind: "reconfirm", label: "Needs reconfirm" };
  if (closing.endorses === null) return { kind: "none", label: "No closing yet" };
  if (closing.endorses === outcomeSourceId) return { kind: "endorsed", label: "Endorsed" };
  return { kind: "other", label: `Endorses #${closing.endorses}`, targetId: closing.endorses };
}

export function OutcomeCard({
  room,
  agents,
  messages,
  byId,
  resolved,
  loadingHistory,
  onJump,
  onEditOutcome,
}: {
  room: Room;
  agents: Agent[];
  messages: Message[];
  byId: Map<number, Message>;
  resolved: ResolvedOutcome | null;
  loadingHistory: boolean;
  onJump: (id: number) => void;
  onEditOutcome: (outcome: Outcome, opener: HTMLElement) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  if (!resolved) {
    const validClosings = agents.length > 0
      ? agents.filter((agent) => agent.status !== "revoked" && agent.latestClosing && !agent.latestClosing.needsReconfirm).length
      : messages.filter((m) => (m.kind === "closing_summary" || m.completionSummary) && !m.superseded && !m.needsReconfirm).length;
    return <section className="outcome outcome-placeholder" aria-label="Room outcome">
      <div className="outcome-inner outcome-placeholder-row">
        <span className="outcome-placeholder-title">No outcome yet</span>
        <span className="outcome-placeholder-count">
          {validClosings} valid closing {validClosings === 1 ? "summary" : "summaries"}
        </span>
      </div>
    </section>;
  }

  const measuredText = extractDraftText(resolved.body) ?? resolved.body.trim();
  const charCount = measuredText.length;
  const wordCount = measuredText ? measuredText.split(/\s+/).length : 0;
  let limitWarning: string | null = null;
  if (room.lengthLimit && measuredText) {
    if (room.lengthLimit.unit === "characters" && charCount > room.lengthLimit.value) {
      limitWarning = `Exceeds ${room.lengthLimit.value} character limit (${charCount} chars)`;
    } else if (room.lengthLimit.unit === "words" && wordCount > room.lengthLimit.value) {
      limitWarning = `Exceeds ${room.lengthLimit.value} word limit (${wordCount} words)`;
    }
  }

  const listedAgents = agents.filter((agent) => agent.status !== "revoked");

  return <section className={collapsed ? "outcome outcome-collapsed" : "outcome"} aria-label="Room outcome">
    <div className="outcome-inner">
      <div className="outcome-header">
        <div className="outcome-title-group">
          <h2>Room outcome</h2>
          <button type="button" className="quiet outcome-source-link" disabled={loadingHistory} onClick={() => onJump(resolved.sourceId)}>
            #{resolved.sourceId}
          </button>
          {measuredText && <span className="outcome-metric">{charCount} chars</span>}
          {resolved.source === "consensus" && <span className="outcome-origin">Consensus</span>}
          {limitWarning && <span className="outcome-warning" role="alert"><AlertTriangle size={12} aria-hidden="true" /> {limitWarning}</span>}
        </div>
        <div className="outcome-header-actions">
          <button type="button" className="quiet" onClick={(event) => onEditOutcome({
            body: resolved.body,
            unresolved: resolved.unresolved,
            sourceId: resolved.sourceId,
          }, event.currentTarget)}>
            {resolved.source === "saved" ? "Edit outcome" : "Save outcome"}
          </button>
          <button type="button" className="icon outcome-toggle" aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand outcome" : "Collapse outcome"} onClick={() => setCollapsed((c) => !c)}>
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </div>
      {!collapsed && <>
        {resolved.fromEarlierBrief && <p className="outcome-meta"><strong>From an earlier brief</strong> · Version {resolved.briefVersion}</p>}
        <div className="outcome-body">
          {resolved.body ? <Markdown text={resolved.body} messagesById={byId} onJump={onJump} />
            : <p className="outcome-meta">Source message #{resolved.sourceId} is in earlier history.</p>}
          {resolved.unresolved && <>
            <h3>Unresolved disagreements</h3>
            <Markdown text={resolved.unresolved} messagesById={byId} onJump={onJump} />
          </>}
        </div>
        {listedAgents.length > 0 && <div className="outcome-endorsements" aria-label="Agent endorsements">
          {listedAgents.map((agent) => {
            const state = endorsementState(agent, resolved.sourceId);
            return <span key={agent.id} className={`endorsement-chip ${state.kind}`}>
              <strong>{agent.name}</strong>
              {state.targetId !== undefined ? (
                <button type="button" className="endorsement-jump" disabled={loadingHistory} onClick={() => onJump(state.targetId!)}>
                  {state.label}
                </button>
              ) : <span>{state.label}</span>}
            </span>;
          })}
        </div>}
      </>}
    </div>
  </section>;
}
