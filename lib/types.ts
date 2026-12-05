export type RoomSummary = { id: string; title: string; completed: boolean };
export type Outcome = { body: string; unresolved: string; sourceId: number };
export type BriefChange = { before: string; after: string; version: number };
export type Room = RoomSummary & { independentFirst: boolean; pendingClose: boolean; pendingCloseDeadline: string | null; brief: string; briefVersion: number; outcomeBriefVersion: number | null; outcomeFromEarlierBrief: boolean; outcome: Outcome | null };
export type Message = {
  id: number;
  author: string;
  role: "owner" | "agent";
  body: string;
  replyTo: number | null;
  createdAt: string;
  replyAuthor: string | null;
  independent: boolean | null;
  positionChanged?: boolean | null;
  completionSummary: boolean;
  briefChange: BriefChange | null;
};
export type Agent = {
  id: string;
  name: string;
  answered: boolean;
  latestMark: { positionChanged: boolean | null; current: boolean } | null;
  online: boolean;
  lastSeen: string;
  status: "recent" | "idle" | "left" | "revoked" | "expired" | "ended";
};
export type Feed = {
  room: Room;
  messages: Message[];
  cursor: number;
  withheld?: boolean;
  hasEarlier: boolean;
  hasMore: boolean;
  role: "owner" | "agent";
  agents?: Agent[];
  invite?: string;
};
