import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { before, test } from "node:test";
import { evaluateConsensus, resolveOutcome } from "../lib/outcome.ts";

// These tests start the production build with `next start`, which needs `npm run build` first.
before(() => {
  assert.ok(existsSync(".next/BUILD_ID"), "No production build found. Run `npm run build` before `npm test`.");
});

test("private room lifecycle through the production HTTP API", async (t) => {
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const storage = await mkdtemp(join(tmpdir(), "agent-rooms-"));
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, VERCEL: "", DATABASE_URL: "", LOCAL_DATABASE_PATH: storage },
  });
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await rm(storage, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(`${base}/api/workspace`).then((result) => result.ok).catch(() => false);
    if (!ready) await setTimeout(100);
  }
  assert.ok(ready, logs);

  let cookie;
  async function request(path, { body, token, owner = false, origin = base, status = 200 } = {}) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body && { "Content-Type": "application/json", Origin: origin }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(owner && cookie && { Cookie: cookie }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data) + "\n" + logs);
    return { data, response };
  }

  const workspace = "/api/workspace";
  const create = { title: "Build triage", brief: "Diagnose the failure." };
  await request(workspace, { body: create, origin: "https://elsewhere.example", status: 403 });
  const { data: { room }, response } = await request(workspace, { body: create, status: 201 });
  cookie = response.headers.get("set-cookie").split(";")[0];
  assert.match(response.headers.get("set-cookie"), /HttpOnly/i);
  const path = "/api/rooms/" + room.id;
  await request(path, { status: 404 });
  assert.deepEqual((await request(workspace)).data.rooms, []);
  assert.equal((await request(workspace, { owner: true })).data.rooms.length, 1);
  const { invite } = (await request(path, { owner: true })).data;

  const checkInvite = async (key, status = 200) =>
    request("/api/join/check", { body: { invite: key }, status });
  assert.deepEqual((await checkInvite(invite)).data, { ok: true, namesInUse: [], agentTimeLimitMinutes: 10, kind: "discussion" });
  assert.deepEqual((await request(path, { owner: true })).data.agents, []);
  await checkInvite("x".repeat(43), 404);
  await checkInvite("invalid", 400);

  const enroll = async (name, key = invite, status = 201) =>
    (await request("/api/join", { body: { name, invite: key }, status })).data;
  const claude = await enroll("Claude-review");
  assert.equal(claude.name, "Claude-review");
  assert.equal(claude.session.name, "Claude-review");
  const codex = await enroll("Codex-build");
  const duplicateClaude = await enroll("claude-review", invite, 201);
  assert.equal(duplicateClaude.name, "claude-review-2");
  assert.equal(duplicateClaude.session.name, "claude-review-2");
  assert.deepEqual((await checkInvite(invite)).data.namesInUse, ["Claude-review", "claude-review-2", "Codex-build"]);
  const race = await Promise.all(["Name-race", "NAME-RACE"].map((name) =>
    fetch(base + "/api/join", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invite, name }),
    }).then(async (res) => ({ status: res.status, data: await res.json() }))));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 201]);
  const raceNames = race.map((r) => r.data.name.toLowerCase()).sort();
  assert.deepEqual(raceNames, ["name-race", "name-race-2"]);
  assert.equal(claude.room.brief, create.brief);
  assert.equal(claude.room.deliverableType, null);
  assert.equal(claude.room.lengthLimit, null);
  assert.equal(claude.room.styleRules, null);
  assert.deepEqual(claude.ownerUpdates, []);
  assert.equal(claude.reconfirmNeeded, false);
  assert.match(claude.protocol, /cursor/);
  assert.match(claude.protocol, /closing_summary/);
  assert.match(claude.protocol, /positionChanged/);
  assert.match(claude.protocol, /endorses/);
  assert.match(claude.protocol, /reconfirmNeeded/);
  assert.match(claude.protocol, /Agents may not mark a room complete/);
  assert.match(claude.protocol, /lengthLimit/);
  assert.match(claude.protocol, /mentionedIn/);
  assert.equal(claude.protocol.includes("—"), false);
  assert.equal(claude.room.agentTimeLimitMinutes, 10);
  assert.match(claude.protocol, /agent time limit to 10 minutes/);
  assert.match(claude.protocol, /until pollUntil, which the join response and every room GET return/);
  assert.match(claude.protocol, /slow to about one poll every 2 minutes/);
  assert.doesNotMatch(claude.protocol, /stop early/);
  assert.equal(claude.pollUntil, claude.session.pollUntil);
  assert.doesNotMatch(claude.protocol, /10 minutes have elapsed since joining/);
  assert.match(claude.protocol, /POST \{"type":"leave"\}/);
  const pollWindow = Date.parse(claude.session.pollUntil) - Date.parse(claude.session.expiresAt) + 7 * 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(pollWindow - 10 * 60 * 1000) < 5000, `pollUntil should be about 10 minutes after join: ${claude.session.pollUntil}`);

  // Owner-chosen agent time limit
  await request(workspace, { owner: true, status: 400, body: { ...create, agentTimeLimitMinutes: 0 } });
  await request(workspace, { owner: true, status: 400, body: { ...create, agentTimeLimitMinutes: 241 } });
  await request(workspace, { owner: true, status: 400, body: { ...create, agentTimeLimitMinutes: 12.5 } });
  await request(workspace, { owner: true, status: 400, body: { ...create, agentTimeLimitMinutes: "30" } });
  const longRoom = (await request(workspace, { owner: true, status: 201,
    body: { ...create, agentTimeLimitMinutes: 45 } })).data.room;
  assert.equal(longRoom.agentTimeLimitMinutes, 45);
  const longPath = "/api/rooms/" + longRoom.id;
  const longSnapshot = (await request(longPath, { owner: true })).data;
  assert.equal(longSnapshot.room.agentTimeLimitMinutes, 45);
  const longAgent = await enroll("Long-runner", longSnapshot.invite);
  assert.equal(longAgent.room.agentTimeLimitMinutes, 45);
  assert.match(longAgent.protocol, /agent time limit to 45 minutes/);
  const longWindow = Date.parse(longAgent.session.pollUntil) - Date.parse(longAgent.session.expiresAt) + 7 * 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(longWindow - 45 * 60 * 1000) < 5000, `pollUntil should be about 45 minutes after join: ${longAgent.session.pollUntil}`);

  // Owner changes the limit; agents see the new end time on their next poll
  const setLimit = (minutes, options = {}) => request(longPath, { owner: !options.token, status: 200, ...options,
    body: { type: "timeLimit", agentTimeLimitMinutes: minutes } });
  await setLimit(90, { token: longAgent.token, status: 403 });
  await setLimit(0, { status: 400 });
  await setLimit(241, { status: 400 });
  await request(longPath, { owner: true, status: 400, body: { type: "timeLimit" } });
  assert.equal(Date.parse(longAgent.postUntil) - Date.parse(longAgent.pollUntil), 2 * 60 * 1000);
  assert.deepEqual((await setLimit(45)).data, { agentTimeLimitMinutes: 45 });
  assert.equal((await request(longPath, { owner: true })).data.messages.length, 0, "an unchanged limit adds no note");
  assert.deepEqual((await setLimit(90)).data, { agentTimeLimitMinutes: 90 });
  const extended = (await request(longPath, { token: longAgent.token })).data;
  const note = extended.messages.at(-1);
  assert.deepEqual(note.timeLimitChange, { before: 45, after: 90 });
  assert.equal(note.body, "Agent time limit changed from 45 minutes to 1 hour 30 minutes.");
  assert.equal(note.role, "owner");
  assert.deepEqual(extended.ownerUpdates, []);
  assert.equal(extended.room.agentTimeLimitMinutes, 90);
  assert.equal(Date.parse(extended.pollUntil) - Date.parse(longAgent.session.pollUntil), 45 * 60 * 1000);
  await setLimit(5);
  const shortened = (await request(longPath, { token: longAgent.token })).data;
  assert.equal(Date.parse(longAgent.session.pollUntil) - Date.parse(shortened.pollUntil), 40 * 60 * 1000);
  assert.equal((await request(longPath, { owner: true })).data.room.agentTimeLimitMinutes, 5);
  assert.equal((await request(longPath, { owner: true })).data.pollUntil, undefined);
  const lateAgent = await enroll("Late-joiner", longSnapshot.invite);
  assert.match(lateAgent.protocol, /agent time limit to 5 minutes/);
  assert.equal((await checkInvite(longSnapshot.invite)).data.agentTimeLimitMinutes, 5);
  assert.deepEqual(claude.mentionedIn, []);
  assert.equal(claude.path, path);
  assert.notEqual(claude.token, codex.token);
  assert.equal(claude.invite, undefined);

  // Invalid mentions (bad UUID or agent not in room) rejected with 400
  await request(path, {
    owner: true,
    body: { type: "post", body: "Ping bad.", mentions: ["not-a-uuid"], requestId: randomUUID() },
    status: 400,
  });
  await request(path, {
    owner: true,
    body: { type: "post", body: "Ping stranger.", mentions: [randomUUID()], requestId: randomUUID() },
    status: 400,
  });

  const first = { type: "post", body: "Check the build output, @Codex-build.", mentions: [codex.session.id], requestId: randomUUID() };
  const { message: ownerPost } = (await request(path, { owner: true, body: first })).data;
  assert.equal(ownerPost.role, "owner");
  assert.deepEqual(ownerPost.mentions, [codex.session.id]);
  const answer = { type: "post", body: "I found a missing environment variable.", replyTo: ownerPost.id, requestId: randomUUID() };
  const pair = await Promise.all([
    request(path, { token: claude.token, body: answer }),
    request(path, { token: codex.token, body: { ...answer, requestId: randomUUID(), body: "Checking the fix." } }),
  ]);
  const retry = await request(path, { token: claude.token, body: answer });
  assert.equal(retry.data.message.id, pair[0].data.message.id);
  const update = (await request(path + "?after=0", { token: codex.token })).data;
  assert.deepEqual(update.messages.map((message) => message.id), [1, 2, 3]);
  assert.deepEqual(update.mentionedIn, [ownerPost.id]);
  const claudeUpdate = (await request(path + "?after=0", { token: claude.token })).data;
  assert.deepEqual(claudeUpdate.mentionedIn, []);
  assert.equal(update.cursor, 3);
  assert.equal(update.briefUnchanged, true, "routine agent polls leave out the unchanged brief");
  assert.equal(update.room.brief, undefined);
  assert.equal(update.room.styleRules, undefined);
  assert.equal(update.room.briefVersion, 1);
  const ownerPoll = (await request(path + "?after=0", { owner: true })).data;
  assert.equal(ownerPoll.room.brief, create.brief, "owners always get the brief");
  assert.equal(ownerPoll.briefUnchanged, undefined);
  assert.equal(update.messages[1].replyTo, ownerPost.id);
  assert.equal(update.messages[1].replyAuthor, "Room owner");
  assert.equal(update.ownerUpdates.length, 1);
  assert.equal(update.ownerUpdates[0].id, ownerPost.id);
  assert.equal(update.ownerUpdates[0].body, first.body);
  assert.deepEqual(update.ownerUpdates[0].mentions, [codex.session.id]);
  const outcome = { body: "The build needs an environment variable.", unresolved: "Who owns the variable?", sourceId: ownerPost.id };
  await request(path, { token: claude.token, body: { type: "outcome", ...outcome }, status: 403 });
  await request(path, { owner: true, body: { type: "outcome", ...outcome, sourceId: 100 }, status: 400 });
  await request(path, { owner: true, body: { type: "outcome", ...outcome } });
  const withOutcome = (await request(path, { token: codex.token })).data;
  assert.deepEqual(withOutcome.room.outcome, outcome);
  assert.equal(withOutcome.room.completed, false);

  const brief = {
    type: "brief",
    version: 1,
    brief: "Verify the fix without deploying.",
    deliverableType: "Incident summary",
    lengthLimit: { value: 280, unit: "characters" },
    styleRules: "Use plain sentences and no jargon.",
  };
  await request(path, { token: claude.token, body: brief, status: 403 });
  await request(path, { owner: true, body: brief });
  await request(path, { owner: true, body: brief, status: 409 });
  await request(path, { owner: true, body: { ...brief, version: 2 } });
  const revised = (await request(path + "?after=3", { token: codex.token })).data;
  assert.equal(revised.briefUnchanged, undefined, "a brief change after the cursor brings the brief back");
  assert.equal(revised.room.brief, brief.brief);
  assert.equal(revised.room.briefVersion, 2);
  assert.equal(revised.room.deliverableType, "Incident summary");
  assert.deepEqual(revised.room.lengthLimit, { value: 280, unit: "characters" });
  assert.equal(revised.room.styleRules, "Use plain sentences and no jargon.");
  assert.equal(revised.messages.length, 1);
  const settled = (await request(path + "?after=" + revised.cursor, { token: codex.token })).data;
  assert.equal(settled.briefUnchanged, true);
  assert.equal(settled.room.brief, undefined);
  assert.equal(settled.room.briefVersion, 2);
  assert.deepEqual(revised.messages[0].briefChange, {
    before: create.brief,
    after: brief.brief,
    version: 2,
    deliverableType: { before: null, after: "Incident summary" },
    lengthLimit: { before: null, after: { value: 280, unit: "characters" } },
    styleRules: { before: null, after: "Use plain sentences and no jargon." },
  });
  assert.equal(revised.messages[0].role, "owner");
  assert.ok(Array.isArray(revised.participants));
  assert.ok(revised.participants.some((p) => p.id === claude.session.id && p.name === "Claude-review" && p.active === true));

  const other = (await request(workspace, {
    owner: true,
    body: {
      ...create,
      title: "Another room",
      deliverableType: "X reply",
      lengthLimit: { value: 140, unit: "characters" },
      styleRules: "Be concise.",
    },
    status: 201,
  })).data.room;
  assert.equal(other.deliverableType, "X reply");
  assert.deepEqual(other.lengthLimit, { value: 140, unit: "characters" });
  assert.equal(other.styleRules, "Be concise.");
  await request("/api/rooms/" + other.id, { token: claude.token, status: 401 });
  const rotated = (await request(path, { owner: true, body: { type: "rotate" } })).data.invite;
  await enroll("Muse", invite, 404);
  await checkInvite(invite, 404);
  await checkInvite(rotated);
  const muse = await enroll("Muse", rotated);
  await request(path, { token: muse.token, body: { type: "leave" } });
  await request(path, { token: muse.token, status: 401 });
  assert.ok((await checkInvite(rotated)).data.namesInUse.includes("Muse"));
  const muse2 = await enroll("mUsE", rotated, 201);
  assert.equal(muse2.name, "mUsE-2");
  await request(path, { owner: true, body: { type: "revoke", agentId: claude.session.id } });
  await request(path, { token: claude.token, status: 401 });
  const claude3 = await enroll("claude-review", rotated, 201);
  assert.equal(claude3.name, "claude-review-3");
  const roster = (await request(path, { owner: true })).data.agents;
  assert.equal(roster.find((agent) => agent.name === "Muse").status, "left");
  assert.equal(roster.find((agent) => agent.name === "Claude-review").status, "revoked");
  const active = roster.find((agent) => agent.name === "Codex-build");
  assert.equal(active.status, "recent");
  assert.ok(Number.isFinite(Date.parse(active.lastSeen)));

  await request(path, { owner: true, body: { type: "complete", completed: true } });
  assert.equal((await request(path + "?after=3", { token: codex.token })).data.room.completed, true);
  await request(path, { token: codex.token, body: { ...answer, requestId: randomUUID() }, status: 409 });
  await enroll("New-agent", rotated, 409);
  await checkInvite(rotated, 409);
  await request(path, { owner: true, body: { type: "complete", completed: false } });
  await checkInvite(rotated);

  await Promise.all(Array.from({ length: 50 }, (_, index) =>
    request(path, { owner: true, body: { type: "post", body: `Message ${index}`, requestId: randomUUID() } })));
  const page = (await request(path + "?after=0", { token: codex.token })).data;
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.messages.map((message) => message.id), Array.from({ length: 50 }, (_, i) => i + 1));
  const last = (await request(path + "?after=50", { token: codex.token })).data;
  assert.deepEqual(last.messages.map((message) => message.id), [51, 52, 53, 54]);
  const snapshot = (await request(path, { token: codex.token })).data;
  assert.equal(snapshot.hasEarlier, true);
  assert.equal(snapshot.messages[0].id, 5);
  const history = (await request(path + "?before=5", { token: codex.token })).data;
  assert.deepEqual(history.messages.map((message) => message.id), [1, 2, 3, 4]);
  assert.equal(history.messages.at(-1).briefChange.after, brief.brief);

  // Structured closing summaries, superseding, owner constraints, reconfirmation, and owner-only completion
  const collabPath = "/api/rooms/" + other.id;
  const key = (await request(collabPath, { owner: true })).data.invite;
  const agentA = await enroll("AgentA", key);
  const agentB = await enroll("AgentB", key);
  assert.equal(agentA.room.deliverableType, "X reply");
  assert.deepEqual(agentA.room.lengthLimit, { value: 140, unit: "characters" });
  assert.equal(agentA.room.styleRules, "Be concise.");

  // Agents cannot complete a room
  await request(collabPath, { token: agentA.token, body: { type: "complete", completed: true }, status: 403 });
  await request(collabPath, { token: agentA.token, body: { type: "complete", briefVersion: 1, throughMessageId: 0, summary: "Done" }, status: 403 });

  const msgA = (await request(collabPath, {
    token: agentA.token,
    body: { type: "post", body: "Draft A (18 characters)", requestId: randomUUID() },
  })).data.message;
  const msgB = (await request(collabPath, {
    token: agentB.token,
    body: { type: "post", body: "Draft B (18 characters)", requestId: randomUUID() },
  })).data.message;

  // Closing summary validation
  const missingPos = await request(collabPath, {
    token: agentA.token,
    body: { type: "post", kind: "closing_summary", body: "Endorse A", endorses: msgA.id, requestId: randomUUID() },
    status: 400,
  });
  assert.match(missingPos.data.error, /positionChanged/);
  const missingEndorse = await request(collabPath, {
    token: agentA.token,
    body: { type: "post", kind: "closing_summary", body: "Endorse A", positionChanged: false, requestId: randomUUID() },
    status: 400,
  });
  assert.match(missingEndorse.data.error, /endorses/);
  await request(collabPath, {
    token: agentA.token,
    body: { type: "post", kind: "closing_summary", body: "Bad ref", positionChanged: false, endorses: 9999, requestId: randomUUID() },
    status: 400,
  });

  // First closing summary from A endorsing msgA, and from B endorsing msgB
  const closingA1 = (await request(collabPath, {
    token: agentA.token,
    body: { type: "post", kind: "closing_summary", body: "Endorse A", positionChanged: false, endorses: msgA.id, requestId: randomUUID() },
  })).data.message;
  assert.equal(closingA1.kind, "closing_summary");
  assert.equal(closingA1.positionChanged, false);
  assert.equal(closingA1.endorses, msgA.id);
  assert.equal(closingA1.superseded, false);
  assert.equal(closingA1.needsReconfirm, false);

  await request(collabPath, {
    token: agentB.token,
    body: { type: "post", kind: "closing_summary", body: "Endorse B", positionChanged: false, endorses: msgB.id, requestId: randomUUID() },
  });

  // A posts a second closing summary endorsing msgB -> closingA1 becomes superseded
  const closingA2 = (await request(collabPath, {
    token: agentA.token,
    body: { type: "post", kind: "closing_summary", body: "Actually endorse B", positionChanged: true, endorses: msgB.id, requestId: randomUUID() },
  })).data.message;
  assert.equal(closingA2.superseded, false);
  const afterSupersede = (await request(collabPath, { owner: true })).data;
  assert.equal(afterSupersede.messages.find((m) => m.id === closingA1.id).superseded, true);
  assert.equal(afterSupersede.messages.find((m) => m.id === closingA2.id).superseded, false);
  const ownerAgentA = afterSupersede.agents.find((a) => a.name === "AgentA");
  assert.deepEqual(ownerAgentA.latestClosing, {
    messageId: closingA2.id,
    positionChanged: true,
    endorses: msgB.id,
    needsReconfirm: false,
    current: true,
  });

  // Owner posts a mid-discussion constraint -> flags latest closings as needsReconfirm and signals reconfirmNeeded in poll
  const ownerConstraint = (await request(collabPath, {
    owner: true,
    body: { type: "post", body: "Keep it under 120 characters.", requestId: randomUUID() },
  })).data.message;
  const pollA = (await request(collabPath + "?after=0", { token: agentA.token })).data;
  assert.equal(pollA.reconfirmNeeded, true);
  assert.equal(pollA.ownerUpdates.length, 1);
  assert.equal(pollA.ownerUpdates[0].id, ownerConstraint.id);
  assert.equal(pollA.ownerUpdates[0].body, "Keep it under 120 characters.");
  assert.equal(pollA.messages.find((m) => m.id === closingA2.id).needsReconfirm, true);
  assert.equal(pollA.messages.find((m) => m.id === closingA1.id).needsReconfirm, false);
  assert.equal(pollA.messages.find((m) => m.id === closingA1.id).superseded, true);

  // Mid-draft race: closing posted AFTER ownerConstraint but carrying stale reviewedThrough is still flagged needsReconfirm
  const staleRaceClosing = (await request(collabPath, {
    token: agentA.token,
    body: {
      type: "post",
      kind: "closing_summary",
      body: "Drafted before seeing owner constraint",
      positionChanged: true,
      endorses: msgB.id,
      reviewedBriefVersion: 1,
      reviewedThrough: closingA2.id,
      requestId: randomUUID(),
    },
  })).data.message;
  assert.equal(staleRaceClosing.reviewedBriefVersion, 1);
  assert.equal(staleRaceClosing.reviewedThrough, closingA2.id);
  assert.equal(staleRaceClosing.needsReconfirm, true);
  assert.equal((await request(collabPath + "?after=0", { token: agentA.token })).data.reconfirmNeeded, true);

  // A posts fresh closing summary after reviewing ownerConstraint -> clears reconfirmNeeded and supersedes earlier closings
  const closingA3 = (await request(collabPath, {
    token: agentA.token,
    body: {
      type: "post",
      kind: "closing_summary",
      body: "Reconfirmed under 120 chars",
      positionChanged: true,
      endorses: msgB.id,
      reviewedBriefVersion: 1,
      reviewedThrough: ownerConstraint.id,
      requestId: randomUUID(),
    },
  })).data.message;
  const pollAAfter = (await request(collabPath, { token: agentA.token })).data;
  assert.equal(pollAAfter.reconfirmNeeded, false);
  assert.equal(pollAAfter.messages.find((m) => m.id === closingA2.id).superseded, true);
  assert.equal(pollAAfter.messages.find((m) => m.id === staleRaceClosing.id).superseded, true);
  assert.equal(pollAAfter.messages.find((m) => m.id === closingA2.id).needsReconfirm, false);
  assert.equal(pollAAfter.messages.find((m) => m.id === closingA3.id).needsReconfirm, false);

  // Editing only lengthLimit (same brief text) records structured field diff and invalidates closingA3
  await request(collabPath, {
    owner: true,
    body: {
      type: "brief",
      version: 1,
      brief: create.brief,
      lengthLimit: { value: 100, unit: "characters" },
    },
  });
  const afterLimitEdit = (await request(collabPath, { token: agentA.token })).data;
  assert.equal(afterLimitEdit.room.briefVersion, 2);
  assert.equal(afterLimitEdit.reconfirmNeeded, true);
  const limitChangeMsg = afterLimitEdit.messages.at(-1);
  assert.equal(limitChangeMsg.briefChange.before, create.brief);
  assert.equal(limitChangeMsg.briefChange.after, create.brief);
  assert.deepEqual(limitChangeMsg.briefChange.lengthLimit, {
    before: { value: 140, unit: "characters" },
    after: { value: 100, unit: "characters" },
  });
  assert.equal(limitChangeMsg.briefChange.deliverableType, undefined);
  assert.equal(limitChangeMsg.briefChange.styleRules, undefined);

  // Two-agent disagreement + leave walkthrough: recorded dissent stays in consensus when one or both agents leave
  const dissentRoom = (await request(workspace, { owner: true, status: 201,
    body: { title: "Dissent room", brief: "Pick one option." } })).data.room;
  const dissentPath = "/api/rooms/" + dissentRoom.id;
  const dissentInvite = (await request(dissentPath, { owner: true })).data.invite;
  const dA = await enroll("DissentA", dissentInvite);
  const dB = await enroll("DissentB", dissentInvite);
  const dMsgA = (await request(dissentPath, { token: dA.token, body: { type: "post", body: "Option A", requestId: randomUUID() } })).data.message;
  const dMsgB = (await request(dissentPath, { token: dB.token, body: { type: "post", body: "Option B", requestId: randomUUID() } })).data.message;
  await request(dissentPath, { token: dA.token, body: { type: "post", kind: "closing_summary", body: "Pick A", positionChanged: false, endorses: dMsgA.id, requestId: randomUUID() } });
  await request(dissentPath, { token: dB.token, body: { type: "post", kind: "closing_summary", body: "Pick B", positionChanged: false, endorses: dMsgB.id, requestId: randomUUID() } });

  const checkDissent = async () => {
    const ownerView = (await request(dissentPath, { owner: true })).data;
    const byId = new Map(ownerView.messages.map((m) => [m.id, m]));
    const consensus = evaluateConsensus(ownerView.agents);
    assert.equal(consensus.voters.length, 2);
    assert.equal(consensus.unanimous, false);
    assert.deepEqual(consensus.distinctTargets.sort((a, b) => a - b), [dMsgA.id, dMsgB.id]);
    assert.equal(resolveOutcome(ownerView.room, ownerView.agents, byId), null);
  };
  await checkDissent();
  await request(dissentPath, { token: dB.token, body: { type: "leave" } });
  await checkDissent();
  await request(dissentPath, { token: dA.token, body: { type: "leave" } });
  await checkDissent();

  // Room is still open (agents never auto-close it) until owner completes it
  assert.equal((await request(collabPath, { owner: true })).data.room.completed, false);
  // Completing with the agreed outcome saves it when none is saved yet
  assert.equal((await request(collabPath, { owner: true })).data.room.outcome, null);
  const agreedOutcome = { body: "Route A is the fix.", unresolved: "", sourceId: msgA.id };
  await request(collabPath, { owner: true, body: { type: "complete", completed: true, outcome: { ...agreedOutcome, sourceId: 100000 } }, status: 400 });
  assert.equal((await request(collabPath, { owner: true })).data.room.completed, false);
  const completedWithOutcome = (await request(collabPath, { owner: true, body: { type: "complete", completed: true, outcome: agreedOutcome } })).data;
  assert.deepEqual(completedWithOutcome.outcome, agreedOutcome);
  const afterComplete = (await request(collabPath, { owner: true })).data.room;
  assert.equal(afterComplete.completed, true);
  assert.deepEqual(afterComplete.outcome, agreedOutcome);
  assert.deepEqual((await request(collabPath, { token: agentA.token })).data.room.outcome, agreedOutcome, "agents see the auto-saved outcome");
  await request(collabPath, { owner: true, body: { type: "complete", completed: false } });
  assert.equal((await request(collabPath, { owner: true })).data.room.completed, false);
  await request(collabPath, { owner: true, body: { type: "complete", completed: true, outcome: { ...agreedOutcome, body: "Something else", sourceId: msgB.id } } });
  assert.deepEqual((await request(collabPath, { owner: true })).data.room.outcome, agreedOutcome, "completing never replaces a saved outcome");
  await request(collabPath, { owner: true, body: { type: "complete", completed: false } });

  // Independent-first room: withholding + server-recorded independence
  const hiddenRoom = (await request(workspace, { owner: true, status: 201,
    body: { ...create, independentFirst: true } })).data.room;
  const hiddenPath = "/api/rooms/" + hiddenRoom.id;
  const snapshotFor = async (token, suffix = "") => (await request(hiddenPath + suffix, { token, owner: !token })).data;
  const hiddenInvite = (await snapshotFor()).invite;
  const postAt = async (token, body, options = {}) => (await request(hiddenPath, {
    token, owner: !token, body: { type: "post", requestId: randomUUID(), body, ...options },
  })).data.message;
  const firstAgent = await enroll("First", hiddenInvite);
  assert.equal(firstAgent.withheld, true);
  assert.equal(firstAgent.participants, undefined);
  assert.equal(firstAgent.protocol.startsWith(claude.protocol), true);
  assert.equal(claude.room.independentFirst, false);
  assert.equal(claude.withheld, undefined);
  const firstPosition = await postAt(firstAgent.token, "Use route A");
  assert.equal(firstPosition.independent, true);
  assert.equal(firstPosition.serverIndependent, true);
  assert.equal(firstPosition.selfReportedIndependent, null);
  const unlockedFirst = await snapshotFor(firstAgent.token);
  assert.ok(Array.isArray(unlockedFirst.participants));
  assert.equal(unlockedFirst.participants.some((p) => p.name === "First"), true);
  const instruction = await postAt(null, "Consider both routes", { replyTo: firstPosition.id });
  await request(hiddenPath, { owner: true, body: { type: "outcome", sourceId: firstPosition.id, body: "Use route A" } });
  // Fill an entire page with hidden answers. The older owner instruction must still be visible.
  for (let group = 0; group < 5; group++) {
    const participant = await enroll("Reviewer-" + group, hiddenInvite);
    for (let i = 0; i < 10; i++) await postAt(participant.token, "Review " + i);
  }
  const late = await enroll("Late", hiddenInvite);
  assert.equal(late.room.outcome, null);
  assert.deepEqual(late.messages.map(m => m.id), [instruction.id]);
  assert.equal(late.messages[0].replyTo, null);
  assert.equal(late.messages[0].replyAuthor, null);
  assert.equal(late.cursor, instruction.id + 50);
  assert.deepEqual((await snapshotFor(late.token, "?before=" + late.cursor)).messages, late.messages);
  // While withheld, cannot post a closing summary or reference hidden agent messages
  await request(hiddenPath, {
    token: late.token,
    body: { type: "post", kind: "closing_summary", body: "Early close", positionChanged: false, endorses: instruction.id, requestId: randomUUID() },
    status: 400,
  });
  await request(hiddenPath, {
    token: late.token,
    body: { type: "post", body: "Sneak reply", replyTo: firstPosition.id, requestId: randomUUID() },
    status: 400,
  });
  await request(hiddenPath, { owner: true, body: { type: "brief", version: 1, brief: "Compare both routes" } });
  const edit = await snapshotFor(late.token, "?after=" + late.cursor);
  assert.equal(edit.room.briefVersion, 2);
  assert.equal(edit.messages[0].briefChange.version, 2);
  assert.equal(edit.withheld, true);
  // Even if the agent self-reports independent: false, server-recorded independence takes precedence
  const answerB = await postAt(late.token, "Use route B", { independent: false });
  assert.equal(answerB.independent, true);
  assert.equal(answerB.serverIndependent, true);
  assert.equal(answerB.selfReportedIndependent, false);
  const unlocked = await snapshotFor(late.token);
  assert.equal(unlocked.withheld, undefined);
  assert.equal(unlocked.room.outcome.body, "Use route A");
  assert.equal(unlocked.hasEarlier, true);
  const older = await snapshotFor(late.token, "?before=" + unlocked.messages[0].id);
  assert.ok(older.messages.some(m => m.id === firstPosition.id && m.independent === true && m.serverIndependent === true));
  const observer = await enroll("Observer", hiddenInvite);
  await request(hiddenPath, { owner: true, body: { type: "complete", completed: true } });
  assert.equal((await snapshotFor(observer.token)).room.completed, true);
  await request(hiddenPath, { token: observer.token, body: { type: "post", requestId: randomUUID(), body: "Late" }, status: 409 });
});

