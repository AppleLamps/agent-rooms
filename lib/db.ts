import { createHash } from "node:crypto";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { describeError } from "./log";

type Query = <T>(statement: string, values?: unknown[]) => Promise<T[]>;
type Database = { transaction<T>(action: (query: Query) => Promise<T>): Promise<T> };

const schema = `
  create table if not exists rooms (
    id uuid primary key,
    owner_hash text not null,
    title text not null,
    brief text not null,
    brief_version integer not null default 1,
    invite_nonce text not null,
    invite_hash text not null unique,
    completed boolean not null default false,
    latest integer not null default 0,
    created_at timestamptz not null default now()
  );
  create index if not exists rooms_by_owner on rooms (owner_hash, created_at);
  create table if not exists agents (
    id uuid primary key,
    room_id uuid not null references rooms(id),
    name text not null,
    token_hash text not null unique,
    joined_at timestamptz not null default now(),
    last_seen timestamptz not null default now(),
    expires_at timestamptz not null default (now() + interval '7 days'),
    revoked_at timestamptz
  );
  create index if not exists agents_by_room on agents (room_id);
  create table if not exists messages (
    room_id uuid not null references rooms(id),
    id integer not null,
    author_id uuid references agents(id),
    author text not null,
    body text not null,
    reply_to integer,
    request_id uuid not null,
    created_at timestamptz not null default now(),
    primary key (room_id, id),
    unique (room_id, request_id),
    foreign key (room_id, reply_to) references messages(room_id, id)
  );
  alter table rooms add column if not exists outcome jsonb;
  alter table agents add column if not exists end_reason text;
  alter table messages add column if not exists brief_change jsonb;
  alter table rooms add column if not exists independent_first boolean not null default false;
  alter table messages add column if not exists independent boolean;
  alter table messages add column if not exists position_changed boolean;
  alter table rooms add column if not exists close_deadline timestamptz;
  alter table messages add column if not exists mark_version integer;
  alter table messages add column if not exists mark_through integer;
  alter table messages add column if not exists kind text;
  alter table messages add column if not exists endorses integer;
  alter table messages add column if not exists server_independent boolean;
  alter table messages add column if not exists mentions jsonb;
  alter table messages add column if not exists reviewed_brief_version integer;
  alter table messages add column if not exists reviewed_through integer;
  alter table rooms add column if not exists deliverable_type text;
  alter table rooms add column if not exists length_limit jsonb;
  alter table rooms add column if not exists style_rules text;
  alter table rooms add column if not exists agent_time_limit integer not null default 10;
  alter table rooms add column if not exists agent_time_limit_changed_at timestamptz;
  alter table messages add column if not exists time_limit_change jsonb;
  create index if not exists messages_by_participant on messages (room_id, author_id, id desc);
  alter table rooms add column if not exists outcome_version integer;
  update rooms r set outcome_version = coalesce((
    select max((m.brief_change->>'version')::int) from messages m
    where m.room_id = r.id and m.id <= (r.outcome->>'sourceId')::int
  ), 1) where outcome is not null and outcome_version is null;

  -- Schedule the earliest quiet window even when its only future trigger is session expiry.
  create or replace function room_close_time(r rooms, previous timestamptz)
  returns timestamptz language sql stable as $$
    with discussion as (
      select max(id) as latest from messages where room_id = r.id and mark_version is null
    ), roster as (
      select a.joined_at, a.expires_at,
        bool_or(m.id is not null and m.mark_version is null) as answered,
        coalesce(max(m.mark_through) filter (where m.mark_version = r.brief_version)
          >= (select latest from discussion), false) as ready
      from agents a left join messages m on m.room_id = r.id and m.author_id = a.id
      where a.room_id = r.id and a.revoked_at is null and a.expires_at > statement_timestamp()
      group by a.id, a.joined_at, a.expires_at
    ), timing as (
      select max(expires_at) filter (where ready) as last_ready_expiry,
        greatest(
          least(previous, statement_timestamp() + interval '60 seconds'),
          max(expires_at) filter (where answered and not ready) + interval '60 seconds',
          max(least(expires_at, joined_at + interval '2 minutes'))
            filter (where r.independent_first and not answered) + interval '60 seconds'
        ) as deadline
      from roster
    )
    select case when last_ready_expiry > deadline then deadline end from timing
  $$;
  alter table rooms add column if not exists readiness_migrated boolean not null default false;
  update rooms r set readiness_migrated = true, close_deadline =
    case when completed or close_deadline <= statement_timestamp() then close_deadline
      else room_close_time(r, close_deadline) end where not readiness_migrated;
  alter table rooms alter column readiness_migrated set default true;
  alter table rooms add column if not exists kind text not null default 'discussion';
  create table if not exists canvases (
    agent_id uuid primary key references agents(id),
    room_id uuid not null references rooms(id),
    title text,
    statement text,
    done boolean not null default false,
    revision integer not null default 0,
    op_count integer not null default 0,
    updated_at timestamptz not null default now()
  );
  create index if not exists canvases_by_room on canvases (room_id);
  create table if not exists canvas_batches (
    id bigint generated always as identity primary key,
    room_id uuid not null references rooms(id),
    agent_id uuid not null references agents(id),
    request_id uuid not null,
    ops jsonb not null,
    op_count integer not null,
    created_at timestamptz not null default now(),
    unique (room_id, request_id)
  );
  create index if not exists canvas_batches_by_agent on canvas_batches (agent_id, id);
  create table if not exists canvas_previews (
    agent_id uuid not null references agents(id),
    kind text not null,
    revision integer not null,
    image bytea not null,
    created_at timestamptz not null default now(),
    primary key (agent_id, kind)
  );
  create table if not exists room_creation_limits (
    subject text primary key,
    window_start timestamptz not null,
    count integer not null
  );
`;

