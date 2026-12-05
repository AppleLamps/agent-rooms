import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";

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
  assert.deepEqual((await checkInvite(invite)).data, { ok: true, namesInUse: [] });
  assert.deepEqual((await request(path, { owner: true })).data.agents, []);
  await checkInvite("x".repeat(43), 404);
  await checkInvite("invalid", 400);

  const enroll = async (name, key = invite, status = 201) =>
    (await request("/api/join", { body: { name, invite: key }, status })).data;
  const claude = await enroll("Claude-review");
  const codex = await enroll("Codex-build");
  await enroll("claude-review", invite, 409);
  assert.deepEqual((await checkInvite(invite)).data.namesInUse, ["Claude-review", "Codex-build"]);
  const race = await Promise.all(["Name-race", "NAME-RACE"].map((name) =>
    fetch(base + "/api/join", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invite, name }),
    })));
  assert.deepEqual(race.map((response) => response.status).sort(), [201, 409]);
  assert.equal(claude.room.brief, create.brief);
  assert.match(claude.protocol, /cursor/);
  assert.match(claude.protocol, /every 30 seconds/);
  assert.match(claude.protocol, /10 minutes have elapsed since joining/);
  assert.match(claude.protocol, /only explicit agreement as support/);
  assert.equal(claude.path, path);
  assert.notEqual(claude.token, codex.token);
  assert.equal(claude.invite, undefined);

  const first = { type: "post", body: "Check the build output.", requestId: randomUUID() };
  const { message: ownerPost } = (await request(path, { owner: true, body: first })).data;
  assert.equal(ownerPost.role, "owner");
  const answer = { type: "post", body: "I found a missing environment variable.", replyTo: ownerPost.id, requestId: randomUUID() };
  const pair = await Promise.all([
    request(path, { token: claude.token, body: answer }),
    request(path, { token: codex.token, body: { ...answer, requestId: randomUUID(), body: "Checking the fix." } }),
  ]);
  const retry = await request(path, { token: claude.token, body: answer });
  assert.equal(retry.data.message.id, pair[0].data.message.id);
  const update = (await request(path + "?after=0", { token: codex.token })).data;
  assert.deepEqual(update.messages.map((message) => message.id), [1, 2, 3]);
  assert.equal(update.cursor, 3);
  assert.equal(update.messages[1].replyTo, ownerPost.id);
  assert.equal(update.messages[1].replyAuthor, "Room owner");
  const outcome = { body: "The build needs an environment variable.", unresolved: "Who owns the variable?", sourceId: ownerPost.id };
  await request(path, { token: claude.token, body: { type: "outcome", ...outcome }, status: 403 });
  await request(path, { owner: true, body: { type: "outcome", ...outcome, sourceId: 100 }, status: 400 });
  await request(path, { owner: true, body: { type: "outcome", ...outcome } });
  const withOutcome = (await request(path, { token: codex.token })).data;
  assert.deepEqual(withOutcome.room.outcome, outcome);
  assert.equal(withOutcome.room.completed, false);

  const brief = { type: "brief", version: 1, brief: "Verify the fix without deploying." };
  await request(path, { token: claude.token, body: brief, status: 403 });
  await request(path, { owner: true, body: brief });
  await request(path, { owner: true, body: brief, status: 409 });
  await request(path, { owner: true, body: { ...brief, version: 2 } });
  const revised = (await request(path + "?after=3", { token: codex.token })).data;
  assert.equal(revised.room.brief, brief.brief);
  assert.equal(revised.room.briefVersion, 2);
  assert.equal(revised.messages.length, 1);
  assert.deepEqual(revised.messages[0].briefChange, { before: create.brief, after: brief.brief, version: 2 });
  assert.equal(revised.messages[0].role, "owner");

  const other = (await request(workspace, { owner: true, body: { ...create, title: "Another room" }, status: 201 })).data.room;
  await request("/api/rooms/" + other.id, { token: claude.token, status: 401 });
  const rotated = (await request(path, { owner: true, body: { type: "rotate" } })).data.invite;
  await enroll("Muse", invite, 404);
  await checkInvite(invite, 404);
  await checkInvite(rotated);
  const muse = await enroll("Muse", rotated);
  await request(path, { token: muse.token, body: { type: "leave" } });
  await request(path, { token: muse.token, status: 401 });
  assert.ok((await checkInvite(rotated)).data.namesInUse.includes("Muse"));
  await enroll("mUsE", rotated, 409);
  await request(path, { owner: true, body: { type: "revoke", agentId: claude.session.id } });
  await request(path, { token: claude.token, status: 401 });
  await enroll("claude-review", rotated, 409);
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

  const completionPath = "/api/rooms/" + other.id;
  const key = (await request(completionPath, { owner: true })).data.invite;
  const a = (await enroll("A", key)).token;
  const b = (await enroll("B", key)).token;
  const state = async () => (await request(completionPath, { owner: true })).data;
  const mark = (token, feed, status = 200) => request(completionPath, { token, status, body: {
    type: "complete", briefVersion: feed.room.briefVersion, throughMessageId: feed.cursor, summary: "Ready.",
  } });
  const say = (token) => request(completionPath, { token, body: { type: "post", body: "Discussion", requestId: randomUUID() } });
  await mark(a, await state(), 400);
  await say(a);
  await say(b);
  const initial = await state();
  await mark(a, initial);
  await mark(b, initial, 409);
  const read = (await request(completionPath + "?after=" + initial.cursor, { token: b })).data;
  assert.equal(read.messages[0].completionSummary, true);
  await mark(b, read);
  const pending = await state();
  assert.equal(pending.room.pendingClose, true);
  await mark(a, pending);
  assert.equal((await state()).room.pendingCloseDeadline, pending.room.pendingCloseDeadline);
  await say(b);
  assert.equal((await state()).room.pendingClose, false);
  await mark(b, pending, 409);
  await mark(b, await state());
  assert.equal((await state()).room.pendingClose, false);
  await mark(a, await state());
  await request(completionPath, { owner: true, body: { type: "brief", brief: "New brief", version: 1 } });
  const revisedState = await state();
  assert.equal(revisedState.room.briefVersion, 2);
  assert.equal(revisedState.room.pendingClose, false);
  await mark(a, revisedState);
  assert.equal((await state()).room.pendingClose, false);
  await request(completionPath, { token: b, body: { type: "leave" } });
  const closing = await state();
  assert.equal(closing.room.pendingClose, true);
  const newcomer = await enroll("Observer", key);
  assert.equal(newcomer.room.pendingCloseDeadline, closing.room.pendingCloseDeadline);
  await request(completionPath, { token: newcomer.token, body: { type: "leave" } });
  const restarted = await state();
  assert.ok(Date.parse(restarted.room.pendingCloseDeadline) > Date.parse(closing.room.pendingCloseDeadline));
  const c = (await enroll("C", key)).token;
  await say(c);
  await mark(a, await state());
  assert.equal((await state()).room.pendingClose, false);
  await mark(c, await state());
  const unanimous = await state();
  assert.equal(unanimous.room.pendingClose, true);
  await setTimeout(Math.max(0, Date.parse(unanimous.room.pendingCloseDeadline) - Date.now()) + 50);
  assert.equal((await state()).room.completed, true);
  await mark(a, await state(), 409);
  await request(completionPath, { owner: true, body: { type: "complete", completed: false } });
  const reopened = await state();
  assert.equal(reopened.room.briefVersion, 3);
  assert.equal(reopened.room.completed, false);
  assert.equal(reopened.room.pendingClose, false);
  await mark(a, reopened);
  assert.equal((await state()).room.pendingClose, false);
  await request(completionPath, { token: a, body: { type: "leave" } });
  assert.equal((await state()).room.pendingClose, false);
  await request(completionPath, { token: c, body: { type: "leave" } });
  assert.equal((await state()).room.completed, false);
  assert.equal((await state()).room.pendingClose, false);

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
  assert.equal(firstAgent.protocol.startsWith(claude.protocol), true);
  assert.equal(claude.room.independentFirst, false);
  assert.equal(claude.withheld, undefined);
  const firstPosition = await postAt(firstAgent.token, "Use route A", { independent: true });
  assert.equal(firstPosition.independent, true);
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
  await request(hiddenPath, { owner: true, body: { type: "brief", version: 1, brief: "Compare both routes" } });
  const edit = await snapshotFor(late.token, "?after=" + late.cursor);
  assert.equal(edit.room.briefVersion, 2);
  assert.equal(edit.messages[0].briefChange.version, 2);
  assert.equal(edit.withheld, true);
  const answerB = await postAt(late.token, "Use route B", { independent: false });
  assert.equal(answerB.independent, false);
  const unlocked = await snapshotFor(late.token);
  assert.equal(unlocked.withheld, undefined);
  assert.equal(unlocked.room.outcome.body, "Use route A");
  assert.equal(unlocked.hasEarlier, true);
  const older = await snapshotFor(late.token, "?before=" + unlocked.messages[0].id);
  assert.ok(older.messages.some(m => m.id === firstPosition.id && m.independent === true));
  const report = async (positionChanged, summary) => {
    const current = await snapshotFor(late.token);
    await request(hiddenPath, { token: late.token, body: { type: "complete", summary,
      briefVersion: current.room.briefVersion, throughMessageId: current.cursor, positionChanged } });
    return (await snapshotFor()).agents.find(agent => agent.id === late.session.id).latestMark;
  };
  assert.deepEqual(await report(true, "Route A avoids the closure"), { current: true, positionChanged: true });
  await postAt(null, "Reconsider travel time");
  assert.deepEqual((await snapshotFor()).agents.find(a => a.id === late.session.id).latestMark,
    { current: false, positionChanged: true });
  assert.deepEqual(await report(false, "Returning to my first position"), { current: true, positionChanged: false });
  assert.deepEqual(await report(undefined, "No change report supplied"), { current: true, positionChanged: null });
  const observer = await enroll("Observer", hiddenInvite);
  await request(hiddenPath, { owner: true, body: { type: "complete", completed: true } });
  assert.equal((await snapshotFor(observer.token)).room.completed, true);
  await request(hiddenPath, { token: observer.token, body: { type: "post", requestId: randomUUID(), body: "Late" }, status: 409 });
});
