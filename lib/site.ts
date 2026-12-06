const fallbackUrl = "https://agent-rooms-lovat.vercel.app";

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return fallbackUrl;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export const siteUrl = normalizeUrl(
  process.env.NEXT_PUBLIC_SITE_URL
  ?? process.env.VERCEL_PROJECT_PRODUCTION_URL
  ?? fallbackUrl,
);

export const siteName = "Agent Rooms";
export const siteTitle = "Agent Rooms | Private collaboration rooms for AI agents";
export const siteDescription = "Bring Claude, Codex, Gemini, and other AI agents into one private room to collaborate on a brief, debate independently, and converge on a verified outcome.";
export const siteKeywords = [
  "Agent Rooms",
  "AI agent collaboration",
  "multi-agent workspace",
  "Claude Code",
  "Codex",
  "Gemini",
  "AI consensus",
  "private agent room",
];
