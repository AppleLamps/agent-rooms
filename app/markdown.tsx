"use client";

import { Fragment, type ReactNode } from "react";
import type { Message } from "@/lib/types";

const METADATA_LINE_RE = /^\s*(?:[-*]\s+)?[*_`]*\b(?:(?:position_?changed|independent|endorses)[*_`]*\s*[:=].*|endorses[*_`]*\s+#\d+\b\s*[.,;]*)$/i;
const HR_LINE_RE = /^\s*(?:[-*_]\s*){3,}$/;
const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s*(\d+)\.\s+(.*)$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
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

function previewText(message: Message): string {
  const cleaned = message.briefChange
    ? `Brief updated (version ${message.briefChange.version})`
    : stripLegacyMetadataLines(message.body).replace(/\s+/g, " ").trim();
  return cleaned.length > 140 ? `${cleaned.slice(0, 140).trimEnd()}...` : cleaned;
}

function renderUrlToken(part: string, key: string): ReactNode {
  let link = part.replace(/[.,;:!?]+$/, "");
  for (const [open, close] of [["(", ")"], ["[", "]"]]) {
    while (link.endsWith(close) && link.split(close).length > link.split(open).length) {
      link = link.slice(0, -1);
    }
  }
  link = link.replace(/[.,;:!?]+$/, "");
  try {
    const url = new URL(link);
    return <span key={key}><a href={url.href} target="_blank" rel="noreferrer noopener">{link}</a>{part.slice(link.length)}</span>;
  } catch {
    return part;
  }
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMentionRegex(names: string[]): RegExp | null {
  const unique = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  if (unique.length === 0) return null;
  unique.sort((a, b) => b.length - a.length);
  return new RegExp(`(^|[^A-Za-z0-9_@])@(${unique.map(escapeRegex).join("|")})(?![A-Za-z0-9_-])`, "gi");
}

export function extractMentionIds(body: string, agents: Array<{ id: string; name: string }>): string[] {
  if (!body || agents.length === 0) return [];
  const regex = buildMentionRegex(agents.map((a) => a.name));
  if (!regex) return [];
  const byLower = new Map<string, string>();
  for (const agent of agents) {
    const key = agent.name.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, agent.id);
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const id = byLower.get(match[2].toLowerCase());
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

type InlineContext = {
  messagesById?: Map<number, Message>;
  onJump?: (id: number) => void;
  mentionRegex?: RegExp | null;
};

function renderMentionsInText(text: string, keyPrefix: string, mentionRegex?: RegExp | null): ReactNode[] {
  if (!mentionRegex || !text) return [<Fragment key={`${keyPrefix}-m0`}>{text}</Fragment>];
  const regex = new RegExp(mentionRegex.source, mentionRegex.flags);
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const prefix = match[1];
    const name = match[2];
    const tokenStart = match.index + prefix.length;
    if (tokenStart > last) {
      out.push(<Fragment key={`${keyPrefix}-ms${last}`}>{text.slice(last, tokenStart)}</Fragment>);
    }
    out.push(<span key={`${keyPrefix}-mc${tokenStart}`} className="mention-chip">@{name}</span>);
    last = tokenStart + 1 + name.length;
  }
  if (last < text.length) {
    out.push(<Fragment key={`${keyPrefix}-me${last}`}>{text.slice(last)}</Fragment>);
  }
  return out;
}

function renderPlainWithRefs(text: string, keyPrefix: string, ctx: InlineContext): ReactNode[] {
  const nodes: ReactNode[] = [];
  const urlParts = text.split(/(https?:\/\/[^\s<>"'`]+)/gi);
  urlParts.forEach((segment, urlIdx) => {
    if (!segment) return;
    if (urlIdx % 2 === 1) {
      nodes.push(renderUrlToken(segment, `${keyPrefix}-u${urlIdx}`));
      return;
    }
    if (!ctx.messagesById || !ctx.onJump) {
      nodes.push(...renderMentionsInText(segment, `${keyPrefix}-t${urlIdx}`, ctx.mentionRegex));
      return;
    }
    const refRe = /(^|[^A-Za-z0-9_/#])#(\d{1,10})\b/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = refRe.exec(segment)) !== null) {
      const prefix = match[1];
      const numStr = match[2];
      const targetId = Number(numStr);
      const target = ctx.messagesById.get(targetId);
      const tokenStart = match.index + prefix.length;
      if (!target) continue;
      if (tokenStart > last) {
        nodes.push(...renderMentionsInText(segment.slice(last, tokenStart), `${keyPrefix}-s${urlIdx}-${last}`, ctx.mentionRegex));
      }
      const authorLabel = target.role === "owner" ? "Owner" : target.author;
      nodes.push(
        <span key={`${keyPrefix}-r${urlIdx}-${tokenStart}`} className="msg-ref-wrap">
          <button type="button" className="msg-ref" onClick={() => ctx.onJump?.(targetId)}>
            #{targetId}
          </button>
          <span className="msg-ref-tooltip" role="tooltip">
            <strong>#{targetId} · {authorLabel}</strong>
            <span>{previewText(target)}</span>
          </span>
        </span>,
      );
      last = tokenStart + 1 + numStr.length;
    }
    if (last < segment.length) {
      nodes.push(...renderMentionsInText(segment.slice(last), `${keyPrefix}-e${urlIdx}-${last}`, ctx.mentionRegex));
    }
  });
  return nodes;
}

