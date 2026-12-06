import type { NextRequest } from "next/server";
import { llmsText } from "@/lib/protocol";

export function GET(request: NextRequest) {
  return new Response(llmsText(request.nextUrl.origin), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
