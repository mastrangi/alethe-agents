import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { getLocale, translate } from '../lib/i18n'
import { isMacOS } from '../lib/platform'
import { controlJam } from '../lib/spotify/jamControls'
import { retrySpotifyWebPlayback } from '../lib/spotify/playOnMac'
import { readScopedStorage, writeScopedStorage } from '../lib/storageNamespace'
import {
  type NowPlaying,
  type SpotifyCredentials,
  spotifyGetCurrent,
  type SpotifyLocalAction,
  spotifyLocalControl,
  spotifyLocalCurrent,
  type SpotifyLocalOptions,
  spotifyLogin,
  spotifyLogout,
  spotifyStatus,
} from '../lib/tauri'
import { type NowPlayingSource, useNowPlayingStore } from '../stores/nowPlayingStore'
import { useProjectsStore } from '../stores/projectsStore'

const POLL_MS = 8000
const LAST_TRACK_KEY = 'home.nowPlaying.last'

type Fetched = { np: NowPlaying; source: NowPlayingSource } | null

let statusRequest: Promise<boolean> | null = null
let currentRequest: { key: string; promise: Promise<Fetched> } | null = null
/** Set once macOS says Alethe may not control Spotify, so the app stops asking this session. */
let localDenied = false

function localAvailable(): boolean {
  return !localDenied && isMacOS()
}

async function fetchLocal(): Promise<NowPlaying | null> {
  if (!localAvailable()) return null
  try {
    return await spotifyLocalCurrent()
  } catch (err) {
    if (String(err).includes('spotify_local_denied')) localDenied = true
    return null
  }
}

function getSpotifyStatus(): Promise<boolean> {
  if (!statusRequest) {
    const promise = spotifyStatus().finally(() => {
      if (statusRequest === promise) statusRequest = null
    })
    statusRequest = promise
  }
  return statusRequest
}

/**
 * The Spotify app on this Mac wins: it needs no sign-in and allows playback control. The Web API
 * covers everything else (other OSes, or music playing on another device).
 */
async function fetchTrack(clientId: string | undefined, web: boolean): Promise<Fetched> {
  const local = await fetchLocal()
  if (local) return { np: local, source: 'local' }
  if (!web) return null
  const np = await spotifyGetCurrent({ clientId })
  return np ? { np, source: 'web' } : null
}

function getCurrentTrack(clientId: string | undefined, web: boolean): Promise<Fetched> {
  const key = `${clientId ?? ''}|${web}`
  if (currentRequest?.key === key) return currentRequest.promise

  const request = fetchTrack(clientId, web)
  const promise = request.finally(() => {
    if (currentRequest?.promise === promise) currentRequest = null
  })
  currentRequest = { key, promise }
  return promise
}

function loadLastTrack(): NowPlaying | null {
  try {
    const raw = readScopedStorage(LAST_TRACK_KEY, true)
    if (!raw) return null
    const parsed = JSON.parse(raw) as NowPlaying
    if (!parsed || typeof parsed.track !== 'string' || !parsed.track) return null
    return { ...parsed, playing: false }
  } catch {
    return null
  }
}

function saveLastTrack(np: NowPlaying): void {
  try {
    writeScopedStorage(LAST_TRACK_KEY, JSON.stringify(np))
  } catch {
    // Best effort: the last track only seeds the widget on the next launch.
  }
}

export type NowPlayingState = {
  /** null means the connection status is still being checked. */
  connected: boolean | null

  current: NowPlaying | null
  /** Where `current` came from; playback controls exist only for `local`. */
  source: NowPlayingSource | null
  error: string | null
  loading: boolean
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  refresh: () => Promise<void>
  control: (action: SpotifyLocalAction, options?: SpotifyLocalOptions) => Promise<void>
  credentials: SpotifyCredentials
}

export function useNowPlaying(enabled: boolean, pollMs: number = POLL_MS): NowPlayingState {
  const spotifyClientId = useProjectsStore((s) => s.preferences.spotifyClientId)
  const spotifyClientSecret = useProjectsStore((s) => s.preferences.spotifyClientSecret)
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  const [connected, setConnected] = useState<boolean | null>(null)

  const [current, setCurrent] = useState<NowPlaying | null>(() => loadLastTrack())
  const [source, setSource] = useState<NowPlayingSource | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const cancelledRef = useRef(false)
  const credentials = useMemo<SpotifyCredentials>(
    () => ({
      clientId: spotifyClientId.trim() || undefined,
      clientSecret: spotifyClientSecret.trim() || undefined,
    }),
    [spotifyClientId, spotifyClientSecret],
  )

  const fetchCurrent = useCallback(async () => {
    try {
      const fetched = await getCurrentTrack(credentials.clientId, connected === true)
      if (cancelledRef.current) return
      if (fetched) {
        setCurrent(fetched.np)
        setSource(fetched.source)
        saveLastTrack(fetched.np)
        useNowPlayingStore.setState({
          current: fetched.np,
          source: fetched.source,
          fetchedAt: Date.now(),
        })
      } else {
        setCurrent((previous) => (previous ? { ...previous, playing: false } : null))
        setSource(null)
        useNowPlayingStore.setState({ current: null, source: null, fetchedAt: Date.now() })
      }
      setError(null)
    } catch (err) {
      if (cancelledRef.current) return
      setError(String(err))
    }
  }, [credentials, connected])

  // Check the connection once on mount. Concurrent widgets share the same request.
  useEffect(() => {
    cancelledRef.current = false
    getSpotifyStatus()
      .then((ok) => {
        if (cancelledRef.current) return
        setConnected(ok)
      })
      .catch(() => {
        if (!cancelledRef.current) setConnected(false)
      })
    return () => {
      cancelledRef.current = true
    }
  }, [])

  // Poll while visible. Concurrent widgets share each in-flight backend request.
  useEffect(() => {
    if (!enabled || (!connected && !localAvailable())) return
    void fetchCurrent()
    const id = setInterval(fetchCurrent, pollMs)
    return () => clearInterval(id)
  }, [enabled, connected, fetchCurrent, pollMs])

  const connect = async () => {
    setLoading(true)
    setError(null)
    try {
      await spotifyLogin(credentials)
      retrySpotifyWebPlayback()
      setPreferences({ spotifyClientSecret: '' })
      setConnected(true)
      await fetchCurrent()
    } catch (err) {
      setConnected(false)
      const message = String(err)
      // The backend could not reach the OS credential store, so nothing was saved.
      setError(
        message.includes('secure_store_unavailable')
          ? translate(getLocale(), 'sync.error.secure_store_unavailable')
          : message,
      )
    } finally {
      setLoading(false)
    }
  }

  const control = async (action: SpotifyLocalAction, options?: SpotifyLocalOptions) => {
    // In a jam the buttons change it for everyone; useJam then moves this Mac along.
    if (controlJam(action, options)) return
    try {
      await spotifyLocalControl(action, options)
    } catch (err) {
      if (String(err).includes('spotify_local_denied')) localDenied = true
      setError(String(err))
      return
    }
    // Spotify needs a moment to switch tracks before it reports the new one.
    window.setTimeout(() => void fetchCurrent(), 350)
  }

  const disconnect = async () => {
    await spotifyLogout()
    setConnected(false)
    setCurrent(null)
  }

  return {
    connected,
    current,
    source,
    error,
    loading,
    connect,
    disconnect,
    refresh: fetchCurrent,
    control,
    credentials,
  }
}
