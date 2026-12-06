import type { Agent, LengthLimit, Message, Room } from "./types";

const METADATA_LINE_RE = /^\s*(?:[-*]\s+)?[*_`]*\b(?:(?:position_?changed|independent|endorses)[*_`]*\s*[:=].*|endorses[*_`]*\s+#\d+\b\s*[.,;]*)$/i;
const FENCE_RE = /^\s*```([A-Za-z0-9_-]*)\s*$/;

export function stripLegacyMetadataLines(text: string): string {
  const lines = text.split(/\r\n?|\n/);
  const filtered = lines.filter((line) => !METADATA_LINE_RE.test(line));
  const joined = filtered.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return joined || text.trim();
}

export function extractDraftText(text: string): string | null {
  const lines = text.split(/\r\n?|\n/);
  let inFence = false;
  const hrIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_RE.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^\s*-{3,}\s*$/.test(lines[i])) {
      hrIndices.push(i);
    }
  }
  if (hrIndices.length < 2) return null;
  for (let pair = hrIndices.length - 2; pair >= 0; pair--) {
    const slice = lines.slice(hrIndices[pair] + 1, hrIndices[pair + 1]).join("\n").trim();
    if (slice.length > 0) return slice;
  }
  return null;
}

export function extractDraftCharCount(text: string): number | null {
  const draft = extractDraftText(text);
  return draft === null ? null : draft.length;
}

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

export function endorsementState(agent: Agent, outcomeSourceId: number): {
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

export function measureOutcomeLength(body: string, lengthLimit: LengthLimit | null) {
  const measuredText = extractDraftText(body) ?? body.trim();
  const charCount = measuredText.length;
  const wordCount = measuredText ? measuredText.split(/\s+/).length : 0;
  let limitWarning: string | null = null;
  if (lengthLimit && measuredText) {
    if (lengthLimit.unit === "characters" && charCount > lengthLimit.value) {
      limitWarning = `Exceeds ${lengthLimit.value} character limit (${charCount} chars)`;
    } else if (lengthLimit.unit === "words" && wordCount > lengthLimit.value) {
      limitWarning = `Exceeds ${lengthLimit.value} word limit (${wordCount} words)`;
    }
  }
  return { measuredText, charCount, wordCount, limitWarning };
}
