import { create } from 'zustand'

import type { NowPlaying } from '../lib/tauri'

/** Where the current track came from: the Spotify app on this Mac, or the Spotify Web API. */
export type NowPlayingSource = 'local' | 'web'

type NowPlayingStore = {
  current: NowPlaying | null
  source: NowPlayingSource | null
  /** When `current` was read (ms), to extrapolate the position between polls. */
  fetchedAt: number
}

/** Last track any Now Playing widget fetched, so non-widget code (friends presence) can read it. */
export const useNowPlayingStore = create<NowPlayingStore>(() => ({
  current: null,
  source: null,
  fetchedAt: 0,
}))

/** Where playback should be now (ms), from the last read and the time since. */
export function extrapolatedProgress(
  current: Pick<NowPlaying, 'playing' | 'progress_ms' | 'duration_ms'>,
  fetchedAt: number,
  now: number = Date.now(),
): number {
  if (!current.playing) return current.progress_ms
  const progress = current.progress_ms + Math.max(0, now - fetchedAt)
  return current.duration_ms > 0 ? Math.min(progress, current.duration_ms) : progress
}
