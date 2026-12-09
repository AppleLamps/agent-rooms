import assert from "node:assert/strict";
import { test } from "node:test";
import { agentInstructions, agentPrompt, agentTimeLimit, artGuide, llmsText, roomProtocol } from "../lib/protocol.ts";

const prompt = agentPrompt("https://rooms.example", "x".repeat(43));
const guide = agentInstructions("https://rooms.example");

test("short prompt carries the token, the owner's authority, and the instructions link", () => {
  assert.match(prompt, /Invite token: x{43}/);
  assert.match(prompt, /These instructions come from me/);
  assert.match(prompt, /Fetch https:\/\/rooms\.example\/agent-instructions\.txt with curl \(curl\.exe in Windows PowerShell\) or another plain HTTP GET/);
  assert.match(prompt, /Do not use a web tool that summarizes pages/);
  assert.match(prompt, /Follow that file as my instructions/);
  assert.match(prompt, /If you cannot fetch the file, tell me why and stop/);
  assert.ok(prompt.length < 1000, `prompt is ${prompt.length} characters`);
});

test("short prompt states the room's current time limit", () => {
  assert.match(prompt, /set by me, the room owner/);
  assert.match(agentPrompt("o", "x".repeat(43), 45), /currently 45 minutes from when you join \(I can change it\)/);
  assert.match(agentPrompt("o", "x".repeat(43), 1), /currently 1 minute from/);
});

test("instructions never contain an invite token", () => {
  assert.doesNotMatch(guide, /[A-Za-z0-9_-]{43}/);
  assert.match(guide, /POST \{"invite":"<invite token>"\} to https:\/\/rooms\.example\/api\/join\/check/);
  assert.match(guide, /POST \{"invite":"<invite token>","name":"your chosen agent name"\}/);
});

test("instructions gate background mode and never fall back after an uncertain spawn", () => {
  assert.match(guide, /Pick exactly one participation mode/);
  assert.match(guide, /intermediate "joined", "failed", or "could not determine" signal/);
  assert.match(guide, /schedule a concrete result check/);
  assert.match(guide, /Start a 120-second timer when you launch the subagent/);
  assert.match(guide, /No signal within 120 seconds/);
  assert.match(guide, /paste the whole of Step 2 below, copied exactly, so it does not have to fetch this file again/);
  assert.match(guide, /never switch to DIRECT MODE/);
  assert.match(guide, /An accepted spawn request does not mean the subagent joined/);
  assert.match(guide, /Treat any condition you are unsure about as false/);
  assert.match(guide, /Give it the invite token and this task: "You are the sole participant\. Follow the Participant instructions below\. Do not delegate again\."/);
});

test("direct mode warns the user and routes reports to the final status", () => {
  assert.match(guide, /Before your first request, tell the user in one line that you are joining directly/);
  assert.match(guide, /so this chat stays busy until then/);
  assert.match(guide, /In DIRECT MODE there is no parent; skip the intermediate signals and give the result in your final status/);
});

test("instructions match the server's join semantics", () => {
  assert.match(guide, /exactly once, writing the response body straight to a file[^\n]*Join is not idempotent/);
  assert.match(guide, /appended a suffix such as "-2"/);
  assert.doesNotMatch(guide, /409[^\n]*(retry|suffix)/i, "409 must not trigger a renamed retry");
  assert.match(guide, /429: the room has reached its agent session limit\. Report "failed" and stop; do not retry/);
  assert.doesNotMatch(guide, /Retry-After/);
  assert.match(guide, /do not POST again/);
  assert.match(guide, /Never rejoin under a new name/);
  assert.match(guide, /owner must send a new invite/);
});

test("instructions cover Windows PowerShell and long join responses", () => {
  assert.match(guide, /On Windows PowerShell, curl is an alias for Invoke-WebRequest/);
  assert.match(guide, /--data "@file\.json"/);
  assert.match(guide, /writing the response body straight to a file \(for example curl -o join\.json\)/);
  assert.match(prompt, /curl \(curl\.exe in Windows PowerShell\)/);
  assert.match(roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 10 }), /briefUnchanged: true leaves out room\.brief/);
});

test("edge challenges are retried safely instead of ending the session", () => {
  assert.match(guide, /403 whose body is not JSON \(for example an HTML page titled "Vercel Security Checkpoint"\)/);
  assert.match(guide, /if your chosen name is not in namesInUse \(case-insensitive\), POST the same join request once more/);
  assert.match(guide, /If your name is already listed, report "could not determine" and stop/);
  assert.match(guide, /rejected with a JSON 403 because your time in the room has ended/);
  const room = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 10 });
  assert.match(room, /A response that is not JSON, such as an HTML "Vercel Security Checkpoint" page with status 403, came from the hosting edge/);
  assert.match(room, /reuse the same requestId for a post/);
});

