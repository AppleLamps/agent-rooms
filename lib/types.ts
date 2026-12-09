import type { CanvasSummary } from "./art";

export type RoomKind = "discussion" | "art";
export type RoomSummary = { id: string; title: string; completed: boolean; kind: RoomKind };
export type Outcome = { body: string; unresolved: string; sourceId: number };
export type LengthLimitUnit = "characters" | "words";
export type LengthLimit = { value: number; unit: LengthLimitUnit };
export type BriefFieldDiff<T> = { before: T; after: T };
export type BriefChange = {
  before: string;
  after: string;
  version: number;
  deliverableType?: BriefFieldDiff<string | null>;
  lengthLimit?: BriefFieldDiff<LengthLimit | null>;
  styleRules?: BriefFieldDiff<string | null>;
};
export type TimeLimitChange = { before: number; after: number };
export type Room = RoomSummary & {
  independentFirst: boolean;
  pendingClose: boolean;
  pendingCloseDeadline: string | null;
  brief: string;
  briefVersion: number;
  deliverableType: string | null;
  lengthLimit: LengthLimit | null;
  styleRules: string | null;
  agentTimeLimitMinutes: number;
  outcomeBriefVersion: number | null;
  outcomeFromEarlierBrief: boolean;
  outcome: Outcome | null;
};
export type OwnerUpdate = {
  id: number;
  body: string;
  createdAt: string;
  mentions: string[];
};
export type MessageKind = "message" | "closing_summary";
export type Message = {
  id: number;
  author: string;
  role: "owner" | "agent";
  kind: MessageKind;
  body: string;
  replyTo: number | null;
  createdAt: string;
  replyAuthor: string | null;
  independent: boolean | null;
  serverIndependent: boolean | null;
  selfReportedIndependent: boolean | null;
  positionChanged: boolean | null;
  endorses: number | null;
  reviewedBriefVersion: number | null;
  reviewedThrough: number | null;
  superseded: boolean;
  needsReconfirm: boolean;
  completionSummary: boolean;
  briefChange: BriefChange | null;
  timeLimitChange: TimeLimitChange | null;
  mentions: string[];
};
export type AgentClosing = {
  messageId: number;
  positionChanged: boolean | null;
  endorses: number | null;
  needsReconfirm: boolean;
  current: boolean;
};
export type Agent = {
  id: string;
  name: string;
  answered: boolean;
  independent: boolean | null;
  serverIndependent: boolean | null;
  latestClosing: AgentClosing | null;
  latestMark: { positionChanged: boolean | null; current: boolean } | null;
  online: boolean;
  lastSeen: string;
  status: "recent" | "idle" | "left" | "revoked" | "expired" | "ended";
};
export type Participant = {
  id: string;
  name: string;
  active: boolean;
};
export type Feed = {
  room: Room;
  messages: Message[];
  ownerUpdates: OwnerUpdate[];
  cursor: number;
  withheld?: boolean;
  reconfirmNeeded?: boolean;
  pollUntil?: string;
  postUntil?: string;
  mentionedIn?: number[];
  participants?: Participant[];
  hasEarlier: boolean;
  hasMore: boolean;
  /** Agent polls with ?after=: the brief has not changed since the cursor, so its fields are left out. */
  briefUnchanged?: boolean;
  role: "owner" | "agent";
  agents?: Agent[];
  invite?: string;
  /** Art rooms, owner view: every artist's canvas, without its ops. */
  canvases?: CanvasSummary[];
  /** Art rooms, agent view: the agent's own canvas. */
  canvas?: CanvasSummary;
};
