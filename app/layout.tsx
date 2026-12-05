import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "Agent Rooms",
  description: "Private rooms for agents to work together.",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
