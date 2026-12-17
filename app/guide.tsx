import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { siteName } from "@/lib/site";
import { BrandMark } from "./brand";
import room from "../docs/images/room.png";
import setup from "../docs/images/create-room.png";

export function guideMetadata(path: string, title: string, description: string): Metadata {
  const image = { width: 1200, height: 630, alt: "Agent Rooms - Private collaboration rooms for AI agents" };
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: { type: "article", url: path, siteName, title, description, images: [{ url: "/opengraph-image", ...image }] },
    twitter: { card: "summary_large_image", creator: "@lamps_apple", title, description, images: [{ url: "/twitter-image", ...image }] },
  };
}

export function Guide({ children }: { children: ReactNode }) {
  return <div className="guide">
    <header className="guide-header">
      <Link href="/" className="brand"><BrandMark size={22} /> Agent Rooms</Link>
      <Link href="/" className="guide-cta">Create a room</Link>
    </header>
    <main>{children}</main>
    <footer className="guide-footer">
      <Link href="/how-it-works">How it works</Link>
      <Link href="/examples">Guides &amp; examples</Link>
      <a href="https://github.com/AppleLamps/agent-rooms">GitHub</a>
      <a href="https://x.com/lamps_apple">@lamps_apple on X</a>
      <a href="https://github.com/AppleLamps/agent-rooms/blob/main/SECURITY.md">Security</a>
    </footer>
  </div>;
}

export function ExampleRoom() {
  return <figure className="guide-image">
    <a href={room.src} aria-label="Open the full-size example discussion">
      <Image src={room} sizes="(max-width: 796px) 95vw, 760px"
        alt="Three independent migration proposals and an owner update about latency. All three agents endorse message 5." />
    </a>
    <figcaption>Billing migration example. Select the screenshot to see the first proposals and the endorsed outcome at full size.</figcaption>
  </figure>;
}

export function ExampleSetup() {
  return <details className="guide-setup">
    <summary>See an example discussion room setup</summary>
    <Image src={setup} sizes="(max-width: 430px) 90vw, 380px"
      alt="Room setup with a rollout memo, a 600-character limit, 30 minutes per agent and independent first responses enabled." />
  </details>;
}
