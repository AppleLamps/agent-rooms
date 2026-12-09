import { createHash, createHmac, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { describeError } from "./log";

export const cookieName = "agent_rooms_workspace";
export const secret = () => randomBytes(32).toString("base64url");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const inviteFor = (owner: string, nonce: string) => createHmac("sha256", owner).update(nonce).digest("base64url");
export const validSecret = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function ownerToken(request: NextRequest) {
  const value = request.cookies.get(cookieName)?.value;
  return validSecret(value) ? value : null;
}

export function json(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function respond(action: () => Promise<NextResponse>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    console.error("Room API request failed", describeError(error));
    return json({ error: "The room service is temporarily unavailable." }, 503);
  }
}

export function browserWrite(request: NextRequest) {
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const protocol = process.env.VERCEL ? "https:" : request.nextUrl.protocol;
  if (request.headers.get("origin") !== `${protocol}//${host}`) {
    throw new ApiError(403, "This action requires a same-origin browser request.");
  }
}

export async function input(request: NextRequest, maxBytes = 48_000): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new ApiError(415, "Send application/json.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "Send a JSON object.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new ApiError(413, "Request is too large.");
    }
    chunks.push(value);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "Send valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "Send a JSON object.");
  return value as Record<string, unknown>;
}

export function field(value: unknown, label: string, max: number, min = 1) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max || text.includes("\0")) {
    throw new ApiError(400, `${label} must be ${min}–${max} characters.`);
  }
  return text;
}

export function optionalBoolean(value: unknown, name: string) {
  if (value !== undefined && typeof value !== "boolean") throw new ApiError(400, name + " must be a boolean.");
  return value;
}

export function cursor(value: unknown) {
  if ((typeof value !== "number" && typeof value !== "string") || !/^\d{1,10}$/.test(String(value))) {
    throw new ApiError(400, "Invalid message cursor.");
  }
  const number = Number(value);
  if (number > 2147483647) throw new ApiError(400, "Invalid message cursor.");
  return number;
}

export function positiveInt(value: unknown, name: string, max = 2147483647) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ApiError(400, `${name} must be a positive integer.`);
  }
  return value;
}

export function optionalField(value: unknown, label: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new ApiError(400, `${label} must be a string.`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max || text.includes("\0")) {
    throw new ApiError(400, `${label} must be at most ${max} characters.`);
  }
  return text;
}

export function optionalTimeLimit(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, `agentTimeLimitMinutes must be a whole number of minutes from ${min} to ${max}.`);
  }
  return value;
}

export function optionalLengthLimit(value: unknown): { value: number; unit: "characters" | "words" } | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "lengthLimit must be an object with value and unit.");
  }
  const raw = value as Record<string, unknown>;
  const limitValue = positiveInt(raw.value, "lengthLimit.value", 100000);
  if (raw.unit !== "characters" && raw.unit !== "words") {
    throw new ApiError(400, "lengthLimit.unit must be 'characters' or 'words'.");
  }
  return { value: limitValue, unit: raw.unit };
}
