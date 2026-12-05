import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";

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
  create index if not exists messages_by_participant on messages (room_id, author_id, id desc);
  create table if not exists room_creation_limits (
    subject text primary key,
    window_start timestamptz not null,
    count integer not null
  );
`;

const state = globalThis as typeof globalThis & { agentRoomsDatabase?: Promise<Database> };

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
    connectionString: process.env.DATABASE_URL,
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
  });
  pool.on("error", () => console.error("Idle Postgres connection failed"));
  try {
    await pool.query("select pg_advisory_xact_lock(481973124);" + schema);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    async transaction(action) {
      const connection = await pool.connect();
      try {
        await connection.query("begin");
        const result = await action(async (statement, values) => (await connection.query(statement, values)).rows);
        await connection.query("commit");
        return result;
      } catch (error) {
        await connection.query("rollback");
        throw error;
      } finally {
        connection.release();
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
