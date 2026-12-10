/** Wire types shared with the friends server (`server/friends/main.py`). */

export type FriendUser = {
  login: string
  name: string | null
  avatarUrl: string | null
}

export type PresenceAgent = {
  agent: string
  status: string
  title: string | null
}

export type PresenceProject = {
  name: string
  agents: PresenceAgent[]
}

export type PresenceTokens = {
  total: number
  costUsd: number
  today: number
  todayCostUsd: number
  /** Last 7 local days, today included. Absent from older app versions. */
  week?: number
  weekCostUsd?: number
  byAgent: Array<{ agent: string; total: number }>
}

/** The track playing right now; absent while paused or when the person does not share it. */
export type PresenceListening = {
  track: string
  artist: string
  /** `spotify:track:<id>`, so friends can listen along. Absent from older app versions. */
  uri?: string
  /** Position (ms) at `at` (epoch ms); friends extrapolate from there. */
  positionMs?: number
  at?: number
}

/** What one person publishes to their friends. Only the fields they chose to share are present. */
export type Presence = {
  status?: string
  /** A short line the person wrote ("focused on X"), until `statusUntil` (ms) if set. */
  statusText?: string
  statusUntil?: number
  projects?: PresenceProject[]
  tokens?: PresenceTokens
  listening?: PresenceListening
}

export type Friend = FriendUser & {
  online: boolean
  lastSeen: number
  presence: Presence | null
  /** What they showed right before going offline (kept by the server in memory only). */
  lastPresence?: (Presence & { at: number }) | null
}

export type ChatFile = {
  id: string
  name: string
  mime: string
  size: number
}

export type ChatMessage = {
  id: number
  from: string
  to: string
  text: string
  createdAt: number
  file?: ChatFile | null
}

export type ServerFrame =
  | {
      type: 'ready'
      me: FriendUser
      friends: Friend[]
      incoming: FriendUser[]
      outgoing: FriendUser[]
      unread: Record<string, number>
    }
  | { type: 'friend_update'; friend: Friend }
  | { type: 'friend_removed'; login: string }
  | { type: 'request_incoming'; user: FriendUser }
  | { type: 'request_outgoing'; user: FriendUser }
  | { type: 'request_removed'; login: string }
  | { type: 'chat_message'; message: ChatMessage; clientId?: string }
  | {
      type: 'chat_history'
      with: string
      messages: ChatMessage[]
      done: boolean
      before: number | null
    }
  | { type: 'error'; code: string; ref?: string; login?: string }
  | { type: 'pong' }
