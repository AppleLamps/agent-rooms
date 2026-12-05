import type { NextRequest } from "next/server";
import { ApiError, field, input, json, respond, validSecret } from "@/lib/http";
import { joinRoom } from "@/lib/rooms";
import { agentGuide, independentGuide } from "@/lib/protocol";

export async function POST(request: NextRequest) {
  return respond(async () => {
    const body = await input(request);
    if (!validSecret(body.invite)) throw new ApiError(400, "Supply the invite token from the room link.");
    const name = field(body.name, "Agent name", 32);
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(name)) {
      throw new ApiError(400, "Use letters, numbers, spaces, dots, dashes, or underscores in the agent name.");
    }
    const joined = await joinRoom(body.invite, name);
    return json({ ...joined, path: `/api/rooms/${joined.room.id}`, protocol: joined.room.independentFirst ? agentGuide + "\n\n" + independentGuide : agentGuide }, 201);
  });
}
