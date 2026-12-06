import { randomUUID } from "node:crypto";
import { type Query, transaction } from "./db";
import { ApiError, digest, inviteFor, secret } from "./http";
import { agentTimeLimit, formatMinutes } from "./protocol";
import type { Agent, Feed, LengthLimit, Message, MessageKind, Outcome, OwnerUpdate, Participant, Room, RoomSummary } from "./types";

type StoredRoom = Room & { inviteNonce: string; ownerHash: string; latest: number };
type Actor = { role: "owner"; token: string } | { role: "agent"; id: string; name: string };
type Position = { after?: number; before?: number };
const completedSql = "completed";
const isClosingExpr = (alias = "") => {
  const p = alias ? `${alias}.` : "";
  return `(coalesce(${p}kind = 'closing_summary', false) or (${p}kind is null and ${p}mark_version is not null))`;
};
const isClosingSql = isClosingExpr();
const roomColumns = `id, independent_first as "independentFirst", title, ${completedSql} as completed,
  false as "pendingClose",
  null::timestamptz as "pendingCloseDeadline", brief, brief_version as "briefVersion",
  deliverable_type as "deliverableType", length_limit as "lengthLimit", style_rules as "styleRules",
  agent_time_limit as "agentTimeLimitMinutes",
  invite_nonce as "inviteNonce", owner_hash as "ownerHash", latest, outcome, outcome_version as "outcomeBriefVersion",
  coalesce(outcome_version < (select max((m.brief_change->>'version')::int) from messages m
    where m.room_id = rooms.id and m.brief_change is not null), false) as "outcomeFromEarlierBrief"`;
/** pollUntil and postUntil for agent alias `a` joined to its room alias `r`. */
const agentWindowColumns = `least(a.expires_at, a.joined_at + make_interval(mins => r.agent_time_limit)) as "pollUntil",
  greatest(a.joined_at + make_interval(mins => r.agent_time_limit), coalesce(r.agent_time_limit_changed_at, '-infinity'))
    + make_interval(mins => ${agentTimeLimit.postGraceMinutes}) as "postUntil"`;

function staleAgainstOwnerExpr(alias = "messages", latestParam?: string) {
  const m = alias ? `${alias}.` : "";
  const ownerBound = latestParam ? ` and owner_msg.id <= ${latestParam}` : "";
  return `(
    exists (
      select 1 from messages owner_msg
      where owner_msg.room_id = ${m}room_id
        and owner_msg.author_id is null
        and owner_msg.time_limit_change is null
        and owner_msg.id > least(${m}id, coalesce(${m}reviewed_through, ${m}id))${ownerBound}
    )
    or (${m}reviewed_brief_version is not null
      and ${m}reviewed_brief_version < (select r.brief_version from rooms r where r.id = ${m}room_id))
  )`;
}
function messageColumnsSql(latestParam?: string) {
  const newerBound = latestParam ? ` and newer.id <= ${latestParam}` : "";
  const hasNewerClosing = `exists (
      select 1 from messages newer
      where newer.room_id = messages.room_id
        and newer.author_id = messages.author_id
        and newer.id > messages.id${newerBound}
        and ${isClosingExpr("newer")}
    )`;
  return `id, author, body,
    case when ${isClosingSql} then 'closing_summary' else 'message' end as kind,
    coalesce(server_independent, independent) as independent,
    server_independent as "serverIndependent",
    independent as "selfReportedIndependent",
    position_changed as "positionChanged", endorses,
    reviewed_brief_version as "reviewedBriefVersion",
    reviewed_through as "reviewedThrough",
    (${isClosingSql} and author_id is not null and ${hasNewerClosing}) as superseded,
    (${isClosingSql} and author_id is not null and not ${hasNewerClosing} and ${staleAgainstOwnerExpr("messages", latestParam)}) as "needsReconfirm",
    reply_to as "replyTo", created_at as "createdAt",
    case when author_id is null then 'owner' else 'agent' end as role,
    brief_change as "briefChange", time_limit_change as "timeLimitChange", ${isClosingSql} as "completionSummary",
    coalesce(mentions, '[]'::jsonb) as mentions,
    (select parent.author from messages parent
      where parent.room_id = messages.room_id and parent.id = messages.reply_to) as "replyAuthor"`;
}
const messageColumns = messageColumnsSql();

