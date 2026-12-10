import { create } from 'zustand'

import {
  FRIENDS_SOCKET,
  type FriendsSession,
  pollDeviceSignIn,
  readFriendsSession,
  signOutFriends,
  startDeviceSignIn,
  uploadChatFile,
  UploadError,
  writeFriendsSession,
} from '../lib/friends/api'
import { normalizeFriendsSharing } from '../lib/friends/sharing'
import type { TokenSummary } from '../lib/friends/tokens'
import type {
  ChatFile,
  ChatMessage,
  Friend,
  FriendUser,
  Jam,
  JamTrack,
  Presence,
  ServerFrame,
} from '../lib/friends/types'
import { getLocale, translate } from '../lib/i18n'
import { notifyFriends } from '../lib/notifications'
import { openInBrowser } from '../lib/tauri'
import { useProjectsStore } from './projectsStore'
import { useUiStore } from './uiStore'

export type FriendsConnection = 'signedOut' | 'connecting' | 'online' | 'offline'

export type ChatThread = {
  messages: ChatMessage[]
  /** Older messages exist on the server. */
  hasMore: boolean
  loaded: boolean
  pending: Array<{ clientId: string; text: string; fileName?: string }>
}

export type SignInFlow = {
  userCode: string
  verificationUri: string
  expiresAt: number
}

type FriendsState = {
  session: FriendsSession | null
  connection: FriendsConnection
  me: FriendUser | null
  friends: Record<string, Friend>
  incoming: FriendUser[]
  outgoing: FriendUser[]
  unread: Record<string, number>
  chats: Record<string, ChatThread>
  /** The chat on screen; incoming messages there are marked read right away. */
  activeChat: string | null
  signIn: SignInFlow | null
  /** Last problem worth showing, as an i18n key suffix (`friends.error.<code>`). */
  error: string | null
  /** This person's own token totals, from the whole history on this machine. */
  myTokens: TokenSummary | null
  /** The jam ("listen along") this person is in, or null. */
  jam: Jam | null
  /** Server clock minus this machine's, measured when the jam last changed. */
  jamClockOffset: number
  /** Friends who asked to listen along, newest last. */
  jamInvites: FriendUser[]
  /** Logins this person asked to listen along, waiting for an answer. */
  jamSent: string[]

  init: () => void
  startSignIn: () => Promise<void>
  cancelSignIn: () => void
  signOut: () => Promise<void>
  sendRequest: (login: string) => void
  respond: (login: string, accept: boolean) => void
  removeFriend: (login: string) => void
  sendChat: (login: string, text: string) => void
  /** Uploads each file and sends it as its own message. */
  sendFiles: (login: string, files: Array<{ blob: Blob; name: string }>) => Promise<void>
  setMyTokens: (tokens: TokenSummary) => void
  loadHistory: (login: string, older?: boolean) => void
  setActiveChat: (login: string | null) => void
  publishPresence: (presence: Presence) => void
  clearError: () => void
  /** Asks a friend to listen together; `mine` is what this Mac plays, if anything. */
  jamInvite: (login: string, mine: { track: JamTrack; positionMs: number } | null) => void
  jamAccept: (login: string, mine: { track: JamTrack; positionMs: number } | null) => void
  jamDecline: (login: string) => void
  jamLeave: () => void
  jamControl: (
    action:
      | 'play'
      | 'pause'
      | 'resume'
      | 'seek'
      | 'next'
      | 'previous'
      | 'queue_add'
      | 'queue_remove'
      | 'queue_play'
      | 'autoplay',
    payload?: { track?: JamTrack; positionMs?: number; itemId?: string },
  ) => void
}

const key = (login: string) => login.toLowerCase()

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let pingTimer: number | null = null
let backoffMs = 2000
let signInRun = 0
let lastPresence: string | null = null
let clientSeq = 0
const nextClientId = () => `c${Date.now()}-${++clientSeq}`
/** Last "came online" notice per friend, so a flaky connection does not spam. */
const onlineNoticeAt = new Map<string, number>()
const ONLINE_NOTICE_GAP_MS = 10 * 60_000

function friendsPrefs() {
  return normalizeFriendsSharing(useProjectsStore.getState().preferences.friendsSharing)
}

/** What a notification says about a message: its text, or the kind of file it carries. */
export function messagePreview(message: Pick<ChatMessage, 'text' | 'file'>): string {
  if (message.text) return message.text.slice(0, 140)
  const mime = message.file?.mime ?? ''
  if (mime.startsWith('image/')) return translate(getLocale(), 'friends.preview.image')
  if (mime.startsWith('audio/')) return translate(getLocale(), 'friends.preview.audio')
  if (mime.startsWith('video/')) return translate(getLocale(), 'friends.preview.video')
  return translate(getLocale(), 'friends.preview.file', { name: message.file?.name ?? '' })
}

