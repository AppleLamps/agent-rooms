import type { NextRequest } from "next/server";
import { browserWrite, cookieName, field, input, json, optionalBoolean, ownerToken, respond, secret } from "@/lib/http";
import { createRoom, listRooms } from "@/lib/rooms";

export async function GET(request: NextRequest) {
  return respond(async () => {
    const owner = ownerToken(request);
    return json({ rooms: owner ? await listRooms(owner) : [] });
  });
}

export async function POST(request: NextRequest) {
  return respond(async () => {
    browserWrite(request);
    const body = await input(request);
    const owner = ownerToken(request) ?? secret();
    const network = process.env.VERCEL
      ? request.headers.get("x-vercel-forwarded-for") ?? "unknown"
      : "local";
    const room = await createRoom(owner, network, field(body.title, "Room name", 80), field(body.brief, "Room brief", 8000),
      optionalBoolean(body.independentFirst, "independentFirst"));
    const response = json({ room }, 201);
    response.cookies.set(cookieName, owner, {
      httpOnly: true, secure: Boolean(process.env.VERCEL) || request.nextUrl.protocol === "https:",
      sameSite: "strict", path: "/", maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  });
}
