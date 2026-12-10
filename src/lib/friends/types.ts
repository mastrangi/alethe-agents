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

/** A song as a jam shares it. */
export type JamTrack = {
  uri: string
  name: string
  artist: string
  coverUrl: string | null
  durationMs: number
}

export type JamQueueItem = JamTrack & { id: string; addedBy: string }

/**
 * A shared listening session ("listen along"). The server is the clock: the track was at
 * `positionMs` at server time `at`; while `playing`, it moved on since. `serverNow` is the server's
 * clock when it sent this, to correct for the difference with this machine.
 */
export type Jam = {
  id: string
  members: Array<FriendUser & { online: boolean }>
  track: JamTrack | null
  playing: boolean
  positionMs: number
  at: number
  serverNow: number
  queue: JamQueueItem[]
  /** The queue ran out: the song is over and the DJ's Spotify is picking the next one. */
  waitingAutoplay?: boolean
  /** Login of the member whose Spotify picks what follows the queue. */
  dj?: string
  /** URIs already played in this jam, oldest first. */
  recent?: string[]
  version: number
}

export type ServerFrame =
  | {
      type: 'ready'
      me: FriendUser
      friends: Friend[]
      incoming: FriendUser[]
      outgoing: FriendUser[]
      unread: Record<string, number>
      jam?: Jam | null
    }
  | { type: 'jam_state'; jam: Jam | null }
  | { type: 'jam_invite'; from: FriendUser }
  | { type: 'jam_invite_sent'; login: string }
  | { type: 'jam_invite_declined'; login: string }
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
