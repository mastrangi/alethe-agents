import { useEffect } from 'react'

import { isMacOS } from '../lib/platform'
import { jamStep, jamTrackOf } from '../lib/spotify/jam'
import { playOnThisMac } from '../lib/spotify/playOnMac'
import { spotifyLocalControl, spotifyLocalCurrent } from '../lib/tauri'
import { useFriendsStore } from '../stores/friendsStore'
import { extrapolatedProgress, useNowPlayingStore } from '../stores/nowPlayingStore'

/** How often the Spotify app is read while in a jam. */
const POLL_MS = 1_500
/** After asking Spotify to change something, wait this long before asking again. */
const SETTLE_MS = 3_000

/**
 * While in a jam, keeps the Spotify app on this Mac on the jam's song, position and play/pause.
 * Anyone in the jam changes it through the server; this only follows. Mounted once.
 */
export function useJam(): void {
  useEffect(() => {
    if (!isMacOS()) return
    let lastAction = 0
    let lastVersion = -1
    let busy = false

    const sync = async () => {
      const { jam, jamClockOffset } = useFriendsStore.getState()
      if (!jam || busy) return
      busy = true
      try {
        // A change in the jam is acted on at once; otherwise give Spotify time to settle.
        const changed = jam.version !== lastVersion
        if (!changed && Date.now() - lastAction < SETTLE_MS) return
        const mine = await spotifyLocalCurrent().catch(() => null)
        const fetchedAt = Date.now()
        useNowPlayingStore.setState({
          current: mine,
          source: mine ? 'local' : null,
          fetchedAt,
        })
        const latest = useFriendsStore.getState().jam
        if (!latest) return
        const now = Date.now()
        const me = useFriendsStore.getState().me?.login.toLowerCase()
        const isDj = Boolean(me && latest.dj?.toLowerCase() === me)
        const progress = mine ? extrapolatedProgress(mine, fetchedAt, now) : 0
        const step = jamStep(
          latest,
          jamClockOffset,
          mine ? { ...mine, progress_ms: progress } : null,
          now,
          isDj,
        )
        lastVersion = latest.version
        if (step.kind === 'none') return
        lastAction = Date.now()
        if (step.kind === 'autoplay') {
          const track = jamTrackOf(mine)
          if (track)
            useFriendsStore.getState().jamControl('autoplay', { track, positionMs: progress })
        } else if (step.kind === 'skip') {
          await spotifyLocalControl('next')
        } else if (step.kind === 'play') {
          await playOnThisMac({ uri: step.uri, positionMs: step.seconds * 1000 })
        } else if (step.kind === 'seek') {
          await spotifyLocalControl('seek', { value: step.seconds })
        } else if (step.kind === 'resume') {
          await spotifyLocalControl('play')
        } else {
          await spotifyLocalControl('pause')
        }
      } catch {
        // Spotify closed or the permission was refused: try again on the next tick.
      } finally {
        busy = false
      }
    }

    const id = window.setInterval(() => void sync(), POLL_MS)
    const unsubscribe = useFriendsStore.subscribe((state, prev) => {
      if (state.jam !== prev.jam) void sync()
    })
    return () => {
      window.clearInterval(id)
      unsubscribe()
    }
  }, [])
}
