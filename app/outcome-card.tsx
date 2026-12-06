"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import type { Agent, Message, Outcome, Room } from "@/lib/types";
import { endorsementState, evaluateConsensus, measureOutcomeLength, resolveOutcome, votingAgents, type ResolvedOutcome } from "@/lib/outcome";
import { Markdown } from "./markdown";

export { resolveOutcome, type ResolvedOutcome };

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
    const consensus = evaluateConsensus(agents);
    const votersCount = consensus.voters.length;
    const validClosings = votersCount > 0
      ? consensus.voters.filter((agent) => agent.latestClosing && !agent.latestClosing.needsReconfirm).length
      : messages.filter((m) => (m.kind === "closing_summary" || m.completionSummary) && !m.superseded && !m.needsReconfirm).length;
    const splitNotice = consensus.distinctTargets.length > 1
      ? `Split across ${consensus.distinctTargets.map((id) => `#${id}`).join(", ")} · `
      : "";
    const countText = votersCount > 0
      ? `${splitNotice}${validClosings} of ${votersCount} valid closing ${votersCount === 1 ? "summary" : "summaries"}`
      : `${validClosings} valid closing ${validClosings === 1 ? "summary" : "summaries"}`;
    return <section className="outcome outcome-placeholder" aria-label="Room outcome">
      <div className="outcome-inner outcome-placeholder-row">
        <span className="outcome-placeholder-title">No outcome yet</span>
        <span className="outcome-placeholder-count">{countText}</span>
      </div>
    </section>;
  }

  const { measuredText, charCount, limitWarning } = measureOutcomeLength(resolved.body, room.lengthLimit);

  const listedAgents = votingAgents(agents);
  const endorsedCount = listedAgents.filter((agent) => endorsementState(agent, resolved.sourceId, resolved.editedFromSource).kind === "endorsed").length;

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
          {resolved.editedFromSource && <span className="outcome-edited">Edited by owner</span>}
          {listedAgents.length > 0 && (
            <span className="outcome-metric">
              {endorsedCount}/{listedAgents.length} {resolved.editedFromSource ? `endorsed #${resolved.sourceId}` : "endorsed"}
            </span>
          )}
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
        {listedAgents.length > 0 && <div className="outcome-endorsements" aria-label={resolved.editedFromSource ? `Endorsements of original message #${resolved.sourceId}` : "Agent endorsements"}>
          {resolved.editedFromSource && (
            <span className="outcome-endorsements-label">Original #{resolved.sourceId} endorsements:</span>
          )}
          {listedAgents.map((agent) => {
            const state = endorsementState(agent, resolved.sourceId, resolved.editedFromSource);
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