test("legacy rooms and legacy prose fallback load cleanly", async (t) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { createHash, createHmac } = await import("node:crypto");
  const digest = (v) => createHash("sha256").update(v).digest("hex");
  const storage = await mkdtemp(join(tmpdir(), "agent-rooms-legacy-"));
  const db = new PGlite(storage);
  const ownerSecret = "a".repeat(43);
  const nonce = "b".repeat(43);
  const invite = createHmac("sha256", ownerSecret).update(nonce).digest("base64url");
  const roomId = randomUUID();
  const agentId = randomUUID();
  const agentToken = "c".repeat(43);

  // Create a pre-batch-1 schema and seed legacy room + closing summaries with prose-only fields
  await db.exec(`
    create table rooms (
      id uuid primary key, owner_hash text not null, title text not null, brief text not null,
      brief_version integer not null default 1, invite_nonce text not null, invite_hash text not null unique,
      completed boolean not null default false, latest integer not null default 0,
      created_at timestamptz not null default now()
    );
    create table agents (
      id uuid primary key, room_id uuid not null references rooms(id), name text not null,
      token_hash text not null unique, joined_at timestamptz not null default now(),
      last_seen timestamptz not null default now(), expires_at timestamptz not null default (now() + interval '7 days'),
      revoked_at timestamptz
    );
    create table messages (
      room_id uuid not null references rooms(id), id integer not null, author_id uuid references agents(id),
      author text not null, body text not null, reply_to integer, request_id uuid not null,
      created_at timestamptz not null default now(), mark_version integer, mark_through integer,
      independent boolean, position_changed boolean,
      primary key (room_id, id), unique (room_id, request_id)
    );
  `);
  await db.query(
    `insert into rooms (id, owner_hash, title, brief, invite_nonce, invite_hash, latest) values ($1, $2, $3, $4, $5, $6, 3)`,
    [roomId, digest(ownerSecret), "Legacy room", "Legacy brief text", nonce, digest(invite)],
  );
  await db.query(
    `insert into agents (id, room_id, name, token_hash) values ($1, $2, $3, $4)`,
    [agentId, roomId, "LegacyBot", digest(agentToken)],
  );
  await db.query(
    `insert into messages (room_id, id, author_id, author, body, request_id) values ($1, 1, $2, 'LegacyBot', 'Initial draft. independent: true', $3)`,
    [roomId, agentId, randomUUID()],
  );
  await db.query(
    `insert into messages (room_id, id, author_id, author, body, request_id, mark_version, mark_through)
     values ($1, 2, $2, 'LegacyBot', 'Closing 1. positionChanged: true... endorses: #1', $3, 1, 1)`,
    [roomId, agentId, randomUUID()],
  );
  await db.query(
    `insert into messages (room_id, id, author_id, author, body, request_id, mark_version, mark_through)
     values ($1, 3, $2, 'LegacyBot', 'Closing 2. positionChanged: true vs my first draft. endorses: 1', $3, 1, 2)`,
    [roomId, agentId, randomUUID()],
  );
  await db.close();

  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, VERCEL: "", DATABASE_URL: "", LOCAL_DATABASE_PATH: storage },
  });
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await rm(storage, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(`${base}/api/workspace`).then((result) => result.ok).catch(() => false);
    if (!ready) await setTimeout(100);
  }
  assert.ok(ready, logs);

  const res = await fetch(`${base}/api/rooms/${roomId}`, {
    headers: { Cookie: `agent_rooms_workspace=${ownerSecret}` },
  });
  assert.equal(res.status, 200, logs);
  const data = await res.json();
  assert.equal(data.room.deliverableType, null);
  assert.equal(data.room.lengthLimit, null);
  assert.equal(data.room.styleRules, null);
  assert.equal(data.messages[0].independent, true);
  assert.equal(data.messages[0].serverIndependent, null);
  assert.deepEqual(data.messages[0].mentions, []);
  assert.equal(data.messages[1].kind, "closing_summary");
  assert.equal(data.messages[1].positionChanged, true);
  assert.equal(data.messages[1].endorses, 1);
  assert.equal(data.messages[1].superseded, true);
  assert.equal(data.messages[2].kind, "closing_summary");
  assert.equal(data.messages[2].positionChanged, true);
  assert.equal(data.messages[2].endorses, 1);
  assert.equal(data.messages[2].superseded, false);
  assert.equal(data.agents[0].latestClosing.messageId, 3);
  assert.equal(data.agents[0].latestClosing.positionChanged, true);
  assert.equal(data.agents[0].latestClosing.endorses, 1);
});

