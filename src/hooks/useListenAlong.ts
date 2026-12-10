import { useEffect } from 'react'

import { listenAlongStep } from '../lib/spotify/listenAlong'
import { spotifyLocalControl } from '../lib/tauri'
import { useFriendsStore } from '../stores/friendsStore'
import { extrapolatedProgress, useNowPlayingStore } from '../stores/nowPlayingStore'

/** After asking Spotify to switch tracks, wait this long before asking again. */
const SETTLE_MS = 6_000

/**
 * While following a friend ("listen along"), keeps the Spotify app on this Mac on the friend's
 * track and position. Re-syncs when the friend's presence changes and after each poll of the local
 * player; stops on its own when the friend goes offline or stops sharing. Mounted once.
 */
export function useListenAlong(): void {
  useEffect(() => {
    let lastAction = 0
    let busy = false

    const sync = async () => {
      const { listenAlong, current, fetchedAt, setListenAlong } = useNowPlayingStore.getState()
      if (!listenAlong || busy) return
      const now = Date.now()
      if (now - lastAction < SETTLE_MS) return
      const friend = useFriendsStore.getState().friends[listenAlong.toLowerCase()]
      const mine = current
        ? { ...current, progress_ms: extrapolatedProgress(current, fetchedAt, now) }
        : null
      const step = listenAlongStep(friend, mine, now)
      if (step.kind === 'none') return
      if (step.kind === 'stop') {
        setListenAlong(null)
        return
      }
      busy = true
      lastAction = now
      try {
        if (step.kind === 'play') {
          await spotifyLocalControl('playAt', { uri: step.uri, value: step.seconds })
        } else if (step.kind === 'seek') {
          await spotifyLocalControl('seek', { value: step.seconds })
        } else if (step.kind === 'resume') {
          await spotifyLocalControl('play')
        } else {
          await spotifyLocalControl('pause')
        }
      } catch {
        // Spotify closed or permission refused: stop instead of retrying forever.
        setListenAlong(null)
      } finally {
        busy = false
      }
    }

    const unsubscribeFriends = useFriendsStore.subscribe((state, prev) => {
      if (state.friends !== prev.friends) void sync()
    })
    const unsubscribeNowPlaying = useNowPlayingStore.subscribe((state, prev) => {
      if (state.listenAlong !== prev.listenAlong) {
        lastAction = 0
        void sync()
      } else if (state.fetchedAt !== prev.fetchedAt) {
        void sync()
      }
    })
    return () => {
      unsubscribeFriends()
      unsubscribeNowPlaying()
    }
  }, [])
}
