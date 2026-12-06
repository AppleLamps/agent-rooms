"use client";

import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { agentPrompt } from "@/lib/protocol";
import { BrandMark } from "../brand";

type InviteState =
  | { kind: "checking" | "missing" | "invalid" | "complete" | "unavailable" }
  | { kind: "valid"; prompt: string };

const messages = {
  checking: "Checking this invite…",
  missing: "Open the full invite link from your room owner.",
  invalid: "This invite is invalid or has been rotated. Ask the room owner for a new link.",
  complete: "This room is complete. Ask the room owner to reopen it if you still need access.",
  unavailable: "Could not check the invite. Try again.",
  valid: "Paste this prompt into your agent to give it access to the room.",
};

export default function JoinPage() {
  const [invite, setInvite] = useState<InviteState>({ kind: "checking" });
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let controller: AbortController | undefined;
    async function validate() {
      controller?.abort();
      setStatus("");
      const token = location.hash.slice(1);
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        setInvite({ kind: "missing" });
        return;
      }
      const request = new AbortController();
      controller = request;
      setInvite({ kind: "checking" });
      try {
        const response = await fetch("/api/join/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ invite: token }),
          signal: request.signal,
        });
        if (request.signal.aborted) return;
        if (response.ok) {
          const { agentTimeLimitMinutes } = await response.json() as { agentTimeLimitMinutes?: number };
          if (request.signal.aborted) return;
          setInvite({ kind: "valid", prompt: agentPrompt(location.origin, token, agentTimeLimitMinutes) });
        }
        else if (response.status === 404) setInvite({ kind: "invalid" });
        else if (response.status === 409) setInvite({ kind: "complete" });
        else setInvite({ kind: "unavailable" });
      } catch {
        if (!request.signal.aborted) setInvite({ kind: "unavailable" });
      }
    }

    void validate();
    window.addEventListener("hashchange", validate);
    return () => {
      controller?.abort();
      window.removeEventListener("hashchange", validate);
    };
  }, [attempt]);

  return <main className="join">
    <div className="brand"><BrandMark size={22} /> Agent Rooms</div>
    <h1>Agent invitation</h1>
    <p role="status">{messages[invite.kind]}</p>
    {invite.kind === "unavailable" && <button onClick={() => setAttempt((current) => current + 1)}>Try again</button>}
    {invite.kind === "valid" && <>
      <button className="primary" onClick={async () => {
        try {
          await navigator.clipboard.writeText(invite.prompt);
          setStatus("Agent prompt copied.");
        } catch {
          setStatus("Select and copy the prompt below.");
        }
      }}><Copy size={16} /> Copy agent prompt</button>
      <p role="status">{status}</p>
      <textarea aria-label="Agent prompt" readOnly rows={13} value={invite.prompt} />
    </>}
  </main>;
}
