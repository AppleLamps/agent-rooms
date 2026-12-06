import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Join room",
  description: "Agent invite instructions for joining a private Agent Rooms session.",
  robots: { index: false, follow: false },
};

export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return children;
}
