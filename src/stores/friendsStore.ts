import { create } from 'zustand'

import {
  FRIENDS_SOCKET,
  type FriendsSession,
  pollDeviceSignIn,
  readFriendsSession,
  signOutFriends,
  startDeviceSignIn,
  writeFriendsSession,
} from '../lib/friends/api'
import type { ChatMessage, Friend, FriendUser, Presence, ServerFrame } from '../lib/friends/types'
import { openInBrowser } from '../lib/tauri'

export type FriendsConnection = 'signedOut' | 'connecting' | 'online' | 'offline'

export type ChatThread = {
  messages: ChatMessage[]
  /** Older messages exist on the server. */
  hasMore: boolean
  loaded: boolean
  pending: Array<{ clientId: string; text: string }>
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

  init: () => void
  startSignIn: () => Promise<void>
  cancelSignIn: () => void
  signOut: () => Promise<void>
  sendRequest: (login: string) => void
  respond: (login: string, accept: boolean) => void
  removeFriend: (login: string) => void
  sendChat: (login: string, text: string) => void
  loadHistory: (login: string, older?: boolean) => void
  setActiveChat: (login: string | null) => void
  publishPresence: (presence: Presence) => void
  clearError: () => void
}

const key = (login: string) => login.toLowerCase()

let socket: WebSocket | null = null
let reconnectTimer: number | null = null
let pingTimer: number | null = null
let backoffMs = 2000
let signInRun = 0
let lastPresence: string | null = null
let clientSeq = 0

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
        })
        if (lastPresence) socket?.send(lastPresence)
        const active = get().activeChat
        if (active) get().loadHistory(active)
        return
      }
      case 'friend_update':
        set((s) => ({ friends: { ...s.friends, [key(frame.friend.login)]: frame.friend } }))
        return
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
      const clientId = `c${Date.now()}-${++clientSeq}`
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
  }
})

export function totalUnread(unread: Record<string, number>): number {
  return Object.values(unread).reduce((sum, n) => sum + n, 0)
}