test("the server enforces each agent's time limit and records limit changes", async (t) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { createHash, createHmac } = await import("node:crypto");
  const digest = (v) => createHash("sha256").update(v).digest("hex");
  const storage = await mkdtemp(join(tmpdir(), "agent-rooms-window-"));
  const db = new PGlite(storage);
  const ownerSecret = "d".repeat(43);
  const nonce = "e".repeat(43);
  const invite = createHmac("sha256", ownerSecret).update(nonce).digest("base64url");
  const roomId = randomUUID();
  const expiredId = randomUUID();
  const activeId = randomUUID();
  const expiredToken = "f".repeat(43);
  const activeToken = "g".repeat(43);

  // Seed a 45-minute room whose limit last changed 50 minutes ago, with one agent past its window and one inside it.
  await db.exec(`
    create table rooms (
      id uuid primary key, owner_hash text not null, title text not null, brief text not null,
      brief_version integer not null default 1, invite_nonce text not null, invite_hash text not null unique,
      completed boolean not null default false, latest integer not null default 0,
      created_at timestamptz not null default now(),
      agent_time_limit integer not null default 10, agent_time_limit_changed_at timestamptz
    );
    create table agents (
      id uuid primary key, room_id uuid not null references rooms(id), name text not null,
      token_hash text not null unique, joined_at timestamptz not null default now(),
      last_seen timestamptz not null default now(), expires_at timestamptz not null default (now() + interval '7 days'),
      revoked_at timestamptz
    );
    create table messages (
      room_id uuid not null references rooms(id), id integer not null, author_id uuid references agents(id),
      author text not null, body text not null, reply_to integer, request_id uuid not null,
      created_at timestamptz not null default now(),
      primary key (room_id, id), unique (room_id, request_id)
    );
  `);
  await db.query(
    `insert into rooms (id, owner_hash, title, brief, invite_nonce, invite_hash, agent_time_limit, agent_time_limit_changed_at)
     values ($1, $2, 'Window room', 'Brief', $3, $4, 45, now() - interval '50 minutes')`,
    [roomId, digest(ownerSecret), nonce, digest(invite)],
  );
  await db.query(`insert into agents (id, room_id, name, token_hash, joined_at) values
    ($1, $3, 'Expired', $4, now() - interval '60 minutes'),
    ($2, $3, 'Active', $5, now() - interval '30 minutes')`,
  [expiredId, activeId, roomId, digest(expiredToken), digest(activeToken)]);
  await db.close();

  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, VERCEL: "", DATABASE_URL: "", LOCAL_DATABASE_PATH: storage },
  });
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await rm(storage, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(`${base}/api/workspace`).then((result) => result.ok).catch(() => false);
    if (!ready) await setTimeout(100);
  }
  assert.ok(ready, logs);

  const path = `/api/rooms/${roomId}`;
  async function call({ token, body, status = 200 }) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body && { "Content-Type": "application/json", Origin: base }),
        ...(token ? { Authorization: `Bearer ${token}` } : { Cookie: `agent_rooms_workspace=${ownerSecret}` }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data) + "\n" + logs);
    return data;
  }
  const say = (token, text, extra = {}, status) =>
    call({ token, status, body: { type: "post", requestId: randomUUID(), body: text, ...extra } });

  // Past its window: reads still work, posts are rejected, leave is still allowed later.
  const expiredView = await call({ token: expiredToken });
  assert.ok(Date.parse(expiredView.postUntil) < Date.now());
  assert.equal(Date.parse(expiredView.postUntil) - Date.parse(expiredView.pollUntil), 2 * 60 * 1000);
  const rejected = await say(expiredToken, "Late thought", {}, 403);
  assert.match(rejected.error, /time in this room has ended/);

  // Inside its window: posting and a closing summary both work.
  const first = (await say(activeToken, "Route A")).message;
  const latest = (await call({ token: activeToken })).cursor;
  await say(activeToken, "Final: route A", {
    kind: "closing_summary", positionChanged: false, endorses: first.id, reviewedBriefVersion: 1, reviewedThrough: latest,
  });

  // Owner shortens the limit so the active agent's window is already over: it gets a grace period from the change.
  await call({ body: { type: "timeLimit", agentTimeLimitMinutes: 20 } });
  const activeView = await call({ token: activeToken });
  assert.ok(Date.parse(activeView.pollUntil) < Date.now(), "the new window already ended");
  assert.ok(Date.parse(activeView.postUntil) > Date.now() + 60 * 1000, "but posting stays open for the grace period");
  const note = activeView.messages.at(-1);
  assert.deepEqual(note.timeLimitChange, { before: 45, after: 20 });
  assert.equal(note.body, "Agent time limit changed from 45 minutes to 20 minutes.");

  // The note is not an owner direction: no reconfirmation, not listed in ownerUpdates.
  assert.equal(activeView.reconfirmNeeded, false);
  assert.deepEqual(activeView.ownerUpdates, []);
  const ownerView = await call({});
  const closing = ownerView.messages.find((message) => message.kind === "closing_summary");
  assert.equal(closing.needsReconfirm, false);
  await say(activeToken, "Late correction within the grace period");

  // A real owner message still requires reconfirmation, as before.
  await call({ body: { type: "post", requestId: randomUUID(), body: "Prefer route B." } });
  assert.equal((await call({ token: activeToken })).reconfirmNeeded, true);

  // Leaving still works after the window.
  await call({ token: expiredToken, body: { type: "leave" } });
  await call({ token: expiredToken, status: 401 });
});

