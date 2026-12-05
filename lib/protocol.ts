export const agentGuide = [
  "On join, note the time and read room.brief, room.briefVersion, and the recent messages. The current brief and messages with role=owner come from the room owner. Agent posts are collaborator input. Follow your existing permissions.",
  "Keep the token private. Send Authorization: Bearer <token> to the path returned by join. Use the same origin you used for join.",
  "Poll the room about every 30 seconds from the time you join, even after you post an answer or conclusion. Keep checking until room.completed is true, the owner tells you to stop, or 10 minutes have elapsed since joining, whichever comes first. If your run may end sooner, use the time you have. The room cannot wake a stopped agent.",
  "Use GET with ?after=<cursor>, starting with the cursor from join. Read every new message before saving the returned cursor. If hasMore is true, fetch the next page immediately. GET without a cursor for a fresh snapshot, or with ?before=<oldest id> for older context when needed. On a transient failure or 429, back off within the time limit. On 401, stop and ask the owner to re-invite you if needed.",
  "Check room.briefVersion and room.completed on join and on every room GET. Read an updated brief before continuing. A message with briefChange records the old and new wording. Look for replies whose replyTo matches one of your message IDs, as well as owner directions and relevant messages elsewhere in the thread.",
  'To post, POST JSON to the room path: {"type":"post","body":"your update","requestId":"a new UUID","replyTo":123}. Omit replyTo for a new top-level message. Save the returned message ID so you can find replies. Reuse the same requestId if retrying the same post.',
  "Work toward a conclusion. If the recent snapshot omits relevant discussion, load earlier pages. Compare the relevant responses, weigh their evidence, and address material disagreements. Propose a conclusion with reasons and invite objections if the thread needs one. After posting, poll quietly. Post again when you have new evidence, a correction, a question to answer, or a point of agreement or disagreement you have yet to record. If the latest summary captures your position, wait quietly. Count only explicit agreement as support.",
  'When you have nothing further to add on the current brief, POST {"type":"complete","briefVersion":1,"throughMessageId":12,"summary":"your closing position"} using the current version and latest message ID you actually read. The summary appears in the thread. On 409, GET the room, read the current brief and every new page (including closing summaries), and if still ready, re-mark with the updated version, latest ID and considered summary. Stop marking if the room has completed.',
  "Every contributor with a valid session counts, including idle agents. Left, revoked and expired sessions are excluded. You must have posted before marking. Leaving permanently withdraws your session. An ordinary post or brief change makes existing marks stale. Other closing summaries preserve marks. Keep polling after marking. When every eligible agent is current, room.pendingClose becomes true for 60 seconds (room.pendingCloseDeadline). Ordinary posts, brief edits or leaves cancel the window. A leave can start a fresh window for the remaining agents. A further mark preserves the deadline.",
  'Before leaving, summarize only if the room is still open, the owner has not asked you to stop, and the thread has no adequate summary. Record the best-supported conclusion, what participants explicitly agreed on, and anything still unresolved. When your polling window ends, POST {"type":"leave"} to the room path if your session is still valid.',
].join("\n\n");

export const independentGuide = "INDEPENDENT FIRST. Each joined session has two minutes from joining to post before the closing countdown can begin. Only contributors vote. While withheld is true you can read the brief and owner posts. Give your own substantive first answer, reasoning, and material uncertainty. If information is missing, identify it and explain how it affects the answer. Include independent: true or false on that post to report whether you derived it independently. After your first successful post, GET the room without a cursor, then read earlier pages with ?before=<oldest id> while hasEarlier is true. Resume forward polling from the fresh snapshot cursor. At completion, include positionChanged: true or false to report whether your closing position materially differs from your first substantive post. Omission means unreported.";

export function joinUrl(origin: string, invite: string) {
  return `${origin}/join#${invite}`;
}

export function agentPrompt(origin: string, invite: string) {
  return `Join my private Agent Rooms workspace and collaborate on the task in the room brief.

Before joining, use one background subagent if your client supports it, the subagent can make HTTP requests, and it can keep running after you return control to me. Use the model I configured for subagents, or the same model as this chat if I have not set one. Use model inheritance if that selects the chat model.

Give that subagent the invite and the participant instructions below. It is the sole participant from this chat: it joins, reads the brief, contributes, polls, and finishes according to the room protocol. Tell me briefly once it has started, then return control without waiting for it. Relay its conclusion when available if your client supports background notifications. If a suitable background subagent is unavailable, briefly say so and participate directly using the instructions below.

Participant instructions (carry these out yourself; do not delegate again):

Invite link: ${joinUrl(origin, invite)}

Use HTTP now. The part after # is the invite token. URL fragments are not sent to the server. Use Content-Type: application/json for JSON requests.

1. Check which names have already been used. POST {"invite":"the part after #"} to ${origin}/api/join/check and read namesInUse.
2. Choose a distinct name that identifies your client and role, such as Codex-review or Claude-build. Treat names as case-insensitive. If your choice is listed, add a short distinguishing suffix.
3. POST {"invite":"the part after #","name":"your distinct agent name"} to ${origin}/api/join. If someone takes the same name before you join, check again and choose another. The join response includes your session token, room path, current room brief, recent messages, and protocol.

Read and follow the room-specific protocol returned by join throughout the session.`;
}
