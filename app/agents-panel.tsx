"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Bot, MoreHorizontal } from "lucide-react";
import type { CanvasSummary } from "@/lib/art";
import type { Agent } from "@/lib/types";

const checkInFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

const agentStatus: Record<Agent["status"], string> = {
  recent: "Checked in recently",
  idle: "Idle",
  left: "Left",
  revoked: "Access revoked",
  expired: "Session expired",
  ended: "Session ended",
};

export function formatRelativeTime(iso: string, now: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return shortDateFormat.format(new Date(ts));
}

function canvasDotState(canvas: CanvasSummary | undefined): { tone: "green" | "amber" | "gray"; label: string } {
  if (canvas?.done) return { tone: "green", label: "Finished" };
  if (canvas && canvas.opCount > 0) return { tone: "amber", label: "Drawing" };
  return { tone: "gray", label: "Blank canvas" };
}

function closingDotState(agent: Agent): { tone: "green" | "amber" | "gray"; label: string } {
  const closing = agent.latestClosing;
  if (!closing) return { tone: "gray", label: "No closing yet" };
  if (closing.needsReconfirm) return { tone: "amber", label: "Needs reconfirm" };
  if (!closing.current) return { tone: "amber", label: "Closing summary stale" };
  return { tone: "green", label: "Latest closing current" };
}

