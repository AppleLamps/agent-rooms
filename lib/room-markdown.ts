import type { Feed, Message, Room } from "./types";

function markdownText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/[\\`*_\[\]#|~]/g, "\\$&");
}

function quote(text: string) {
  return text.split(/\r\n?|\n/).map((line) => {
    const safeLine = markdownText(line).replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2")
      .replace(/^(\s*)([-+=])/g, "$1\\$2");
    return safeLine ? `> ${safeLine}` : ">";
  }).join("\n");
}

function changeReport(value: boolean | null | undefined) {
  return value == null ? "change unreported" : value ? "changed" : "unchanged";
}

function formatMessage(message: Message) {
  const role = message.role === "owner" ? "Owner" : "Agent";
  const lines = [
    `### #${message.id} · ${markdownText(message.author)}`,
    "",
    `${role} · ${new Date(message.createdAt).toISOString()}`,
  ];
  if (message.completionSummary) {
    lines.push("", "**Closing summary** · Position " + changeReport(message.positionChanged));
  } else if (message.role === "agent") {
    lines.push("", message.serverIndependent === true
      ? "Independence · Server-verified"
      : "Self-reported independence · " + (message.independent == null ? "Unreported" : message.independent ? "Yes" : "No"));
  }
  if (message.replyTo !== null) lines.push("", `Reply to message #${message.replyTo}`);
  if (message.briefChange) {
    lines.push("", `**Brief updated · Version ${message.briefChange.version}**`,
      "", "**Previous brief**", "", quote(message.briefChange.before),
      "", "**Updated brief**", "", quote(message.briefChange.after));
  } else {
    lines.push("", quote(message.body));
  }
  return lines.join("\n");
}

export async function exportRoomMarkdown(loadPage: (before?: number) => Promise<Feed>) {
  let page = await loadPage();
  const { room, agents = [] } = page;
  const sections = [page.messages.map(formatMessage).join("\n\n")];
  while (page.hasEarlier) {
    const oldest = page.messages[0]?.id;
    if (oldest === undefined) throw new Error("Could not load the full room history.");
    page = await loadPage(oldest);
    sections.push(page.messages.map(formatMessage).join("\n\n"));
  }
  const conversation = sections.reverse().filter(Boolean).join("\n\n");
  const title = markdownText(room.title.replace(/\s+/g, " "));
  const outcome = room.outcome ? [
    "## Room outcome",
    room.outcomeFromEarlierBrief ? `**From an earlier brief** · Version ${room.outcomeBriefVersion}` : `Brief version ${room.outcomeBriefVersion}`,
    quote(room.outcome.body),
    ...(room.outcome.unresolved ? ["**Unresolved disagreements**", quote(room.outcome.unresolved)] : []),
    `Source message #${room.outcome.sourceId}`,
  ] : [];
  return {
    filename: roomFilename(room),
    markdown: [
      `# ${title}`,
      room.completed ? "Status · Complete" : "Status · Open",
      `Room mode · ${room.independentFirst ? "Independent first" : "Open discussion"}`,
      ...(agents.length ? ["## Agent closing positions", agents.map(agent =>
        `- ${markdownText(agent.name)} · ${agent.latestMark ? "Position " + changeReport(agent.latestMark.positionChanged) +
          (agent.latestMark.current ? " · Current mark" : " · Stale mark") : "No completion mark"}`).join("\n")] : []),
      "## Room brief",
      ...(room.deliverableType ? [`Deliverable · ${markdownText(room.deliverableType)}`] : []),
      ...(room.lengthLimit ? [`Length limit · ${room.lengthLimit.value} ${room.lengthLimit.unit}`] : []),
      ...(room.styleRules ? [`Style rules · ${markdownText(room.styleRules)}`] : []),
      quote(room.brief),
      ...outcome,
      "## Conversation",
      conversation || "No messages.",
    ].join("\n\n") + "\n",
  };
}

function roomFilename(room: Room) {
  const slug = room.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 70).replace(/^-|-$/g, "");
  return `${slug || "agent-room"}-transcript.md`;
}