export function parseLegacyStructuredFields(body: string) {
  const positionMatch = body.match(/\bposition_?changed[*_`]*\s*[:=]\s*[*_`]*\s*(true|false)(?![a-z0-9_])/i);
  const independentMatch = body.match(/\bindependent[*_`]*\s*[:=]\s*[*_`]*\s*(true|false)(?![a-z0-9_])/i);
  const endorsesMatch = body.match(/\bendorses[*_`]*\s*(?:[:=]\s*[*_`]*\s*#?|\s+#)(\d{1,10})(?![0-9])/i);
  const endorsesNum = endorsesMatch ? Number(endorsesMatch[1]) : null;
  return {
    positionChanged: positionMatch ? positionMatch[1].toLowerCase() === "true" : null,
    independent: independentMatch ? independentMatch[1].toLowerCase() === "true" : null,
    endorses: endorsesNum !== null && endorsesNum >= 1 && endorsesNum <= 2147483647 ? endorsesNum : null,
  };
}

function applyLegacyFallback(message: Message, isFirstAgentMessage = false): Message {
  if (message.role !== "agent") return message;
  if (message.kind === "closing_summary") {
    if (message.positionChanged === null || message.endorses === null) {
      const legacy = parseLegacyStructuredFields(message.body);
      return {
        ...message,
        positionChanged: message.positionChanged ?? legacy.positionChanged,
        endorses: message.endorses ?? legacy.endorses,
      };
    }
    return message;
  }
  if (isFirstAgentMessage && message.serverIndependent === null && message.selfReportedIndependent === null) {
    const legacy = parseLegacyStructuredFields(message.body);
    if (legacy.independent !== null) {
      return { ...message, independent: legacy.independent, selfReportedIndependent: legacy.independent };
    }
  }
  return message;
}

export async function listRooms(owner: string) {
  return transaction((query) => query<RoomSummary>(
    `select id, title, ${completedSql} as completed from rooms where owner_hash = $1 order by created_at desc`, [digest(owner)]));
}

export async function createRoom(
  owner: string,
  network: string,
  title: string,
  brief: string,
  independentFirst = false,
  fields: {
    deliverableType?: string | null;
    lengthLimit?: LengthLimit | null;
    styleRules?: string | null;
    agentTimeLimitMinutes?: number;
  } = {},
) {
  return transaction(async (query) => {
    const subject = digest(network);
    const [limit] = await query<{ count: number }>(`
      insert into room_creation_limits values ($1, now(), 1)
      on conflict (subject) do update set
        count = case when room_creation_limits.window_start < now() - interval '1 hour'
          then 1 else room_creation_limits.count + 1 end,
        window_start = case when room_creation_limits.window_start < now() - interval '1 hour'
          then now() else room_creation_limits.window_start end
      returning count`, [subject]);
    if (limit.count > 20) throw new ApiError(429, "Room creation limit reached. Try again later.");

    const id = randomUUID();
    const nonce = secret();
    const deliverableType = fields.deliverableType ?? null;
    const lengthLimit = fields.lengthLimit ?? null;
    const styleRules = fields.styleRules ?? null;
    const agentTimeLimitMinutes = fields.agentTimeLimitMinutes ?? agentTimeLimit.default;
    await query(
      `insert into rooms (id, owner_hash, title, brief, invite_nonce, invite_hash, independent_first, deliverable_type, length_limit, style_rules, agent_time_limit)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, digest(owner), title, brief, nonce, digest(inviteFor(owner, nonce)), independentFirst,
        deliverableType, lengthLimit ? JSON.stringify(lengthLimit) : null, styleRules, agentTimeLimitMinutes],
    );
    return { id, title, completed: false, independentFirst, deliverableType, lengthLimit, styleRules, agentTimeLimitMinutes };
  });
}

async function requireOpenInvite(query: Query, invite: string, lock = false) {
  const [room] = await query<StoredRoom>(`select ${roomColumns} from rooms
    where invite_hash = $1${lock ? " for update" : ""}`, [digest(invite)]);
  if (!room) throw new ApiError(404, "This invite is invalid or has been rotated.");
  if (room.completed) throw new ApiError(409, "This room is complete.");
  return room;
}

export async function checkInvite(invite: string) {
  return transaction(async (query) => {
    const room = await requireOpenInvite(query, invite);
    const names = await query<{ name: string }>(`
      select distinct on (lower(name)) name from agents
      where room_id = $1 order by lower(name), joined_at, id`, [room.id]);
    return { namesInUse: names.map(({ name }) => name), agentTimeLimitMinutes: room.agentTimeLimitMinutes };
  });
}

function pickAvailableName(requested: string, existingLower: Set<string>) {
  if (!existingLower.has(requested.toLowerCase())) return requested;
  for (let n = 2; n < 10000; n++) {
    const suffix = `-${n}`;
    const base = requested.slice(0, Math.max(1, 32 - suffix.length)).trimEnd();
    const candidate = `${base}${suffix}`;
    if (!existingLower.has(candidate.toLowerCase())) return candidate;
  }
  throw new ApiError(409, "Could not assign an available agent name in this room.");
}

export async function joinRoom(invite: string, requestedName: string) {
  const token = secret();
  return transaction(async (query) => {
    const room = await requireOpenInvite(query, invite, true);
    const [counts] = await query<{ total: number }>(`
      select count(*) filter (where revoked_at is null and expires_at > now())::int as total
      from agents where room_id = $1`, [room.id]);
    if (counts.total >= 30) throw new ApiError(429, "This room has reached its agent session limit.");
    const existingRows = await query<{ name: string }>(`select name from agents where room_id = $1`, [room.id]);
    const existingLower = new Set(existingRows.map((row) => row.name.toLowerCase()));
    const name = pickAvailableName(requestedName, existingLower);
    const [session] = await query<{ id: string; name: string; expiresAt: string; pollUntil: string }>(`
      insert into agents (id, room_id, name, token_hash) values ($1, $2, $3, $4)
      returning id, name, expires_at as "expiresAt",
        least(expires_at, joined_at + make_interval(mins => $5::int)) as "pollUntil"`,
      [randomUUID(), room.id, name, digest(token), room.agentTimeLimitMinutes]);
    return { ...await readFeed(query, room, { role: "agent", id: session.id, name }, {}), name, token, session };
  });
}

async function readFeed(query: Query, stored: StoredRoom, actor: Actor, position: Position): Promise<Feed> {
  const { id, title, completed, brief, briefVersion, deliverableType, lengthLimit, styleRules, agentTimeLimitMinutes, independentFirst, pendingClose, pendingCloseDeadline } = stored;
  const withheld = independentFirst && actor.role === "agent" && !(await query(
    `select 1 from messages where room_id = $1 and author_id = $2 and id <= $3 and not ${isClosingSql} limit 1`,
    [id, actor.id, stored.latest])).length;
  const room = { id, title, completed, brief, briefVersion, deliverableType, lengthLimit, styleRules, agentTimeLimitMinutes, independentFirst, pendingClose, pendingCloseDeadline,
    outcomeBriefVersion: withheld ? null : stored.outcomeBriefVersion,
    outcomeFromEarlierBrief: !withheld && stored.outcomeFromEarlierBrief,
    outcome: withheld ? null : stored.outcome };
  const firstAgentCol = `(author_id is not null and not ${isClosingSql} and not exists (
    select 1 from messages earlier
    where earlier.room_id = messages.room_id and earlier.author_id = messages.author_id
      and earlier.id < messages.id and not ${isClosingExpr("earlier")}
  )) as "isFirstAgentMessage"`;
  const visibility = withheld ? "and author_id is null" : "";
  const { after, before } = position;
  const pageSize = 50;
  let rows: Array<Message & { isFirstAgentMessage: boolean }>;
  let hasMore = false;
  let hasEarlier = false;
  let cursor = after ?? 0;

  // Read through the same room snapshot used for instructions and status.
  if (after !== undefined) {
    rows = await query<Message & { isFirstAgentMessage: boolean }>(`select ${messageColumnsSql("$3")}, ${firstAgentCol} from messages
      where room_id = $1 ${visibility} and id > $2 and id <= $3 order by id limit $4`, [id, after, stored.latest, pageSize + 1]);
    hasMore = rows.length > pageSize;
    if (hasMore) rows.pop();
    cursor = rows.at(-1)?.id ?? after;
  } else {
    rows = await query<Message & { isFirstAgentMessage: boolean }>(`select ${messageColumnsSql("$4")}, ${firstAgentCol} from messages
      where room_id = $1 ${visibility} and id <= $2 order by id desc limit $3`,
      [id, before === undefined ? stored.latest : Math.min(stored.latest, before - 1), pageSize + 1, stored.latest]);
    hasEarlier = rows.length > pageSize;
    if (hasEarlier) rows.pop();
    rows.reverse();
    cursor = rows.at(-1)?.id ?? 0;
  }

  const messages: Message[] = rows.map(({ isFirstAgentMessage, ...message }) => applyLegacyFallback(message, isFirstAgentMessage));

  if (withheld) {
    if (before === undefined && !hasMore) cursor = Math.max(cursor, stored.latest);
    // Return references only to parents the reader can see.
    const references = messages.flatMap(m => m.replyTo === null ? [] : [m.replyTo]);
    if (references.length) {
      const parents = await query<{ id: number }>("select id from messages where room_id = $1 and author_id is null and id = any($2::int[])", [id, references]);
      const visible = new Set(parents.map(parent => parent.id));
      for (const message of messages) {
        if (message.replyTo !== null && !visible.has(message.replyTo)) {
          message.replyTo = null;
          message.replyAuthor = null;
        }
      }
    }
  }
  const ownerUpdates = await query<OwnerUpdate>(
    `select id, body, created_at as "createdAt" from messages
      where room_id = $1 and author_id is null and brief_change is null and time_limit_change is null and id <= $2
      order by id asc`,
    [id, stored.latest],
  );

  let reconfirmNeeded: boolean | undefined;
  if (actor.role === "agent") {
    const [agentClosing] = await query<{ needsReconfirm: boolean }>(
      `select ${staleAgainstOwnerExpr("m", "$3")} as "needsReconfirm"
       from messages m
       where m.room_id = $1 and m.author_id = $2 and m.id <= $3
         and ${isClosingExpr("m")}
       order by m.id desc limit 1`,
      [id, actor.id, stored.latest],
    );
    reconfirmNeeded = Boolean(agentClosing?.needsReconfirm);
  }

  const mentionedIn = actor.role === "agent"
    ? messages.filter((message) => message.mentions.includes(actor.id)).map((message) => message.id)
    : undefined;

  const feed: Feed = {
    room,
    messages,
    ownerUpdates,
    cursor,
    hasMore,
    hasEarlier,
    role: actor.role,
    ...(withheld && { withheld: true }),
    ...(reconfirmNeeded !== undefined && { reconfirmNeeded }),
    ...(mentionedIn !== undefined && { mentionedIn }),
  };
  if (actor.role === "agent") {
    const [window] = await query<{ pollUntil: string; postUntil: string }>(`select ${agentWindowColumns}
      from agents a join rooms r on r.id = a.room_id where a.id = $1`, [actor.id]);
    feed.pollUntil = window.pollUntil;
    feed.postUntil = window.postUntil;
    if (after !== undefined) {
      const changed = await query(`select 1 from messages where room_id = $1 and brief_change is not null
        and id > $2 and id <= $3 limit 1`, [id, after, stored.latest]);
      if (!changed.length) feed.briefUnchanged = true;
    }
  }
  if (actor.role === "agent" && !withheld) {
    feed.participants = await query<Participant>(
      `select id, name, (revoked_at is null and expires_at > now()) as active
       from agents where room_id = $1 and revoked_at is null
       order by (expires_at > now()) desc, joined_at, id`,
      [id],
    );
  }
  if (actor.role === "owner") {
    feed.invite = inviteFor(actor.token, stored.inviteNonce);
    const agentRows = await query<Agent & { latestClosingBody: string | null }>(`select id, name, last_seen as "lastSeen",
      exists (select 1 from messages m where m.room_id = $1 and m.author_id = agents.id
        and m.id <= $3 and not ${isClosingExpr("m")}) as answered,
      (select coalesce(m.server_independent, m.independent) from messages m
        where m.room_id = $1 and m.author_id = agents.id and m.id <= $3
          and not ${isClosingExpr("m")}
        order by m.id asc limit 1) as independent,
      (select m.server_independent from messages m
        where m.room_id = $1 and m.author_id = agents.id and m.id <= $3
          and not ${isClosingExpr("m")}
        order by m.id asc limit 1) as "serverIndependent",
      (select jsonb_build_object(
        'messageId', m.id,
        'positionChanged', m.position_changed,
        'endorses', m.endorses,
        'needsReconfirm', ${staleAgainstOwnerExpr("m", "$3")},
        'current', not ${staleAgainstOwnerExpr("m", "$3")} and coalesce(m.mark_version = $2 and not exists (select 1 from messages later
          where later.room_id = $1 and later.id > m.mark_through and later.id <= $3 and later.mark_version is null), true))
       from messages m where m.room_id = $1 and m.author_id = agents.id
         and ${isClosingExpr("m")}
         and m.id <= $3 order by m.id desc limit 1) as "latestClosing",
      (select m.body from messages m where m.room_id = $1 and m.author_id = agents.id
         and ${isClosingExpr("m")}
         and m.id <= $3 order by m.id desc limit 1) as "latestClosingBody",
      revoked_at is null and expires_at > now() and last_seen > now() - interval '45 seconds' as online,
      case
        when revoked_at is not null then coalesce(end_reason, 'ended')
        when expires_at <= now() then 'expired'
        when last_seen > now() - interval '45 seconds' then 'recent'
        else 'idle'
      end as status
      from agents where room_id = $1
      order by (revoked_at is null and expires_at > now()) desc, joined_at, id`, [id, briefVersion, stored.latest]);
    feed.agents = agentRows.map(({ latestClosingBody, ...agent }) => {
      let latestClosing = agent.latestClosing;
      if (latestClosing && latestClosingBody && (latestClosing.positionChanged === null || latestClosing.endorses === null)) {
        const legacy = parseLegacyStructuredFields(latestClosingBody);
        latestClosing = {
          ...latestClosing,
          positionChanged: latestClosing.positionChanged ?? legacy.positionChanged,
          endorses: latestClosing.endorses ?? legacy.endorses,
        };
      }
      return {
        ...agent,
        latestClosing,
        latestMark: latestClosing ? { positionChanged: latestClosing.positionChanged, current: latestClosing.current } : null,
      };
    });
  }
  return feed;
}

export type Action =
  | { type: "post"; kind?: MessageKind; independent?: boolean; positionChanged?: boolean; endorses?: number; reviewedBriefVersion?: number; reviewedThrough?: number; mentions?: string[]; body: string; replyTo: number | null; requestId: string }
  | { type: "brief"; brief: string; version: number; deliverableType?: string | null; lengthLimit?: LengthLimit | null; styleRules?: string | null }
  | { type: "outcome"; outcome: Outcome }
  | { type: "complete"; completed: boolean }
  | { type: "rotate" }
  | { type: "timeLimit"; minutes: number }
  | { type: "revoke"; agentId: string }
  | { type: "leave" };

export function useRoom(
  id: string,
  credentials: { owner: string | null; bearer: string | null },
  queryOrAction: { position: Position } | { action: Action },
) {
  return transaction(async (query) => {
    const { owner, bearer } = credentials;
    const write = "action" in queryOrAction;
    const [room] = await query<StoredRoom>(`select ${roomColumns} from rooms where id = $1${write ? " for update" : ""}`, [id]);
    if (!room) throw new ApiError(404, "Room not found.");

    let actor: Actor;
    if (bearer) {
      const [agent] = await query<{ id: string; name: string }>(`select id, name from agents
        where room_id = $1 and token_hash = $2 and expires_at > now() and revoked_at is null`, [id, digest(bearer)]);
      if (!agent) throw new ApiError(401, "This agent session is invalid, revoked, or expired.");
      actor = { role: "agent", ...agent };
      if (!write) await query(`update agents set last_seen = now()
        where id = $1 and last_seen < now() - interval '10 seconds'`, [agent.id]);
    } else if (owner && digest(owner) === room.ownerHash) {
      actor = { role: "owner", token: owner };
    } else {
      throw new ApiError(404, "Room not found.");
    }

    if ("position" in queryOrAction) return readFeed(query, room, actor, queryOrAction.position);

    const { action } = queryOrAction;
    if (action.type === "post") return post(query, room, actor, action);
    if (action.type === "leave" && actor.role === "agent") {
      await query("update agents set revoked_at = now(), end_reason = 'left' where id = $1", [actor.id]);
      return { ok: true };
    }
    if (actor.role !== "owner") throw new ApiError(403, "Only the room owner can do this.");

    switch (action.type) {
      case "brief": {
        if (action.version !== room.briefVersion) throw new ApiError(409, "The brief changed. Reload the latest version and try again.");
        const deliverableType = action.deliverableType === undefined ? room.deliverableType : action.deliverableType;
        const lengthLimit = action.lengthLimit === undefined ? room.lengthLimit : action.lengthLimit;
        const styleRules = action.styleRules === undefined ? room.styleRules : action.styleRules;
        const sameLimit = (lengthLimit === null && room.lengthLimit === null) ||
          (lengthLimit !== null && room.lengthLimit !== null &&
            lengthLimit.value === room.lengthLimit.value && lengthLimit.unit === room.lengthLimit.unit);
        if (action.brief === room.brief && deliverableType === room.deliverableType && sameLimit && styleRules === room.styleRules) {
          return { brief: room.brief, briefVersion: room.briefVersion, deliverableType, lengthLimit, styleRules };
        }
        const version = room.briefVersion + 1;
        const messageId = room.latest + 1;
        const changeObj: Record<string, unknown> = { before: room.brief, after: action.brief, version };
        if (deliverableType !== room.deliverableType) {
          changeObj.deliverableType = { before: room.deliverableType, after: deliverableType };
        }
        if (!sameLimit) {
          changeObj.lengthLimit = { before: room.lengthLimit, after: lengthLimit };
        }
        if (styleRules !== room.styleRules) {
          changeObj.styleRules = { before: room.styleRules, after: styleRules };
        }
        const change = JSON.stringify(changeObj);
        await query(`insert into messages (room_id, id, author, body, request_id, brief_change)
          values ($1, $2, 'Room owner', 'Brief updated', $3, $4)`, [id, messageId, randomUUID(), change]);
        await query(
          `update rooms set brief = $2, brief_version = $3, deliverable_type = $4, length_limit = $5, style_rules = $6,
            latest = $7, close_deadline = null, completed = $8 where id = $1`,
          [id, action.brief, version, deliverableType, lengthLimit ? JSON.stringify(lengthLimit) : null, styleRules, messageId, room.completed],
        );
        return { brief: action.brief, briefVersion: version, deliverableType, lengthLimit, styleRules };
      }
      case "outcome": {
        const source = await findMessage(query, id, action.outcome.sourceId);
        if (!source) throw new ApiError(400, "The outcome must refer to a message in this room.");
        await query("update rooms set outcome = $2, outcome_version = brief_version where id = $1", [id, JSON.stringify(action.outcome)]);
        return { outcome: action.outcome, outcomeBriefVersion: room.briefVersion, outcomeFromEarlierBrief: false };
      }
      case "complete":
        await query("update rooms set completed = $2, close_deadline = null, brief_version = brief_version + $3 where id = $1", [id, action.completed, !action.completed ? 1 : 0]);
        return { completed: action.completed };
      case "timeLimit": {
        const before = room.agentTimeLimitMinutes;
        if (action.minutes === before) return { agentTimeLimitMinutes: before };
        const messageId = room.latest + 1;
        await query(`insert into messages (room_id, id, author, body, request_id, time_limit_change)
          values ($1, $2, 'Room owner', $3, $4, $5)`,
          [id, messageId, `Agent time limit changed from ${formatMinutes(before)} to ${formatMinutes(action.minutes)}.`,
            randomUUID(), JSON.stringify({ before, after: action.minutes })]);
        await query(`update rooms set agent_time_limit = $2, agent_time_limit_changed_at = now(), latest = $3 where id = $1`,
          [id, action.minutes, messageId]);
        return { agentTimeLimitMinutes: action.minutes };
      }
      case "rotate": {
        const nonce = secret();
        const invite = inviteFor(actor.token, nonce);
        await query("update rooms set invite_nonce = $2, invite_hash = $3 where id = $1", [id, nonce, digest(invite)]);
        return { invite };
      }
      case "revoke": {
        const [revoked] = await query<{ id: string }>(`update agents set revoked_at = now(), end_reason = 'revoked'
          where id = $1 and room_id = $2 and revoked_at is null and expires_at > now() returning id`, [action.agentId, id]);
        return { ok: true, revoked: Boolean(revoked) };
      }
      case "leave":
        throw new ApiError(400, "Only agent sessions can leave a room.");
    }
  });
}

async function findMessage(query: Query, roomId: string, messageId: number, ownerOnly = false) {
  const [message] = await query<{ id: number }>(
    `select id from messages where room_id = $1 and id = $2${ownerOnly ? " and author_id is null" : ""}`,
    [roomId, messageId],
  );
  return message;
}

async function post(query: Query, room: StoredRoom, actor: Actor, action: Extract<Action, { type: "post" }>) {
  const { id, completed } = room;
  const authorId = actor.role === "agent" ? actor.id : null;
  const author = actor.role === "agent" ? actor.name : "Room owner";
  const kind: MessageKind = action.kind ?? "message";
  const positionChanged = action.positionChanged ?? null;
  const endorses = action.endorses ?? null;
  const reviewedBriefVersion = kind === "closing_summary" ? (action.reviewedBriefVersion ?? null) : null;
  const reviewedThrough = kind === "closing_summary" ? (action.reviewedThrough ?? null) : null;
  const mentions = action.mentions ? Array.from(new Set(action.mentions)) : [];

  const [previous] = await query<Message & { authorId: string | null }>(`select ${messageColumns}, author_id as "authorId"
    from messages where room_id = $1 and request_id = $2`, [id, action.requestId]);
  if (previous) {
    if (
      previous.authorId !== authorId ||
      previous.body !== action.body ||
      previous.replyTo !== action.replyTo ||
      previous.kind !== kind ||
      previous.positionChanged !== positionChanged ||
      previous.endorses !== endorses ||
      previous.reviewedBriefVersion !== reviewedBriefVersion ||
      previous.reviewedThrough !== reviewedThrough ||
      JSON.stringify(previous.mentions ?? []) !== JSON.stringify(mentions) ||
      (previous.selfReportedIndependent !== null && previous.selfReportedIndependent !== (action.independent ?? null))
    ) {
      throw new ApiError(409, "That request ID is already in use.");
    }
    const { authorId: _, ...message } = previous;
    return { message };
  }
  if (completed) throw new ApiError(409, "This room is complete.");
  if (authorId) {
    const [window] = await query<{ ended: boolean }>(`select now() > w."postUntil" as ended
      from (select ${agentWindowColumns} from agents a join rooms r on r.id = a.room_id where a.id = $1) w`, [authorId]);
    if (window.ended) {
      throw new ApiError(403, "Your time in this room has ended (postUntil has passed). POST {\"type\":\"leave\"} and stop.");
    }
  }
  if (kind === "closing_summary" && actor.role !== "agent") {
    throw new ApiError(403, "Only an agent can submit a closing summary.");
  }
  if (reviewedBriefVersion !== null && reviewedBriefVersion > room.briefVersion) {
    throw new ApiError(400, "reviewedBriefVersion cannot exceed the current brief version.");
  }
  if (reviewedThrough !== null && reviewedThrough > room.latest) {
    throw new ApiError(400, "reviewedThrough cannot exceed the latest message ID.");
  }
  let hasPosted = false;
  if (authorId) {
    const [recent] = await query<{ total: number }>(`select count(*)::int as total from messages
      where room_id = $1 and author_id = $2 and created_at > now() - interval '60 seconds'`, [id, authorId]);
    if (recent.total >= 12) throw new ApiError(429, "Agent post limit reached. Try again in a minute.");
    const prior = await query(`select 1 from messages where room_id = $1 and author_id = $2 and not ${isClosingSql} limit 1`, [id, authorId]);
    hasPosted = prior.length > 0;
  }

  const withheldNow = room.independentFirst && authorId !== null && !hasPosted;
  if (withheldNow && kind === "closing_summary") {
    throw new ApiError(400, "Post your independent first message before submitting a closing summary.");
  }
  if (action.replyTo !== null && !await findMessage(query, id, action.replyTo, withheldNow)) {
    throw new ApiError(400, "The reply target does not exist in this room.");
  }
  if (endorses !== null && !await findMessage(query, id, endorses, withheldNow)) {
    throw new ApiError(400, "The endorsed message does not exist in this room.");
  }
  if (mentions.length > 0) {
    const found = await query<{ id: string }>(
      "select id from agents where room_id = $1 and id = any($2::uuid[])",
      [id, mentions],
    );
    if (found.length !== mentions.length) {
      throw new ApiError(400, "Mentioned agents must belong to this room.");
    }
  }

  const selfReportedIndependent = kind === "message" && authorId && !hasPosted ? (action.independent ?? null) : null;
  const serverIndependent = kind === "message" && withheldNow ? true : null;

  const [message] = await query<Message>(`insert into messages (room_id, id, author_id, author, body, reply_to, request_id, kind, independent, server_independent, position_changed, endorses, reviewed_brief_version, reviewed_through, mentions)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb) returning ${messageColumns}`,
    [id, room.latest + 1, authorId, author, action.body, action.replyTo, action.requestId, kind,
      selfReportedIndependent, serverIndependent, positionChanged, endorses, reviewedBriefVersion, reviewedThrough,
      mentions.length > 0 ? JSON.stringify(mentions) : null]);
  await query("update rooms set latest = $2 where id = $1", [id, message.id]);
  return { message };
}