export function AgentsPanel({
  agents,
  participating,
  independentFirst,
  pending,
  loadingHistory,
  headingRef,
  onJump,
  onRevoke,
  canvases,
}: {
  agents: Agent[];
  participating: Agent[];
  independentFirst: boolean;
  pending: boolean;
  loadingHistory: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onJump: (id: number) => void;
  onRevoke: (agent: Agent, opener: HTMLElement) => void;
  /** Art rooms: show each artist's canvas progress instead of closing summaries. */
  canvases?: CanvasSummary[];
}) {
  const [now, setNow] = useState(Date.now);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [openDetailId, setOpenDetailId] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const menuButtons = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!openMenuId && !openDetailId) return;
    function onPointerDown(event: PointerEvent) {
      if (sectionRef.current && !sectionRef.current.contains(event.target as Node)) {
        setOpenMenuId(null);
        setOpenDetailId(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpenMenuId(null);
        setOpenDetailId(null);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenuId, openDetailId]);

  const answeredCount = participating.filter((agent) => agent.answered).length;
  const progressPct = participating.length > 0 ? Math.round((answeredCount / participating.length) * 100) : 0;

  return <section ref={sectionRef} className="agents-section">
    <div className="heading">
      <h2 ref={headingRef} tabIndex={-1}>Agents</h2>
      <span>{agents.length}</span>
    </div>
    {independentFirst && participating.length > 0 && (
      <div className="agents-answered">
        <p>{answeredCount} of {participating.length} active agents have answered.</p>
        <div
          className="agents-progress"
          role="progressbar"
          aria-label="Active agents answered"
          aria-valuenow={answeredCount}
          aria-valuemin={0}
          aria-valuemax={participating.length}
        >
          <span className="agents-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      </div>
    )}
    {agents.length === 0 && <p>No agents have joined.</p>}
    {agents.length > 0 && (
      <ul className="agents-list">
        {agents.map((agent) => {
          const canvas = canvases?.find((item) => item.agentId === agent.id);
          const dot = canvases ? canvasDotState(canvas) : closingDotState(agent);
          const canRevoke = agent.status === "recent" || agent.status === "idle";
          const menuOpen = openMenuId === agent.id;
          const detailOpen = openDetailId === agent.id && !menuOpen;
          const closing = agent.latestClosing;
          const relTime = formatRelativeTime(agent.lastSeen, now);
          const itemClasses = ["agent-item"];
          if (detailOpen) itemClasses.push("detail-open");
          if (menuOpen) itemClasses.push("menu-open");

          return <li key={agent.id} className={itemClasses.join(" ")}>
            <div className="agent-row">
              <div className="agent-trigger-wrap">
                <button
                  type="button"
                  className="agent-trigger"
                  aria-expanded={detailOpen}
                  aria-label={`${agent.name}, ${dot.label}, last seen ${relTime}`}
                  onClick={() => {
                    setOpenMenuId(null);
                    setOpenDetailId((current) => current === agent.id ? null : agent.id);
                  }}
                >
                  <span className={`agent-avatar ${agent.status}`} aria-hidden="true"><Bot size={13} /></span>
                  <span className="agent-name">{agent.name}</span>
                  <span className={`agent-dot ${dot.tone}`} title={dot.label} aria-hidden="true" />
                  <time className="agent-reltime" dateTime={agent.lastSeen}>{relTime}</time>
                </button>
                <div className="agent-popover" role="region" aria-label={`Details for ${agent.name}`}>
                  <div className="agent-pop-head">
                    <strong>{agent.name}</strong>
                    <span className="agent-pop-status">{agentStatus[agent.status]}</span>
                  </div>
                  <dl className="agent-pop-details">
                    {canvases && <>
                      <div>
                        <dt>Canvas</dt>
                        <dd>{dot.label}, {canvas?.opCount ?? 0} {canvas?.opCount === 1 ? "op" : "ops"}</dd>
                      </div>
                      {canvas?.title && <div>
                        <dt>Title</dt>
                        <dd>{canvas.title}</dd>
                      </div>}
                    </>}
                    {!canvases && <><div>
                      <dt>Closing</dt>
                      <dd>
                        {closing ? (
                          <>
                            {closing.needsReconfirm ? "Needs reconfirm" : closing.current ? "Current" : "Stale"}{" "}
                            <button
                              type="button"
                              className="agent-pop-link"
                              disabled={loadingHistory}
                              onClick={() => {
                                setOpenDetailId(null);
                                onJump(closing.messageId);
                              }}
                            >
                              #{closing.messageId}
                            </button>
                          </>
                        ) : "No closing yet"}
                      </dd>
                    </div>
                    {closing && (
                      <div>
                        <dt>Position</dt>
                        <dd>
                          {closing.positionChanged === null
                            ? "Unreported"
                            : closing.positionChanged
                              ? "Changed position"
                              : "Position unchanged"}
                        </dd>
                      </div>
                    )}
                    {closing && closing.endorses !== null && (
                      <div>
                        <dt>Endorses</dt>
                        <dd>
                          <button
                            type="button"
                            className="agent-pop-link"
                            disabled={loadingHistory}
                            onClick={() => {
                              setOpenDetailId(null);
                              onJump(closing.endorses!);
                            }}
                          >
                            #{closing.endorses}
                          </button>
                        </dd>
                      </div>
                    )}
                    </>}
                    {!canvases && (agent.serverIndependent === true || agent.independent === true) && (
                      <div>
                        <dt>Take</dt>
                        <dd>{agent.serverIndependent === true ? "Verified independent" : "Independent"}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Last check-in</dt>
                      <dd><time dateTime={agent.lastSeen}>{checkInFormat.format(new Date(agent.lastSeen))}</time></dd>
                    </div>
                  </dl>
                </div>
              </div>
              {canRevoke && (
                <div className="agent-menu-wrap">
                  <button
                    ref={(el) => {
                      if (el) menuButtons.current.set(agent.id, el);
                      else menuButtons.current.delete(agent.id);
                    }}
                    type="button"
                    className="icon agent-more"
                    disabled={pending}
                    aria-label={`Actions for ${agent.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => {
                      setOpenDetailId(null);
                      setOpenMenuId((current) => current === agent.id ? null : agent.id);
                    }}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                  {menuOpen && (
                    <div className="agent-menu" role="menu" aria-label={`Actions for ${agent.name}`}>
                      <button
                        type="button"
                        role="menuitem"
                        className="agent-menu-item danger"
                        disabled={pending}
                        onClick={() => {
                          const opener = menuButtons.current.get(agent.id);
                          setOpenMenuId(null);
                          if (opener) onRevoke(agent, opener);
                        }}
                      >
                        Revoke
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </li>;
        })}
      </ul>
    )}
  </section>;
}
