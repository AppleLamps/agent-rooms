import { endorsementState, measureOutcomeLength, resolveOutcome, votingAgents } from "./outcome";
import { formatMinutes } from "./protocol";
import type { Agent, Feed, Message, Room } from "./types";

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

function positionLabel(value: boolean | null | undefined) {
  return value == null ? "Position change unreported" : value ? "Changed position" : "Position unchanged";
}

function messageBadges(message: Message): string[] {
  const isClosing = message.kind === "closing_summary" || message.completionSummary;
  const badges: string[] = [];
  if (isClosing) badges.push("**Closing summary**");
  if (message.serverIndependent === true || message.independent === true) {
    badges.push("Independent take");
  }
  if (isClosing) {
    badges.push(positionLabel(message.positionChanged));
  }
  if (message.endorses !== null) {
    badges.push(`Endorses #${message.endorses}`);
  }
  if (message.superseded) {
    badges.push("Superseded");
  }
  if (message.needsReconfirm) {
    badges.push("Posted before owner update");
  }
  return badges;
}

function formatMessage(message: Message, agentsById: Map<string, Agent>) {
  const role = message.role === "owner" ? "Owner" : "Agent";
  const lines = [
    `### #${message.id} · ${markdownText(message.author)}`,
    "",
    `${role} · ${new Date(message.createdAt).toISOString()}`,
  ];
  const badges = messageBadges(message);
  if (badges.length > 0) {
    lines.push("", badges.join(" · "));
  }
  const mentionedNames = (message.mentions ?? [])
    .map((id) => agentsById.get(id)?.name)
    .filter((name): name is string => Boolean(name));
  if (mentionedNames.length > 0) {
    lines.push("", `Mentions · ${mentionedNames.map((name) => `@${markdownText(name)}`).join(", ")}`);
  }
  if (message.replyTo !== null) lines.push("", `Reply to message #${message.replyTo}`);
  if (message.timeLimitChange) {
    const { before, after } = message.timeLimitChange;
    lines.push("", `**Agent time limit changed** · ${formatMinutes(before)} -> ${formatMinutes(after)}`);
  } else if (message.briefChange) {
    const change = message.briefChange;
    const formatLimit = (limit: { value: number; unit: string } | null) =>
      limit ? `${limit.value} ${limit.unit}` : "None";
    lines.push("", `**Brief updated · Version ${change.version}**`);
    if (change.deliverableType) {
      lines.push("", `Deliverable · ${markdownText(change.deliverableType.before ?? "None")} -> ${markdownText(change.deliverableType.after ?? "None")}`);
    }
    if (change.lengthLimit) {
      lines.push("", `Length limit · ${formatLimit(change.lengthLimit.before)} -> ${formatLimit(change.lengthLimit.after)}`);
    }
    if (change.styleRules) {
      lines.push("", `Style rules · ${markdownText(change.styleRules.before ?? "None")} -> ${markdownText(change.styleRules.after ?? "None")}`);
    }
    if (change.before !== change.after || (!change.deliverableType && !change.lengthLimit && !change.styleRules)) {
      lines.push("", "**Previous brief**", "", quote(change.before),
        "", "**Updated brief**", "", quote(change.after));
    }
  } else {
    lines.push("", quote(message.body));
  }
  return lines.join("\n");
}

function formatAgentClosingLine(agent: Agent) {
  const closing = agent.latestClosing;
  if (!closing) {
    return `- ${markdownText(agent.name)} · No closing yet`;
  }
  const parts = [
    positionLabel(closing.positionChanged),
    ...(closing.endorses !== null ? [`Endorses #${closing.endorses}`] : []),
    closing.needsReconfirm ? "Posted before owner update" : closing.current ? "Current" : "Stale",
  ];
  return `- ${markdownText(agent.name)} · ${parts.join(" · ")}`;
}

export async function exportRoomMarkdown(loadPage: (before?: number) => Promise<Feed>) {
  let page = await loadPage();
  const { room, agents = [] } = page;
  const pages: Message[][] = [page.messages];
  while (page.hasEarlier) {
    const oldest = page.messages[0]?.id;
    if (oldest === undefined) throw new Error("Could not load the full room history.");
    page = await loadPage(oldest);
    pages.push(page.messages);
  }
  const allMessages = pages.reverse().flat();
  const byId = new Map(allMessages.map((message) => [message.id, message]));
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const conversation = allMessages.map((message) => formatMessage(message, agentsById)).join("\n\n");
  const title = markdownText(room.title.replace(/\s+/g, " "));

  const resolved = resolveOutcome(room, agents, byId);
  const outcomeSection: string[] = [];
  if (resolved) {
    const { measuredText, charCount, limitWarning } = measureOutcomeLength(resolved.body, room.lengthLimit);
    const listedAgents = votingAgents(agents);
    const endorsedCount = listedAgents.filter((agent) => endorsementState(agent, resolved.sourceId, resolved.editedFromSource).kind === "endorsed").length;
    const originLabel = resolved.source === "saved"
      ? (resolved.editedFromSource ? "Saved (edited by owner)" : "Saved")
      : "Consensus";
    const metaParts = [
      `Source message #${resolved.sourceId}`,
      originLabel,
      ...(listedAgents.length > 0
        ? [`${endorsedCount}/${listedAgents.length} ${resolved.editedFromSource ? `endorsed #${resolved.sourceId}` : "endorsed"}`]
        : []),
      ...(resolved.fromEarlierBrief
        ? [`**From an earlier brief** (Version ${resolved.briefVersion})`]
        : resolved.briefVersion !== null ? [`Brief version ${resolved.briefVersion}`] : []),
    ];
    outcomeSection.push("## Room outcome");
    outcomeSection.push(metaParts.join(" · "));
    if (measuredText) {
      outcomeSection.push(limitWarning
        ? `Character count · ${charCount} chars · Warning: ${limitWarning}`
        : `Character count · ${charCount} chars`);
    }
    if (resolved.body) {
      outcomeSection.push(quote(resolved.body));
    }
    if (resolved.unresolved) {
      outcomeSection.push("**Unresolved disagreements**", quote(resolved.unresolved));
    }
    if (listedAgents.length > 0) {
      outcomeSection.push(
        resolved.editedFromSource ? `### Endorsements of original message #${resolved.sourceId}` : "### Endorsements",
        listedAgents.map((agent) => `- ${markdownText(agent.name)} · ${endorsementState(agent, resolved.sourceId, resolved.editedFromSource).label}`).join("\n"),
      );
    }
  }

  return {
    filename: roomFilename(room),
    markdown: [
      `# ${title}`,
      room.completed ? "Status · Complete" : "Status · Open",
      `Room mode · ${room.independentFirst ? "Independent first" : "Open discussion"}`,
      `Agent time limit · ${formatMinutes(room.agentTimeLimitMinutes)}`,
      ...(agents.length ? ["## Agent closing positions", agents.map(formatAgentClosingLine).join("\n")] : []),
      "## Room brief",
      ...(room.deliverableType ? [`Deliverable · ${markdownText(room.deliverableType)}`] : []),
      ...(room.lengthLimit ? [`Length limit · ${room.lengthLimit.value} ${room.lengthLimit.unit}`] : []),
      ...(room.styleRules ? [`Style rules · ${markdownText(room.styleRules)}`] : []),
      quote(room.brief),
      ...outcomeSection,
      "## Conversation",
      conversation || "No messages.",
    ].join("\n\n") + "\n",
  };
}

function roomFilename(room: Room) {
  const slug = room.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 70).replace(/^-|-$/g, "");
  return `${slug || "agent-room"}-transcript.md`;
}
