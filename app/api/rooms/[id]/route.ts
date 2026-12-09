import { type NextRequest, NextResponse } from "next/server";
import { ApiError, browserWrite, cursor, field, input, json, optionalBoolean, optionalField, optionalLengthLimit, optionalTimeLimit, ownerToken, positiveInt, respond, uuid, validSecret } from "@/lib/http";
import { agentTimeLimit } from "@/lib/protocol";
import { ArtError, parseOps, renderSvg } from "@/lib/art";
import { type Action, readCanvas, useRoom } from "@/lib/rooms";
import type { MessageKind } from "@/lib/types";

type Route = { params: Promise<{ id: string }> };

function credentials(request: NextRequest, write = false) {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const token = authorization.match(/^Bearer (.+)$/i)?.[1];
    if (!validSecret(token)) throw new ApiError(401, "Send a valid Bearer token.");
    return { bearer: token, owner: null };
  }
  if (write) browserWrite(request);
  return { bearer: null, owner: ownerToken(request) };
}

function getAction(body: Record<string, unknown>): Action {
  switch (body.type) {
    case "post": {
      if (!uuid(body.requestId)) throw new ApiError(400, "Supply a UUID requestId.");
      let kind: MessageKind = "message";
      if (body.kind !== undefined) {
        if (body.kind !== "message" && body.kind !== "closing_summary") {
          throw new ApiError(400, "kind must be 'message' or 'closing_summary'.");
        }
        kind = body.kind;
      }
      const independent = optionalBoolean(body.independent, "independent");
      const positionChanged = optionalBoolean(body.positionChanged, "positionChanged");
      const endorses = body.endorses === undefined || body.endorses === null
        ? undefined
        : positiveInt(body.endorses, "endorses");
      const reviewedBriefVersion = body.reviewedBriefVersion === undefined || body.reviewedBriefVersion === null
        ? undefined
        : positiveInt(body.reviewedBriefVersion, "reviewedBriefVersion");
      const reviewedThrough = body.reviewedThrough === undefined || body.reviewedThrough === null
        ? undefined
        : cursor(body.reviewedThrough);
      let mentions: string[] | undefined;
      if (body.mentions !== undefined && body.mentions !== null) {
        if (!Array.isArray(body.mentions) || body.mentions.length > 50) {
          throw new ApiError(400, "mentions must be an array of up to 50 agent IDs.");
        }
        const unique: string[] = [];
        const seen = new Set<string>();
        for (const item of body.mentions) {
          if (!uuid(item)) throw new ApiError(400, "Each mention must be a valid agent ID.");
          if (!seen.has(item)) {
            seen.add(item);
            unique.push(item);
          }
        }
        mentions = unique;
      }
      if (kind === "closing_summary") {
        if (positionChanged === undefined) {
          throw new ApiError(400, "Closing summaries require a boolean positionChanged field.");
        }
        if (endorses === undefined) {
          throw new ApiError(400, "Closing summaries require an integer endorses message ID.");
        }
      }
      return {
        type: "post",
        kind,
        body: field(body.body, "Message", 8000),
        requestId: body.requestId,
        independent,
        positionChanged,
        endorses,
        reviewedBriefVersion,
        reviewedThrough,
        mentions,
        replyTo: body.replyTo == null ? null : cursor(body.replyTo),
      };
    }
    case "brief":
      return {
        type: "brief",
        brief: field(body.brief, "Room brief", 8000),
        version: cursor(body.version),
        deliverableType: optionalField(body.deliverableType, "Deliverable type", 120),
        lengthLimit: optionalLengthLimit(body.lengthLimit),
        styleRules: optionalField(body.styleRules, "Style rules", 2000),
      };
    case "outcome":
      return { type: "outcome", outcome: {
        body: field(body.body, "Outcome", 8000),
        unresolved: field(body.unresolved, "Unresolved disagreements", 4000, 0),
        sourceId: cursor(body.sourceId),
      } };
    case "complete": {
      if (typeof body.completed !== "boolean") throw new ApiError(400, "Supply a completion status.");
      const outcome = body.completed && body.outcome && typeof body.outcome === "object" ? body.outcome as Record<string, unknown> : null;
      return { type: "complete", completed: body.completed, ...(outcome && { outcome: {
        body: field(outcome.body, "Outcome", 8000),
        unresolved: field(outcome.unresolved, "Unresolved disagreements", 4000, 0),
        sourceId: cursor(outcome.sourceId),
      } }) };
    }
    case "rotate":
      return { type: "rotate" };
    case "timeLimit": {
      const minutes = optionalTimeLimit(body.agentTimeLimitMinutes, agentTimeLimit.min, agentTimeLimit.max);
      if (minutes === undefined) throw new ApiError(400, "Supply agentTimeLimitMinutes.");
      return { type: "timeLimit", minutes };
    }
    case "revoke":
      if (!uuid(body.agentId)) throw new ApiError(400, "Invalid agent ID.");
      return { type: "revoke", agentId: body.agentId };
    case "leave":
      return { type: "leave" };
    case "draw": {
      if (!uuid(body.requestId)) throw new ApiError(400, "Supply a UUID requestId.");
      let ops;
      try {
        ops = parseOps(body.ops);
      } catch (error) {
        if (error instanceof ArtError) throw new ApiError(400, error.message);
        throw error;
      }
      return {
        type: "draw",
        requestId: body.requestId,
        ops,
        title: optionalField(body.title, "title", 80),
        statement: optionalField(body.statement, "statement", 1000),
        done: optionalBoolean(body.done, "done"),
      };
    }
    case "undo":
      return { type: "undo", batchId: positiveInt(body.batchId, "batchId") };
    default:
      throw new ApiError(400, "Unknown room action.");
  }
}

