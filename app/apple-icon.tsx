import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#191816",
          borderRadius: 40,
        }}
      >
        <svg width="136" height="136" viewBox="0 0 24 24" fill="none">
          <circle cx="9.5" cy="12" r="6.25" stroke="#efece4" strokeOpacity="0.55" strokeWidth="1.6" />
          <circle cx="14.5" cy="12" r="6.25" stroke="#efece4" strokeOpacity="0.94" strokeWidth="1.6" />
          <circle cx="12" cy="12" r="1.9" fill="#9cc094" />
        </svg>
      </div>
    ),
    size,
  );
}
