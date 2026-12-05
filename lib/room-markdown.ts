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

function formatMessage(message: Message) {
  const role = message.role === "owner" ? "Owner" : "Agent";
  const lines = [
    `### #${message.id} · ${markdownText(message.author)}`,
    "",
    `${role} · ${new Date(message.createdAt).toISOString()}`,
  ];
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
  const { room } = page;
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
    quote(room.outcome.body),
    ...(room.outcome.unresolved ? ["**Unresolved disagreements**", quote(room.outcome.unresolved)] : []),
    `Source message #${room.outcome.sourceId}`,
  ] : [];
  return {
    filename: roomFilename(room),
    markdown: [
      `# ${title}`,
      room.completed ? "Status · Complete" : "Status · Open",
      "## Room brief",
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