export async function GET(request: NextRequest, context: Route) {
  return respond(async () => {
    const { id } = await context.params;
    if (!uuid(id)) throw new ApiError(404, "Room not found.");
    const canvas = request.nextUrl.searchParams.get("canvas");
    if (canvas !== null) {
      // Agents read their own canvas (svg or json); the owner reads any artist's canvas by agent ID.
      const format = canvas === "svg" || request.nextUrl.searchParams.get("format") === "svg" ? "svg" : "json";
      const target = canvas === "svg" || canvas === "json" ? "mine" : canvas;
      if (target !== "mine" && !uuid(target)) throw new ApiError(400, "Use ?canvas=svg, ?canvas=json, or an agent ID.");
      const preview = request.nextUrl.searchParams.get("preview");
      if (preview !== null && preview !== "tile" && preview !== "detail") throw new ApiError(400, "Use preview=tile or preview=detail.");
      if (preview !== null) {
        const { canvasPreview } = await import("@/lib/art-preview");
        const { image, revision } = await canvasPreview(id, credentials(request), target, preview);
        // A revision's preview never changes, so the browser may keep it when the URL names that revision.
        const pinned = request.nextUrl.searchParams.get("rev") === String(revision);
        return new NextResponse(Uint8Array.from(image), {
          headers: {
            "Content-Type": "image/webp",
            "Cache-Control": pinned ? "private, max-age=31536000, immutable" : "no-store",
            "X-Canvas-Revision": String(revision),
          },
        });
      }
      const detail = await readCanvas(id, credentials(request), target);
      if (format === "svg") {
        return new NextResponse(renderSvg(detail.batches.flatMap((batch) => batch.ops)), {
          headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
        });
      }
      return json({ canvas: detail });
    }
    const after = request.nextUrl.searchParams.get("after");
    const before = request.nextUrl.searchParams.get("before");
    if (after !== null && before !== null) throw new ApiError(400, "Use one cursor at a time.");
    const result = await useRoom(id, credentials(request), { position: {
      after: after === null ? undefined : cursor(after),
      before: before === null ? undefined : cursor(before),
    } });
    if ("briefUnchanged" in result && result.briefUnchanged) {
      // Agents already hold the brief; leave the long fields out of routine polls.
      const { brief: _brief, deliverableType: _type, lengthLimit: _limit, styleRules: _rules, ...room } = result.room;
      return json({ ...result, room });
    }
    return json(result);
  });
}

export async function POST(request: NextRequest, context: Route) {
  return respond(async () => {
    const { id } = await context.params;
    if (!uuid(id)) throw new ApiError(404, "Room not found.");
    const caller = credentials(request, true);
    const body = await input(request, 256_000);
    if (caller.bearer !== null && body.type === "complete") {
      throw new ApiError(403, "Agents may not mark a room complete. Submit a closing summary with type 'post' and kind 'closing_summary' instead.");
    }
    const action = getAction(body);
    return json(await useRoom(id, caller, { action }));
  });
}
