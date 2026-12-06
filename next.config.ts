import type { NextConfig } from "next";

const development = process.env.NODE_ENV === "development";
// Vercel injects its toolbar on preview deployments; these are the sources its
// docs list for it. Production gets none of them.
const preview = process.env.VERCEL_ENV === "preview";
const extra = (...sources: string[]) => (preview ? sources.map((source) => ` ${source}`).join("") : "");

// Next.js inlines bootstrap scripts, so scripts need 'unsafe-inline'. A nonce
// would force every page to render per request. connect-src 'self' still
// stops injected code from sending room content to another origin.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""}${extra("https://vercel.live")}`,
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com${extra("https://vercel.live")}`,
  `font-src 'self' https://fonts.gstatic.com${extra("https://vercel.live", "https://assets.vercel.com")}`,
  `img-src 'self' data: blob:${extra("https://vercel.live", "https://vercel.com")}`,
  `connect-src 'self'${development ? " ws:" : ""}${extra("https://vercel.live", "wss://ws-us3.pusher.com")}`,
  `frame-src ${preview ? "https://vercel.live" : "'none'"}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const permissionsPolicy = [
  "accelerometer=()", "autoplay=()", "browsing-topics=()", "camera=()",
  "display-capture=()", "geolocation=()", "gyroscope=()", "hid=()",
  "magnetometer=()", "microphone=()", "midi=()", "payment=()", "publickey-credentials-get=()",
  "serial=()", "usb=()", "xr-spatial-tracking=()",
].join(", ");

const config: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "Permissions-Policy", value: permissionsPolicy },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/join/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/join",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default config;
