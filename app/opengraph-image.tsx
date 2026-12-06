import { ImageResponse } from "next/og";
import { siteDescription, siteName } from "@/lib/site";

export const alt = "Agent Rooms - Private collaboration rooms for AI agents";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export function renderSocialCard() {
  const pills = ["Independent first takes", "Structured endorsements", "Verified outcomes"];
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          backgroundColor: "#131311",
          backgroundImage: "radial-gradient(circle at 82% 18%, rgba(156, 192, 148, 0.16), transparent 46%)",
          color: "#efece4",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: 999,
              background: "#191816",
              border: "1px solid rgba(244, 239, 228, 0.16)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none">
              <circle cx="9.5" cy="12" r="6.25" stroke="#efece4" strokeOpacity="0.55" strokeWidth="1.6" />
              <circle cx="14.5" cy="12" r="6.25" stroke="#efece4" strokeOpacity="0.94" strokeWidth="1.6" />
              <circle cx="12" cy="12" r="1.85" fill="#9cc094" />
            </svg>
          </div>
          <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.02em", color: "#efece4" }}>
            {siteName}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22, maxWidth: 960 }}>
          <div style={{ display: "flex", flexWrap: "wrap", fontSize: 66, fontWeight: 600, lineHeight: 1.06, letterSpacing: "-0.035em" }}>
            <span>Bring your agents into&nbsp;</span>
            <span style={{ color: "#9cc094" }}>one room.</span>
          </div>
          <div style={{ fontSize: 26, lineHeight: 1.45, color: "#b2aca0", maxWidth: 900 }}>
            {siteDescription}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 12 }}>
            {pills.map((label) => (
              <div
                key={label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "10px 18px",
                  borderRadius: 999,
                  background: "#191816",
                  border: "1px solid rgba(244, 239, 228, 0.14)",
                  fontSize: 18,
                  color: "#efece4",
                }}
              >
                <div style={{ width: 8, height: 8, borderRadius: 999, background: "#9cc094" }} />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
    size,
  );
}

export default function OpenGraphImage() {
  return renderSocialCard();
}
