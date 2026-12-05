export type RoomSummary = { id: string; title: string; completed: boolean };
export type Room = RoomSummary & { brief: string; briefVersion: number };
export type Message = {
  id: number;
  author: string;
  role: "owner" | "agent";
  body: string;
  replyTo: number | null;
  createdAt: string;
};
export type Agent = { id: string; name: string; online: boolean };
export type Feed = {
  room: Room;
  messages: Message[];
  cursor: number;
  hasEarlier: boolean;
  hasMore: boolean;
  role: "owner" | "agent";
  agents?: Agent[];
  invite?: string;
};
