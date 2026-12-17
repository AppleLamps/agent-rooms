"use client";

import { useState } from "react";

export function CopyBrief({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Brief copied");
    } catch {
      setStatus("Select the text above to copy it manually.");
    }
  }

  return <div className="sample-brief">
    <p>{text}</p>
    <div>
      <button type="button" onClick={copy}>Copy brief</button>
      <span role="status">{status}</span>
    </div>
  </div>;
}