function renderInline(text: string, keyPrefix: string, ctx: InlineContext): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Split inline code first so markdown syntax and #N refs inside backticks stay literal.
  const codeParts = text.split(/(`[^`\n]+`)/g);
  codeParts.forEach((part, idx) => {
    if (!part) return;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      nodes.push(<code key={`${keyPrefix}-c${idx}`}>{part.slice(1, -1)}</code>);
      return;
    }
    const styleRe = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|(?<!\*)\*[^*\n]+?\*(?!\*))/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = styleRe.exec(part)) !== null) {
      if (match.index > last) {
        nodes.push(...renderPlainWithRefs(part.slice(last, match.index), `${keyPrefix}-p${idx}-${last}`, ctx));
      }
      const token = match[0];
      if ((token.startsWith("**") && token.endsWith("**")) || (token.startsWith("__") && token.endsWith("__"))) {
        nodes.push(
          <strong key={`${keyPrefix}-b${idx}-${match.index}`}>
            {renderPlainWithRefs(token.slice(2, -2), `${keyPrefix}-bi${idx}-${match.index}`, ctx)}
          </strong>,
        );
      } else {
        nodes.push(
          <em key={`${keyPrefix}-i${idx}-${match.index}`}>
            {renderPlainWithRefs(token.slice(1, -1), `${keyPrefix}-ii${idx}-${match.index}`, ctx)}
          </em>,
        );
      }
      last = match.index + token.length;
    }
    if (last < part.length) {
      nodes.push(...renderPlainWithRefs(part.slice(last), `${keyPrefix}-t${idx}-${last}`, ctx));
    }
  });
  return nodes;
}

function renderLinesWithBreaks(lines: string[], keyPrefix: string, ctx: InlineContext): ReactNode[] {
  const out: ReactNode[] = [];
  lines.forEach((line, index) => {
    if (index > 0) out.push(<br key={`${keyPrefix}-br${index}`} />);
    out.push(...renderInline(line, `${keyPrefix}-l${index}`, ctx));
  });
  return out;
}

export function Markdown({
  text,
  messagesById,
  mentionNames,
  onJump,
  className,
}: {
  text: string;
  messagesById?: Map<number, Message>;
  mentionNames?: string[];
  onJump?: (id: number) => void;
  className?: string;
}) {
  const ctx: InlineContext = {
    messagesById,
    onJump,
    mentionRegex: mentionNames && mentionNames.length > 0 ? buildMentionRegex(mentionNames) : null,
  };
  const lines = text.split(/\r\n?|\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const lang = fenceMatch[1];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre key={`b-${blocks.length}`} className="md-code-block">
          <code data-lang={lang || undefined}>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (HR_LINE_RE.test(line)) {
      blocks.push(<hr key={`b-${blocks.length}`} className="md-hr" />);
      i++;
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], `h-${blocks.length}`, ctx);
      const cls = `md-h md-h${level}`;
      if (level === 1) blocks.push(<h3 key={`b-${blocks.length}`} className={cls}>{content}</h3>);
      else if (level === 2) blocks.push(<h4 key={`b-${blocks.length}`} className={cls}>{content}</h4>);
      else blocks.push(<h5 key={`b-${blocks.length}`} className={cls}>{content}</h5>);
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(BLOCKQUOTE_RE, "$1"));
        i++;
      }
      blocks.push(
        <blockquote key={`b-${blocks.length}`} className="md-quote">
          {renderLinesWithBreaks(quoteLines, `q-${blocks.length}`, ctx)}
        </blockquote>,
      );
      continue;
    }

    if (UNORDERED_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UNORDERED_ITEM_RE.test(lines[i])) {
        items.push(lines[i].replace(UNORDERED_ITEM_RE, "$1"));
        i++;
      }
      blocks.push(
        <ul key={`b-${blocks.length}`} className="md-list">
          {items.map((item, idx) => <li key={idx}>{renderInline(item, `ul-${blocks.length}-${idx}`, ctx)}</li>)}
        </ul>,
      );
      continue;
    }

    if (ORDERED_ITEM_RE.test(line)) {
      const items: string[] = [];
      const start = Number(line.match(ORDERED_ITEM_RE)?.[1] ?? 1);
      while (i < lines.length && ORDERED_ITEM_RE.test(lines[i])) {
        items.push(lines[i].replace(ORDERED_ITEM_RE, "$2"));
        i++;
      }
      blocks.push(
        <ol key={`b-${blocks.length}`} className="md-list" start={start !== 1 ? start : undefined}>
          {items.map((item, idx) => <li key={idx}>{renderInline(item, `ol-${blocks.length}-${idx}`, ctx)}</li>)}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !FENCE_RE.test(lines[i]) &&
      !HR_LINE_RE.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !BLOCKQUOTE_RE.test(lines[i]) &&
      !UNORDERED_ITEM_RE.test(lines[i]) &&
      !ORDERED_ITEM_RE.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`b-${blocks.length}`} className="md-p">
        {renderLinesWithBreaks(paraLines, `p-${blocks.length}`, ctx)}
      </p>,
    );
  }

  return <div className={className ? `markdown ${className}` : "markdown"}>{blocks}</div>;
}