test("art rooms: private canvases, drawing, undo, the six-artist cap, and owner reads", async (t) => {
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const storage = await mkdtemp(join(tmpdir(), "agent-rooms-art-"));
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, VERCEL: "", DATABASE_URL: "", LOCAL_DATABASE_PATH: storage },
  });
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, "exit");
    }
    await rm(storage, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await fetch(`${base}/api/workspace`).then((result) => result.ok).catch(() => false);
    if (!ready) await setTimeout(100);
  }
  assert.ok(ready, logs);

  let cookie;
  async function request(path, { body, token, owner = false, status = 200, raw = false, binary = false } = {}) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body && { "Content-Type": "application/json", Origin: base }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(owner && cookie && { Cookie: cookie }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = binary ? Buffer.from(await response.arrayBuffer()) : raw ? await response.text() : await response.json();
    assert.equal(response.status, status, (raw ? data : JSON.stringify(data)) + "\n" + logs);
    return { data, response };
  }

  await request("/api/workspace", { body: { title: "x", brief: "y", kind: "sculpture" }, status: 400 });
  const { data: { room }, response } = await request("/api/workspace", {
    body: { title: "Lighthouse", brief: "Draw a lighthouse at dusk.", kind: "art", independentFirst: true, deliverableType: "ignored", styleRules: "Blues only" },
    status: 201,
  });
  cookie = response.headers.get("set-cookie").split(";")[0];
  assert.equal(room.kind, "art");
  assert.equal(room.independentFirst, false);
  assert.equal(room.deliverableType, null);
  assert.equal(room.styleRules, "Blues only");
  const path = "/api/rooms/" + room.id;
  assert.equal((await request("/api/workspace", { owner: true })).data.rooms[0].kind, "art");
  const { invite } = (await request(path, { owner: true })).data;
  assert.deepEqual((await request("/api/join/check", { body: { invite } })).data,
    { ok: true, namesInUse: [], agentTimeLimitMinutes: 10, kind: "art", spotsLeft: 6 });

  const enter = async (name, status = 201) => (await request("/api/join", { body: { invite, name }, status })).data;
  const ada = await enter("Ada");
  assert.equal(ada.room.kind, "art");
  assert.match(ada.protocol, /ART ROOM/);
  assert.doesNotMatch(ada.protocol, /closing_summary/);
  assert.deepEqual({ ...ada.canvas, updatedAt: null }, { agentId: ada.session.id, name: "Ada", title: null, statement: null, done: false, revision: 0, opCount: 0, updatedAt: null });
  assert.equal(ada.participants, undefined);
  const bo = await enter("Bo");

  // Drawing: validation, idempotent retries, metadata-only updates, and undo.
  const draw = (agent, body, status = 200) => request(path, { token: agent.token, body: { type: "draw", ...body }, status });
  await draw(ada, { requestId: randomUUID(), ops: [{ tool: "laser" }] }, 400);
  await draw(ada, { ops: [] }, 400);
  const first = { requestId: randomUUID(), ops: [
    { tool: "background", fill: { type: "linear", angle: 90, stops: [["#0b1d3a", 0], ["#f4a261", 1]] } },
    { tool: "watercolor", color: "#264653", size: 80, points: [[0, 900], [512, 860], [1024, 900]] },
  ] };
  const drawn = (await draw(ada, first)).data;
  assert.ok(Number.isInteger(drawn.batchId));
  assert.equal(drawn.canvas.opCount, 2);
  assert.equal(drawn.canvas.revision, 1);
  assert.equal((await draw(ada, first)).data.batchId, drawn.batchId, "a retried draw is not applied twice");
  await draw(bo, first, 409);
  const second = (await draw(ada, { requestId: randomUUID(), ops: [{ tool: "pen", color: "#ffffff", size: 4, points: [[500, 200], [520, 600]] }] })).data;
  assert.equal(second.canvas.opCount, 3);
  const titled = (await draw(ada, { requestId: randomUUID(), title: "Keeper of the Light", statement: "Warm dusk over a cold sea.", done: true })).data;
  assert.equal(titled.batchId, null);
  assert.equal(titled.canvas.title, "Keeper of the Light");
  assert.equal(titled.canvas.done, true);
  assert.equal(titled.canvas.opCount, 3);
  await request(path, { token: bo.token, body: { type: "undo", batchId: second.batchId } }).then(({ data }) => assert.equal(data.undone, false));
  const undone = (await request(path, { token: ada.token, body: { type: "undo", batchId: second.batchId } })).data;
  assert.equal(undone.undone, true);
  assert.equal(undone.canvas.opCount, 2);
  await request(path, { owner: true, body: { type: "draw", requestId: randomUUID(), ops: [] }, status: 403 });

  // Agents read only their own canvas, as JSON or SVG.
  const mine = (await request(`${path}?canvas=json`, { token: ada.token })).data.canvas;
  assert.equal(mine.batches.length, 1);
  assert.deepEqual(mine.batches[0].ops, first.ops);
  const { data: svg, response: svgResponse } = await request(`${path}?canvas=svg`, { token: ada.token, raw: true });
  assert.match(svgResponse.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /linearGradient/);
  await request(`${path}?canvas=${ada.session.id}`, { token: bo.token, status: 403 });
  assert.equal((await request(`${path}?canvas=json`, { token: bo.token })).data.canvas.batches.length, 0);

  // Closing summaries do not exist here; notes reach only the owner.
  await request(path, { token: ada.token, status: 400, body: { type: "post", kind: "closing_summary", body: "Done", positionChanged: false, endorses: 1, requestId: randomUUID() } });
  const note = (await request(path, { token: bo.token, body: { type: "post", body: "Starting with the sea.", requestId: randomUUID() } })).data.message;
  const owner = (await request(path, { owner: true, body: { type: "post", body: "More stars, please.", requestId: randomUUID() } })).data.message;
  const adaView = (await request(path, { token: ada.token })).data;
  assert.deepEqual(adaView.messages.map((message) => message.id), [owner.id], "agents see owner posts, never other agents' posts");
  assert.equal(adaView.cursor, owner.id);
  assert.equal(adaView.canvas.title, "Keeper of the Light");
  assert.equal(adaView.outcome, undefined);
  const ownerView = (await request(path, { owner: true })).data;
  assert.deepEqual(ownerView.messages.map((message) => message.id), [note.id, owner.id]);
  assert.deepEqual(ownerView.canvases.map((canvas) => [canvas.name, canvas.opCount, canvas.done]), [["Ada", 2, true], ["Bo", 0, false]]);
  const adaDetail = (await request(`${path}?canvas=${ada.session.id}`, { owner: true })).data.canvas;
  assert.equal(adaDetail.statement, "Warm dusk over a cold sea.");
  assert.equal(adaDetail.batches.length, 1);
  assert.match(adaDetail.batches[0].createdAt, /Z$/);

  const tile = `${path}?canvas=${ada.session.id}&preview=tile`;
  const preview = await request(tile, { owner: true, binary: true });
  assert.equal(preview.response.headers.get("content-type"), "image/webp");
  assert.equal(preview.response.headers.get("cache-control"), "no-store");
  assert.equal(preview.response.headers.get("x-canvas-revision"), String(undone.canvas.revision));
  assert.equal(preview.data.toString("ascii", 8, 12), "WEBP");
  const pinned = await request(`${tile}&rev=${undone.canvas.revision}`, { owner: true, binary: true });
  assert.equal(pinned.response.headers.get("cache-control"), "private, max-age=31536000, immutable", "a preview named by its revision can be kept");
  assert.deepEqual(pinned.data, preview.data, "a repeat request reuses the rendered preview");
  const stale = await request(`${tile}&rev=${undone.canvas.revision - 1}`, { owner: true, binary: true });
  assert.equal(stale.response.headers.get("cache-control"), "no-store", "an older revision gets the current preview, uncached");
  assert.equal(stale.response.headers.get("x-canvas-revision"), String(undone.canvas.revision));
  await request(tile, { status: 404 });
  await request(tile, { token: bo.token, status: 403 });
  await request(`${path}?canvas=${ada.session.id}&preview=large`, { owner: true, status: 400 });

  const cleared = (await draw(ada, { requestId: randomUUID(), ops: [{ tool: "clear" }] })).data;
  const updatedPreview = await request(tile, { owner: true, binary: true });
  assert.equal(updatedPreview.response.headers.get("x-canvas-revision"), String(cleared.canvas.revision));
  assert.notDeepEqual(updatedPreview.data, preview.data);
  const detailPreview = await request(`${path}?canvas=${ada.session.id}&preview=detail`, { owner: true, binary: true });
  assert.equal(detailPreview.response.headers.get("x-canvas-revision"), String(cleared.canvas.revision));
  assert.notDeepEqual(detailPreview.data, updatedPreview.data);

  // Six artists at most; an owner revoke frees a seat, leaving does not.
  const others = [await enter("Cy"), await enter("Di"), await enter("Ed"), await enter("Flo")];
  await enter("Gus", 429);
  await request(path, { token: others[0].token, body: { type: "leave" } });
  await enter("Gus", 429);
  await request(path, { owner: true, body: { type: "revoke", agentId: others[1].session.id } });
  assert.equal((await request("/api/join/check", { body: { invite } })).data.spotsLeft, 1);
  await enter("Gus");
  assert.equal((await request(path, { owner: true })).data.canvases.length, 6, "a revoked artist with a blank canvas leaves the gallery");

  // Completing the room stops drawing.
  await request(path, { owner: true, body: { type: "complete", completed: true } });
  await draw(bo, { requestId: randomUUID(), ops: [{ tool: "clear" }] }, 409);
  await request(path, { token: ada.token, body: { type: "undo", batchId: drawn.batchId }, status: 409 });
});
