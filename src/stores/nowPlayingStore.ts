import { create } from 'zustand'

import type { NowPlaying } from '../lib/tauri'

/** Where the current track came from: the Spotify app on this Mac, or the Spotify Web API. */
export type NowPlayingSource = 'local' | 'web'

type NowPlayingStore = {
  current: NowPlaying | null
  source: NowPlayingSource | null
}

/** Last track any Now Playing widget fetched, so non-widget code (friends presence) can read it. */
export const useNowPlayingStore = create<NowPlayingStore>(() => ({ current: null, source: null }))