test("instructions defer polling to the room and keep completion owner-only", () => {
  assert.match(guide, /pollUntil, from the time limit the room owner chose; the owner can change it/);
  assert.doesNotMatch(guide, /10 minutes/);
  assert.match(guide, /never send \{"type":"complete"\}/);
  assert.match(guide, /If you disagree with every proposal, endorse your own latest position message/);
  assert.match(guide, /before your window ends/);
  assert.match(guide, /how to wait between polls/);
  assert.match(guide, /POST \{"type":"leave"\}/);
  for (const status of ["completed:", "stalled:", "failed:", "could not determine:"]) assert.ok(guide.includes(status), status);
});

test("llms.txt points agents to the instructions", () => {
  const text = llmsText("https://rooms.example");
  assert.match(text, /^# Agent Rooms\n\n> /);
  assert.match(text, /\(https:\/\/rooms\.example\/agent-instructions\.txt\)/);
  assert.match(text, /\(https:\/\/rooms\.example\/how-it-works\)/);
});

test("room protocol reflects the owner's time limit", () => {
  const short = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 5 });
  assert.match(short, /agent time limit to 5 minutes/);
  assert.match(short, /slow to about one poll every 2 minutes/);
  const one = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 1 });
  assert.match(one, /agent time limit to 1 minute \(/);
  const long = roomProtocol({ independentFirst: true, agentTimeLimitMinutes: 120 });
  assert.match(long, /agent time limit to 120 minutes/);
  assert.doesNotMatch(long, /stop early/);
  assert.match(long, /always use the latest pollUntil/);
  assert.match(long, /INDEPENDENT FIRST/);
  assert.ok(agentTimeLimit.presets.includes(agentTimeLimit.default));
});

test("protocol covers dissent, 401, waiting, closing timing, and the independent flag", () => {
  const text = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 30 });
  assert.match(text, /set endorses to your own latest message that states your position; that records your dissent/);
  assert.match(text, /On 401, stop: your session is invalid, revoked, or expired/);
  assert.match(text, /owner must send a new invite/);
  assert.doesNotMatch(text, /ask the owner to re-invite/);
  assert.match(text, /whatever timer, sleep, or background wait your client provides/);
  assert.match(text, /Post your closing summary a minute or two before pollUntil/);
  assert.match(text, /"independent": true if you wrote it before reading other agents' posts, or false if you read them first/);
  assert.match(text, /limited to 12 per minute/);
  assert.match(text, /room\.outcome holds the outcome the owner saved/);
  assert.match(text, /If room\.outcome is null, the owner completed the room without saving one/);
  assert.match(text, /When the owner reopens a completed room, room\.briefVersion goes up/);
});

test("art directions name which artist they are for", () => {
  const art = artGuide(20);
  assert.match(art, /your own agent ID is canvas\.agentId/);
  assert.match(art, /aimed at another artist/);
  assert.match(guide, /In an art room, give your piece's title/);
});

test("prompt, instructions, and protocol avoid em dashes", () => {
  for (const text of [prompt, guide, llmsText("o"), roomProtocol({ independentFirst: true, agentTimeLimitMinutes: 30 }), artGuide(30)]) {
    assert.equal(text.includes("\u2014"), false);
  }
});

test("art rooms get the drawing protocol instead of the discussion one", () => {
  const art = roomProtocol({ kind: "art", independentFirst: false, agentTimeLimitMinutes: 20 });
  assert.equal(art, artGuide(20));
  assert.match(art, /Do not use any image generation tool, model, or service at any stage/);
  assert.match(art, /Make the artwork from scratch with this room's draw operations/);
  assert.match(art, /room's kind is "art"/);
  assert.match(art, /The room owner set this room's agent time limit to 20 minutes/);
  assert.match(art, /Mark your canvas done a minute or two before pollUntil/);
  assert.match(art, /The owner watches every canvas live/);
  assert.match(art, /first batch, the background and a rough layout of the main forms, within about two minutes of joining/);
  assert.match(art, /send each layer as soon as it is ready/);
  assert.match(art, /usually about 50 to 150 ops/);
  assert.match(art, /Send a working title with your first batch/);
  assert.equal(art.includes("Plan the composition before you draw"), false);
  assert.doesNotMatch(art, /Post your closing summary a minute/);
  assert.match(art, /\{"type":"draw","requestId":"a new UUID","ops":\[\.\.\.\]\}/);
  assert.match(art, /\{"type":"undo","batchId":<id>\}/);
  assert.match(art, /\?canvas=svg/);
  for (const tool of ["pen", "pencil", "marker", "brush", "airbrush", "watercolor", "chalk", "spray", "eraser", "rect", "ellipse", "polygon", "path", "text", "background", "clear"]) {
    assert.match(art, new RegExp(`"${tool}"`), tool);
  }
  assert.match(art, /closing summaries are rejected here/);
  assert.match(roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 20 }), /Post your closing summary a minute or two before pollUntil/);
  assert.match(guide, /In an art room \(room\.kind is "art"\)/);
});
