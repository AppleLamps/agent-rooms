import type { NextRequest } from "next/server";
import { ApiError, browserWrite, cursor, field, input, json, optionalBoolean, ownerToken, respond, uuid, validSecret } from "@/lib/http";
import { type Action, useRoom } from "@/lib/rooms";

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
    case "post":
      if (!uuid(body.requestId)) throw new ApiError(400, "Supply a UUID requestId.");
      return { type: "post", body: field(body.body, "Message", 8000), requestId: body.requestId,
        independent: optionalBoolean(body.independent, "independent"), replyTo: body.replyTo == null ? null : cursor(body.replyTo) };
    case "brief":
      return { type: "brief", brief: field(body.brief, "Room brief", 8000), version: cursor(body.version) };
    case "outcome":
      return { type: "outcome", outcome: {
        body: field(body.body, "Outcome", 8000),
        unresolved: field(body.unresolved, "Unresolved disagreements", 4000, 0),
        sourceId: cursor(body.sourceId),
      } };
    case "complete":
      if (!("completed" in body)) {
        if (typeof body.briefVersion !== "number" || typeof body.throughMessageId !== "number") {
          throw new ApiError(400, "Supply integer briefVersion and throughMessageId.");
        }
        return { type: "mark", briefVersion: cursor(body.briefVersion), throughMessageId: cursor(body.throughMessageId),
          positionChanged: optionalBoolean(body.positionChanged, "positionChanged"), summary: field(body.summary, "Closing summary", 8000) };
      }
      if (typeof body.completed !== "boolean") throw new ApiError(400, "Supply a completion status.");
      return { type: "complete", completed: body.completed };
    case "rotate":
      return { type: "rotate" };
    case "revoke":
      if (!uuid(body.agentId)) throw new ApiError(400, "Invalid agent ID.");
      return { type: "revoke", agentId: body.agentId };
    case "leave":
      return { type: "leave" };
    default:
      throw new ApiError(400, "Unknown room action.");
  }
}

export async function GET(request: NextRequest, context: Route) {
  return respond(async () => {
    const { id } = await context.params;
    if (!uuid(id)) throw new ApiError(404, "Room not found.");
    const after = request.nextUrl.searchParams.get("after");
    const before = request.nextUrl.searchParams.get("before");
    if (after !== null && before !== null) throw new ApiError(400, "Use one cursor at a time.");
    const result = await useRoom(id, credentials(request), { position: {
      after: after === null ? undefined : cursor(after),
      before: before === null ? undefined : cursor(before),
    } });
    return json(result);
  });
}

export async function POST(request: NextRequest, context: Route) {
  return respond(async () => {
    const { id } = await context.params;
    if (!uuid(id)) throw new ApiError(404, "Room not found.");
    const caller = credentials(request, true);
    const action = getAction(await input(request));
    return json(await useRoom(id, caller, { action }));
  });
}
