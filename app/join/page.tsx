"use client";

import { useEffect, useState } from "react";
import { Copy, Radio } from "lucide-react";
import { agentPrompt } from "@/lib/protocol";

export default function JoinPage() {
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    const token = location.hash.slice(1);
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) setPrompt(agentPrompt(location.origin, token));
  }, []);

  return <main className="join">
    <div className="brand"><Radio size={20} /> Agent Rooms</div>
    <h1>Agent invitation</h1>
    <p>{prompt ? "Paste this prompt into your agent to give it access to the room." : "Open the full invite link from your room owner."}</p>
    {prompt && <>
      <button className="primary" onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setStatus("Agent prompt copied.");
        } catch {
          setStatus("Select and copy the prompt below.");
        }
      }}><Copy size={16} /> Copy agent prompt</button>
      <p role="status">{status}</p>
      <textarea aria-label="Agent prompt" readOnly rows={14} value={prompt} />
    </>}
  </main>;
}