function clearTimers() {
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
  if (pingTimer !== null) window.clearInterval(pingTimer)
  reconnectTimer = null
  pingTimer = null
}

function send(payload: Record<string, unknown>): boolean {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false
  socket.send(JSON.stringify(payload))
  return true
}

const emptyThread = (): ChatThread => ({ messages: [], hasMore: true, loaded: false, pending: [] })

function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]))
  for (const m of incoming) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

export const useFriendsStore = create<FriendsState>((set, get) => {
  const handle = (frame: ServerFrame) => {
    switch (frame.type) {
      case 'ready': {
        backoffMs = 2000
        const friends: Record<string, Friend> = {}
        for (const f of frame.friends) friends[key(f.login)] = f
        const unread: Record<string, number> = {}
        for (const [login, n] of Object.entries(frame.unread)) unread[key(login)] = n
        set({
          connection: 'online',
          me: frame.me,
          friends,
          incoming: frame.incoming,
          outgoing: frame.outgoing,
          unread,
          jam: frame.jam ?? null,
          jamClockOffset: frame.jam ? frame.jam.serverNow - Date.now() : 0,
        })
        if (lastPresence) socket?.send(lastPresence)
        const active = get().activeChat
        if (active) get().loadHistory(active)
        return
      }
      case 'friend_update': {
        const id = key(frame.friend.login)
        const before = get().friends[id]
        set((s) => ({ friends: { ...s.friends, [id]: frame.friend } }))
        // Only a friend already known going from offline to online; not the first snapshot.
        if (before && !before.online && frame.friend.online && friendsPrefs().notifyOnline) {
          const now = Date.now()
          if (now - (onlineNoticeAt.get(id) ?? 0) > ONLINE_NOTICE_GAP_MS) {
            onlineNoticeAt.set(id, now)
            void notifyFriends(
              translate(getLocale(), 'friends.notify.onlineTitle', {
                name: frame.friend.name || frame.friend.login,
              }),
              frame.friend.presence?.statusText ??
                translate(getLocale(), 'friends.notify.onlineBody'),
            )
          }
        }
        return
      }
      case 'friend_removed':
        set((s) => {
          const friends = { ...s.friends }
          delete friends[key(frame.login)]
          return { friends }
        })
        return
      case 'request_incoming':
        set((s) => ({
          incoming: [
            ...s.incoming.filter((u) => key(u.login) !== key(frame.user.login)),
            frame.user,
          ],
        }))
        return
      case 'request_outgoing':
        set((s) => ({
          outgoing: [
            ...s.outgoing.filter((u) => key(u.login) !== key(frame.user.login)),
            frame.user,
          ],
        }))
        return
      case 'request_removed':
        set((s) => ({
          incoming: s.incoming.filter((u) => key(u.login) !== key(frame.login)),
          outgoing: s.outgoing.filter((u) => key(u.login) !== key(frame.login)),
        }))
        return
      case 'chat_message': {
        const me = get().me
        const mine = me ? key(frame.message.from) === key(me.login) : false
        const other = key(mine ? frame.message.to : frame.message.from)
        set((s) => {
          const thread = s.chats[other] ?? emptyThread()
          const unread = { ...s.unread }
          if (!mine && s.activeChat !== other) unread[other] = (unread[other] ?? 0) + 1
          return {
            unread,
            chats: {
              ...s.chats,
              [other]: {
                ...thread,
                messages: mergeMessages(thread.messages, [frame.message]),
                pending: thread.pending.filter((p) => p.clientId !== frame.clientId),
              },
            },
          }
        })
        if (!mine && get().activeChat === other) send({ type: 'chat_read', with: other })
        const watching = get().activeChat === other && document.hasFocus()
        if (!mine && !watching && friendsPrefs().notifyMessages) {
          const friend = get().friends[other]
          void notifyFriends(friend?.name || frame.message.from, messagePreview(frame.message))
        }
        return
      }
      case 'chat_history': {
        const other = key(frame.with)
        set((s) => {
          const thread = s.chats[other] ?? emptyThread()
          return {
            chats: {
              ...s.chats,
              [other]: {
                ...thread,
                loaded: true,
                hasMore: !frame.done,
                messages: mergeMessages(thread.messages, frame.messages),
              },
            },
          }
        })
        return
      }
      case 'jam_state': {
        const before = get().jam
        set({
          jam: frame.jam,
          jamClockOffset: frame.jam ? frame.jam.serverNow - Date.now() : 0,
          // Whoever is in the jam with me is no longer an open invite.
          jamInvites: frame.jam
            ? get().jamInvites.filter(
                (u) => !frame.jam?.members.some((m) => key(m.login) === key(u.login)),
              )
            : get().jamInvites,
          jamSent: frame.jam
            ? get().jamSent.filter(
                (login) => !frame.jam?.members.some((m) => key(m.login) === key(login)),
              )
            : get().jamSent,
        })
        if (!before && frame.jam) {
          useUiStore.getState().showSpotifySidebar()
          useProjectsStore.getState().setPreferences({ rightSidebarVisible: true })
        }
        return
      }
      case 'jam_invite': {
        set((s) => ({
          jamInvites: [
            ...s.jamInvites.filter((u) => key(u.login) !== key(frame.from.login)),
            frame.from,
          ],
        }))
        void notifyFriends(
          translate(getLocale(), 'jam.notify.inviteTitle', {
            name: frame.from.name || frame.from.login,
          }),
          translate(getLocale(), 'jam.notify.inviteBody'),
        )
        return
      }
      case 'jam_invite_sent':
        set((s) => ({
          jamSent: [...s.jamSent.filter((l) => key(l) !== key(frame.login)), frame.login],
        }))
        return
      case 'jam_invite_declined':
        set((s) => ({ jamSent: s.jamSent.filter((l) => key(l) !== key(frame.login)) }))
        return
      case 'error':
        if (frame.code === 'unauthorized') {
          writeFriendsSession(null)
          set({ session: null, connection: 'signedOut', error: 'sessionExpired' })
          return
        }
        set({ error: frame.code })
        return
      default:
    }
  }

  const connect = () => {
    const session = get().session
    if (!session) return
    clearTimers()
    socket?.close()
    set({ connection: 'connecting' })
    const ws = new WebSocket(FRIENDS_SOCKET)
    socket = ws
    ws.onopen = () => {
      const hidden = lastPresence ? lastPresence.includes('"status":"invisible"') : false
      ws.send(JSON.stringify({ type: 'auth', token: session.token, invisible: hidden }))
      pingTimer = window.setInterval(() => send({ type: 'ping' }), 25_000)
    }
    ws.onmessage = (event) => {
      try {
        handle(JSON.parse(String(event.data)) as ServerFrame)
      } catch {
        // A frame this version does not understand is ignored.
      }
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      clearTimers()
      if (!get().session) return
      set({ connection: 'offline' })
      reconnectTimer = window.setTimeout(connect, backoffMs)
      backoffMs = Math.min(backoffMs * 2, 60_000)
    }
  }

  return {
    session: null,
    connection: 'signedOut',
    me: null,
    friends: {},
    incoming: [],
    outgoing: [],
    unread: {},
    chats: {},
    activeChat: null,
    signIn: null,
    error: null,
    myTokens: null,
    jam: null,
    jamClockOffset: 0,
    jamInvites: [],
    jamSent: [],

    init: () => {
      if (get().session || socket) return
      const session = readFriendsSession()
      if (!session) return
      set({ session, me: session.user })
      connect()
    },

    startSignIn: async () => {
      const run = ++signInRun
      set({ error: null })
      let start
      try {
        start = await startDeviceSignIn()
      } catch {
        set({ error: 'serverUnavailable' })
        return
      }
      if (run !== signInRun) return
      set({
        signIn: {
          userCode: start.userCode,
          verificationUri: start.verificationUri,
          expiresAt: Date.now() + start.expiresIn * 1000,
        },
      })
      void openInBrowser(start.verificationUri).catch(() => undefined)
      let interval = Math.max(5, start.interval)
      while (run === signInRun) {
        await new Promise((resolve) => window.setTimeout(resolve, interval * 1000))
        if (run !== signInRun) return
        let result
        try {
          result = await pollDeviceSignIn(start.deviceCode)
        } catch {
          continue
        }
        if (result.status === 'pending') continue
        if (result.status === 'slow_down') {
          interval = Math.max(interval + 5, result.interval)
          continue
        }
        if (result.status === 'ok') {
          const session = { token: result.token, user: result.user }
          writeFriendsSession(session)
          set({ session, me: result.user, signIn: null })
          connect()
          return
        }
        set({ signIn: null, error: result.status === 'denied' ? 'signInDenied' : 'signInExpired' })
        return
      }
    },

    cancelSignIn: () => {
      signInRun += 1
      set({ signIn: null })
    },

    signOut: async () => {
      const session = get().session
      writeFriendsSession(null)
      clearTimers()
      const ws = socket
      socket = null
      ws?.close()
      lastPresence = null
      set({
        session: null,
        connection: 'signedOut',
        me: null,
        friends: {},
        incoming: [],
        outgoing: [],
        unread: {},
        chats: {},
        activeChat: null,
        jam: null,
        jamInvites: [],
        jamSent: [],
      })
      if (session) await signOutFriends(session.token)
    },

    sendRequest: (login) => {
      const clean = login.trim().replace(/^@/, '')
      if (!clean) return
      if (!send({ type: 'friend_request', login: clean })) set({ error: 'offline' })
    },
    respond: (login, accept) => {
      send({ type: 'friend_respond', login, accept })
    },
    removeFriend: (login) => {
      send({ type: 'friend_remove', login })
    },

    sendChat: (login, text) => {
      const body = text.trim()
      if (!body) return
      const clientId = nextClientId()
      if (!send({ type: 'chat_send', to: login, text: body, clientId })) {
        set({ error: 'offline' })
        return
      }
      const other = key(login)
      set((s) => {
        const thread = s.chats[other] ?? emptyThread()
        return {
          chats: {
            ...s.chats,
            [other]: { ...thread, pending: [...thread.pending, { clientId, text: body }] },
          },
        }
      })
    },

    sendFiles: async (login, files) => {
      const session = get().session
      if (!session || get().connection !== 'online') {
        set({ error: 'offline' })
        return
      }
      const other = key(login)
      const setPending = (update: (pending: ChatThread['pending']) => ChatThread['pending']) =>
        set((s) => {
          const thread = s.chats[other] ?? emptyThread()
          return { chats: { ...s.chats, [other]: { ...thread, pending: update(thread.pending) } } }
        })
      for (const { blob, name } of files) {
        const clientId = nextClientId()
        setPending((pending) => [...pending, { clientId, text: '', fileName: name }])
        let uploaded: ChatFile
        try {
          uploaded = await uploadChatFile(session.token, login, blob, name)
        } catch (error) {
          setPending((pending) => pending.filter((p) => p.clientId !== clientId))
          set({ error: error instanceof UploadError ? error.code : 'uploadFailed' })
          continue
        }
        if (!send({ type: 'chat_send', to: login, text: '', fileId: uploaded.id, clientId })) {
          setPending((pending) => pending.filter((p) => p.clientId !== clientId))
          set({ error: 'offline' })
        }
      }
    },

    setMyTokens: (tokens) => set({ myTokens: tokens }),

    loadHistory: (login, older = false) => {
      const thread = get().chats[key(login)]
      const before = older && thread?.messages.length ? thread.messages[0].id : undefined
      send({ type: 'chat_history', with: login, ...(before ? { before } : {}) })
    },

    setActiveChat: (login) => {
      const other = login ? key(login) : null
      set((s) => {
        if (!other) return { activeChat: null }
        const unread = { ...s.unread }
        delete unread[other]
        return { activeChat: other, unread }
      })
      if (other) {
        send({ type: 'chat_read', with: other })
        if (!get().chats[other]?.loaded) get().loadHistory(other)
      }
    },

    publishPresence: (presence) => {
      const payload = JSON.stringify({ type: 'presence', data: presence })
      if (payload === lastPresence) return
      lastPresence = payload
      if (socket?.readyState === WebSocket.OPEN) socket.send(payload)
    },

    clearError: () => set({ error: null }),

    jamInvite: (login, mine) => {
      if (!send({ type: 'jam_invite', login, ...(mine ?? {}) })) set({ error: 'offline' })
    },
    jamAccept: (login, mine) => {
      set((s) => ({ jamInvites: s.jamInvites.filter((u) => key(u.login) !== key(login)) }))
      if (!send({ type: 'jam_accept', login, ...(mine ?? {}) })) set({ error: 'offline' })
    },
    jamDecline: (login) => {
      set((s) => ({ jamInvites: s.jamInvites.filter((u) => key(u.login) !== key(login)) }))
      send({ type: 'jam_decline', login })
    },
    jamLeave: () => {
      // Out right away here; the server confirms.
      set({ jam: null })
      send({ type: 'jam_leave' })
    },
    jamControl: (action, payload = {}) => {
      if (!send({ type: 'jam_control', action, ...payload })) set({ error: 'offline' })
    },
  }
})

export function totalUnread(unread: Record<string, number>): number {
  return Object.values(unread).reduce((sum, n) => sum + n, 0)
}
