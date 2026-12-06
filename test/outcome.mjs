import assert from "node:assert/strict";
import { test } from "node:test";
import { endorsementState, evaluateConsensus, resolveOutcome, votingAgents } from "../lib/outcome.ts";

function makeRoom(overrides = {}) {
  return {
    id: "r1",
    title: "Test room",
    completed: false,
    independentFirst: false,
    pendingClose: false,
    pendingCloseDeadline: null,
    brief: "Pick an answer.",
    briefVersion: 1,
    deliverableType: null,
    lengthLimit: null,
    styleRules: null,
    agentTimeLimitMinutes: 10,
    outcomeBriefVersion: null,
    outcomeFromEarlierBrief: false,
    outcome: null,
    ...overrides,
  };
}

function makeAgent(name, overrides = {}) {
  return {
    id: `agent-${name}`,
    name,
    answered: true,
    independent: null,
    serverIndependent: null,
    latestClosing: null,
    latestMark: null,
    online: true,
    lastSeen: "2026-12-06T00:00:00.000Z",
    status: "recent",
    ...overrides,
  };
}

function makeMessage(id, body, overrides = {}) {
  return {
    id,
    author: "AgentA",
    role: "agent",
    kind: "message",
    body,
    replyTo: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    replyAuthor: null,
    independent: null,
    serverIndependent: null,
    selfReportedIndependent: null,
    positionChanged: null,
    endorses: null,
    reviewedBriefVersion: null,
    reviewedThrough: null,
    superseded: false,
    needsReconfirm: false,
    completionSummary: false,
    briefChange: null,
    mentions: [],
    ...overrides,
  };
}

test("recorded dissent persists when one or both agents leave", () => {
  const room = makeRoom();
  const byId = new Map([
    [4, makeMessage(4, "Proposal A")],
    [7, makeMessage(7, "Proposal B")],
  ]);
  const closing4 = { messageId: 8, positionChanged: false, endorses: 4, needsReconfirm: false, current: true };
  const closing7 = { messageId: 9, positionChanged: false, endorses: 7, needsReconfirm: false, current: true };

  // Both active and split
  const bothActive = [
    makeAgent("A", { status: "recent", latestClosing: closing4 }),
    makeAgent("B", { status: "recent", latestClosing: closing7 }),
  ];
  assert.equal(evaluateConsensus(bothActive).unanimous, false);
  assert.equal(votingAgents(bothActive).length, 2);
  assert.equal(resolveOutcome(room, bothActive, byId), null);

  // B leaves normally -> dissent must remain recorded (no false consensus on #4)
  const bLeft = [
    makeAgent("A", { status: "recent", latestClosing: closing4 }),
    makeAgent("B", { status: "left", online: false, latestClosing: closing7 }),
  ];
  assert.equal(evaluateConsensus(bLeft).unanimous, false);
  assert.equal(votingAgents(bLeft).length, 2);
  assert.equal(resolveOutcome(room, bLeft, byId), null);

  // Both leave -> identical denominator and still no consensus
  const bothLeft = [
    makeAgent("A", { status: "left", online: false, latestClosing: closing4 }),
    makeAgent("B", { status: "left", online: false, latestClosing: closing7 }),
  ];
  assert.equal(evaluateConsensus(bothLeft).unanimous, false);
  assert.equal(votingAgents(bothLeft).length, 2);
  assert.equal(resolveOutcome(room, bothLeft, byId), null);

  // Unanimous agreement persists after departure; non-contributing leaver is excluded
  const unanimousWithNonVoter = [
    makeAgent("A", { status: "recent", latestClosing: closing4 }),
    makeAgent("B", { status: "left", online: false, latestClosing: closing4 }),
    makeAgent("Lurker", { status: "left", online: false, answered: false, latestClosing: null }),
    makeAgent("Revoked", { status: "revoked", online: false, latestClosing: closing7 }),
  ];
  const consensus = evaluateConsensus(unanimousWithNonVoter);
  assert.equal(consensus.unanimous, true);
  assert.equal(consensus.voters.length, 2);
  assert.equal(consensus.agreedId, 4);
  const resolved = resolveOutcome(room, unanimousWithNonVoter, byId);
  assert.equal(resolved?.source, "consensus");
  assert.equal(resolved?.sourceId, 4);
});

test("saved outcome detects owner edits and labels endorsements honestly", () => {
  const byId = new Map([
    [5, makeMessage(5, "Original draft from agent.")],
  ]);
  const agent = makeAgent("A", {
    latestClosing: { messageId: 6, positionChanged: false, endorses: 5, needsReconfirm: false, current: true },
  });

  // Verbatim saved outcome
  const verbatimRoom = makeRoom({
    outcome: { body: "Original draft from agent.", unresolved: "", sourceId: 5 },
    outcomeBriefVersion: 1,
  });
  const verbatim = resolveOutcome(verbatimRoom, [agent], byId);
  assert.equal(verbatim?.editedFromSource, false);
  assert.equal(endorsementState(agent, 5, verbatim?.editedFromSource).label, "Endorsed");

  // Materially rewritten saved outcome
  const editedRoom = makeRoom({
    outcome: { body: "Completely rewritten by owner.", unresolved: "", sourceId: 5 },
    outcomeBriefVersion: 1,
  });
  const edited = resolveOutcome(editedRoom, [agent], byId);
  assert.equal(edited?.editedFromSource, true);
  assert.equal(endorsementState(agent, 5, edited?.editedFromSource).label, "Endorsed #5 (original)");
});
