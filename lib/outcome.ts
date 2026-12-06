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

export function votingAgents(agents: Agent[]): Agent[] {
  return agents.filter((agent) => {
    if (agent.status === "revoked") return false;
    const isActive = agent.status === "recent" || agent.status === "idle";
    return isActive || agent.answered || agent.latestClosing !== null;
  });
}

export type ConsensusSummary = {
  voters: Agent[];
  validEndorsements: Array<{ agent: Agent; endorses: number }>;
  distinctTargets: number[];
  issues: string[];
  agreedId: number | null;
  unanimous: boolean;
};

export function evaluateConsensus(agents: Agent[]): ConsensusSummary {
  const voters = votingAgents(agents);
  const issues: string[] = [];
  const validEndorsements: Array<{ agent: Agent; endorses: number }> = [];

  for (const agent of voters) {
    const closing = agent.latestClosing;
    if (!closing) {
      issues.push(`${agent.name}: has not posted a closing summary`);
    } else if (closing.needsReconfirm) {
      issues.push(`${agent.name}: closing summary posted before an owner update (needs reconfirmation)`);
    } else if (closing.endorses === null) {
      issues.push(`${agent.name}: closing summary does not endorse a message`);
    } else {
      validEndorsements.push({ agent, endorses: closing.endorses });
    }
  }

  const distinctTargets = Array.from(new Set(validEndorsements.map((entry) => entry.endorses)));
  const unanimous = voters.length > 0 && issues.length === 0 && distinctTargets.length === 1;
  return {
    voters,
    validEndorsements,
    distinctTargets,
    issues,
    agreedId: unanimous ? distinctTargets[0] : null,
    unanimous,
  };
}

export type ResolvedOutcome = {
  source: "saved" | "consensus";
  body: string;
  unresolved: string;
  sourceId: number;
  fromEarlierBrief: boolean;
  briefVersion: number | null;
  editedFromSource: boolean;
};

function isEditedFromSource(savedBody: string, sourceMessage: Message | undefined): boolean {
  if (!sourceMessage) return false;
  const normalizedSaved = savedBody.trim();
  const cleanSource = (sourceMessage.briefChange?.after ?? stripLegacyMetadataLines(sourceMessage.body)).trim();
  if (normalizedSaved === cleanSource) return false;
  const rawSource = (sourceMessage.briefChange?.after ?? sourceMessage.body).trim();
  if (normalizedSaved === rawSource) return false;
  const draft = extractDraftText(sourceMessage.body)?.trim();
  if (draft && normalizedSaved === draft) return false;
  return true;
}

export function resolveOutcome(room: Room, agents: Agent[], byId: Map<number, Message>): ResolvedOutcome | null {
  if (room.outcome) {
    const sourceMessage = byId.get(room.outcome.sourceId);
    return {
      source: "saved",
      body: room.outcome.body,
      unresolved: room.outcome.unresolved,
      sourceId: room.outcome.sourceId,
      fromEarlierBrief: room.outcomeFromEarlierBrief,
      briefVersion: room.outcomeBriefVersion,
      editedFromSource: isEditedFromSource(room.outcome.body, sourceMessage),
    };
  }
  const consensus = evaluateConsensus(agents);
  if (consensus.agreedId === null) return null;

  const sourceMessage = byId.get(consensus.agreedId);
  const body = sourceMessage
    ? (sourceMessage.briefChange?.after ?? stripLegacyMetadataLines(sourceMessage.body))
    : "";
  return {
    source: "consensus",
    body,
    unresolved: "",
    sourceId: consensus.agreedId,
    fromEarlierBrief: false,
    briefVersion: room.briefVersion,
    editedFromSource: false,
  };
}

export function endorsementState(agent: Agent, outcomeSourceId: number, editedFromSource = false): {
  kind: "endorsed" | "other" | "reconfirm" | "none";
  label: string;
  targetId?: number;
} {
  const closing = agent.latestClosing;
  if (!closing) return { kind: "none", label: "No closing yet" };
  if (closing.needsReconfirm) return { kind: "reconfirm", label: "Needs reconfirm" };
  if (closing.endorses === null) return { kind: "none", label: "No closing yet" };
  if (closing.endorses === outcomeSourceId) {
    return {
      kind: "endorsed",
      label: editedFromSource ? `Endorsed #${outcomeSourceId} (original)` : "Endorsed",
    };
  }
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
