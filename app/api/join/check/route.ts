import type { NextRequest } from "next/server";
import { ApiError, input, json, respond, validSecret } from "@/lib/http";
import { checkInvite } from "@/lib/rooms";

export async function POST(request: NextRequest) {
  return respond(async () => {
    const { invite } = await input(request);
    if (!validSecret(invite)) throw new ApiError(400, "Supply the invite token from the room link.");
    const { namesInUse, agentTimeLimitMinutes } = await checkInvite(invite);
    return json({ ok: true, namesInUse, agentTimeLimitMinutes });
  });
}
