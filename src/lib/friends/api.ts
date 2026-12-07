import { getStorageNamespace } from '../storageNamespace'
import type { FriendUser } from './types'

/** The friends server. It is also listed in the CSP `connect-src` of `tauri.conf.json`. */
export const FRIENDS_SERVER = 'https://alethe.nextprospect.com.br'
export const FRIENDS_SOCKET = 'wss://alethe.nextprospect.com.br/ws'

// Kept outside the `alethe:<profile>:` keys on purpose: those go into backups and sync, and a
// sign-in token must never leave this machine.
const sessionKey = () => `alethe-friends-session:${getStorageNamespace()}`

export type FriendsSession = { token: string; user: FriendUser }

export function readFriendsSession(): FriendsSession | null {
  try {
    const raw = localStorage.getItem(sessionKey())
    if (!raw) return null
    const parsed = JSON.parse(raw) as FriendsSession
    return typeof parsed?.token === 'string' && typeof parsed?.user?.login === 'string'
      ? parsed
      : null
  } catch {
    return null
  }
}

export function writeFriendsSession(session: FriendsSession | null): void {
  if (session) localStorage.setItem(sessionKey(), JSON.stringify(session))
  else localStorage.removeItem(sessionKey())
}

export type DeviceStart = {
  deviceCode: string
  userCode: string
  verificationUri: string
  interval: number
  expiresIn: number
}

export type DevicePoll =
  | { status: 'pending' }
  | { status: 'slow_down'; interval: number }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'ok'; token: string; user: FriendUser }

async function post<T>(path: string, body?: unknown, token?: string): Promise<T> {
  const response = await fetch(`${FRIENDS_SERVER}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${response.status}`)
  return (await response.json()) as T
}

export const startDeviceSignIn = () => post<DeviceStart>('/api/auth/device/start')

export const pollDeviceSignIn = (deviceCode: string) =>
  post<DevicePoll>('/api/auth/device/poll', { device_code: deviceCode })

export const signOutFriends = (token: string) =>
  post<{ ok: boolean }>('/api/auth/logout', undefined, token).catch(() => undefined)