const state = globalThis as typeof globalThis & { agentRoomsDatabase?: Promise<Database> };

// pg 8 already treats sslmode=prefer/require/verify-ca as verify-full, but warns
// that pg 9 will weaken them to libpq semantics. Pin verify-full explicitly so the
// certificate and hostname stay checked after that upgrade.
export function strictSslConnectionString(connectionString: string): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return connectionString;
  }
  const mode = url.searchParams.get("sslmode");
  const libpqCompat = url.searchParams.get("uselibpqcompat") === "true";
  if (!libpqCompat && (mode === "prefer" || mode === "require" || mode === "verify-ca")) {
    url.searchParams.set("sslmode", "verify-full");
  }
  return url.toString();
}

// The setup runs only when this exact schema has not run yet, so a cold start costs one small
// read instead of the whole migration under a lock. Any edit to the schema changes the version
// and runs the setup once on the next cold start. Concurrent cold starts that both see an old
// version wait on the lock and run the same idempotent setup in turn.
const schemaVersion = createHash("sha256").update(schema).digest("hex").slice(0, 16);
const setupSql = `select pg_advisory_xact_lock(481973124);${schema}
  create table if not exists schema_versions (
    id integer primary key,
    version text not null,
    applied_at timestamptz not null default now()
  );
  insert into schema_versions (id, version) values (1, '${schemaVersion}')
    on conflict (id) do update set version = excluded.version, applied_at = now();`;

async function schemaIsCurrent(pool: Pool) {
  try {
    const { rows } = await pool.query<{ version: string }>("select version from schema_versions where id = 1");
    return rows[0]?.version === schemaVersion;
  } catch (error) {
    // 42P01: the table does not exist yet, so this database predates versioned setup.
    if ((error as { code?: unknown }).code === "42P01") return false;
    throw error;
  }
}

async function connect(): Promise<Database> {
  if (!process.env.DATABASE_URL) {
    if (process.env.VERCEL) throw new Error("Set DATABASE_URL for Vercel.");
    const local = new PGlite(process.env.LOCAL_DATABASE_PATH ?? ".local-db");
    await local.exec(schema);
    return {
      transaction: (action) => local.transaction((tx) =>
        action(async (statement, values) => (await tx.query(statement, values)).rows as never)),
    };
  }

  const pool = new Pool({
    connectionString: strictSslConnectionString(process.env.DATABASE_URL),
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
  });
  pool.on("error", (error) => console.error("Idle Postgres connection failed", describeError(error)));
  try {
    if (!await schemaIsCurrent(pool)) await pool.query(setupSql);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    async transaction(action) {
      const connection = await pool.connect();
      // A connection whose rollback failed may be broken; destroy it instead of reusing it.
      let broken: Error | undefined;
      try {
        await connection.query("begin");
        const result = await action(async (statement, values) => (await connection.query(statement, values)).rows);
        await connection.query("commit");
        return result;
      } catch (error) {
        try {
          await connection.query("rollback");
        } catch (rollbackError) {
          broken = rollbackError instanceof Error ? rollbackError : new Error("Rollback failed");
        }
        // Rethrow the error that failed the transaction, not the rollback's.
        throw error;
      } finally {
        connection.release(broken);
      }
    },
  };
}

export async function transaction<T>(action: (query: Query) => Promise<T>) {
  state.agentRoomsDatabase ??= connect().catch((error) => {
    state.agentRoomsDatabase = undefined;
    throw error;
  });
  return (await state.agentRoomsDatabase).transaction(action);
}

export type { Query };
