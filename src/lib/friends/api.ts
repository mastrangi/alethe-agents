import { getStorageNamespace } from '../storageNamespace'
import type { SpotifyPlaylist, SpotifyTrack } from '../tauri'
import type { ChatFile, FriendUser } from './types'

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

/** Biggest attachment the server takes. */
export const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024

export class UploadError extends Error {
  constructor(readonly code: 'fileTooLarge' | 'quotaFull' | 'uploadFailed') {
    super(code)
  }
}

/** Uploads one attachment for the chat with `to`; the message that carries it goes over the socket. */
export async function uploadChatFile(
  token: string,
  to: string,
  file: Blob,
  name: string,
): Promise<ChatFile> {
  if (file.size > MAX_CHAT_FILE_BYTES) throw new UploadError('fileTooLarge')
  let response: Response
  try {
    response = await fetch(`${FRIENDS_SERVER}/api/files?to=${encodeURIComponent(to)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(name),
      },
      body: file,
    })
  } catch {
    throw new UploadError('uploadFailed')
  }
  if (response.status === 413) throw new UploadError('fileTooLarge')
  if (response.status === 507) throw new UploadError('quotaFull')
  if (!response.ok) throw new UploadError('uploadFailed')
  return (await response.json()) as ChatFile
}

const fileUrls = new Map<string, Promise<string>>()

/** A blob: URL for an attachment, fetched once per app run. */
export function chatFileUrl(token: string, id: string): Promise<string> {
  let url = fileUrls.get(id)
  if (!url) {
    url = fetch(`${FRIENDS_SERVER}/api/files/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then(async (response) => {
      if (!response.ok) throw new Error(`${response.status}`)
      return URL.createObjectURL(await response.blob())
    })
    url.catch(() => fileUrls.delete(id))
    fileUrls.set(id, url)
  }
  return url
}

/**
 * Song search through the friends server, with Alethe's own Spotify app: for people who have not
 * connected Spotify. Same shape as `spotifySearch`, songs only. Errors are `spotify_*` codes.
 */
export async function searchSpotifyViaServer(
  token: string,
  query: string,
  offset = 0,
): Promise<{ tracks: SpotifyTrack[]; playlists: SpotifyPlaylist[] }> {
  let response: Response
  try {
    const params = new URLSearchParams({ q: query, offset: String(offset) })
    response = await fetch(`${FRIENDS_SERVER}/api/spotify/search?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    throw new Error('spotify_search_unavailable')
  }
  if (response.status === 429) throw new Error('spotify_rate_limited')
  if (!response.ok) throw new Error('spotify_search_unavailable')
  return (await response.json()) as { tracks: SpotifyTrack[]; playlists: SpotifyPlaylist[] }
}
