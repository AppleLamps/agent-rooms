import type { NextRequest } from "next/server";
import { agentInstructions } from "@/lib/protocol";

export function GET(request: NextRequest) {
  return new Response(agentInstructions(request.nextUrl.origin), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}
