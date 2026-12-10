import { useEffect } from 'react'

import { buildPresence } from '../lib/friends/presence'
import { normalizeFriendsSharing } from '../lib/friends/sharing'
import { summarizeHistory, type TokenSummary } from '../lib/friends/tokens'
import { getTokenHistory } from '../lib/tauri'
import { useFriendsStore } from '../stores/friendsStore'
import { extrapolatedProgress, useNowPlayingStore } from '../stores/nowPlayingStore'
import { useProjectsStore } from '../stores/projectsStore'
import { useTerminalsStore } from '../stores/terminalsStore'

const TOKENS_REFRESH_MS = 5 * 60_000
const PRESENCE_DEBOUNCE_MS = 1_500
/** A position this far from the expected one counts as a seek and is republished. */
const SEEK_TOLERANCE_MS = 4_000

/**
 * Keeps the token totals (read from the whole history on this machine) and, when signed in to
 * friends, the presence they see. Mounted once at the app root.
 */
export function useFriends(hydrated: boolean): void {
  useEffect(() => {
    if (!hydrated) return

    let tokens: TokenSummary | null = null
    let presenceTimer: number | null = null
    let statusTimer: number | null = null
    let disposed = false

    const publish = () => {
      presenceTimer = null
      const { projects, preferences } = useProjectsStore.getState()
      const sharing = normalizeFriendsSharing(preferences.friendsSharing)
      const { current: playing, fetchedAt } = useNowPlayingStore.getState()
      const now = Date.now()
      useFriendsStore.getState().publishPresence(
        buildPresence(
          projects,
          useTerminalsStore.getState().byPtyId,
          sharing,
          tokens,
          now,
          playing?.playing
            ? {
                track: playing.track,
                artist: playing.artist,
                uri: playing.uri ?? undefined,
                positionMs: extrapolatedProgress(playing, fetchedAt, now),
                at: now,
              }
            : null,
        ),
      )
      // Take the status line down when it runs out, even if nothing else changes.
      if (statusTimer !== null) window.clearTimeout(statusTimer)
      statusTimer = null
      const left = sharing.statusUntil !== null ? sharing.statusUntil - Date.now() : null
      if (left !== null && left > 0 && left < 2 ** 31 - 1) {
        statusTimer = window.setTimeout(schedulePresence, left + 1000)
      }
    }
    const schedulePresence = () => {
      if (presenceTimer !== null) return
      presenceTimer = window.setTimeout(publish, PRESENCE_DEBOUNCE_MS)
    }

    const refreshTokens = async () => {
      const accounts = useProjectsStore.getState().preferences.claudeAccounts ?? []
      try {
        const history = await getTokenHistory(accounts.map((account) => account.configDir))
        if (disposed) return
        tokens = summarizeHistory(history)
        useFriendsStore.getState().setMyTokens(tokens)
        schedulePresence()
      } catch {
        // Outside the desktop app, or the read failed: keep the last totals.
      }
    }

    const unsubscribeTerminals = useTerminalsStore.subscribe(schedulePresence)
    const unsubscribeProjects = useProjectsStore.subscribe((state, prev) => {
      if (state.projects !== prev.projects || state.preferences !== prev.preferences) {
        schedulePresence()
      }
    })
    // Republish when the track or play state changes, or on a seek (the position jumped away from
    // where it should be), not on every progress tick.
    const unsubscribeNowPlaying = useNowPlayingStore.subscribe((state, prev) => {
      const a = state.current
      const b = prev.current
      if (a === b) return
      if (a?.track !== b?.track || a?.artist !== b?.artist || a?.playing !== b?.playing) {
        schedulePresence()
        return
      }
      if (a && b && a.playing) {
        const expected = extrapolatedProgress(b, prev.fetchedAt, state.fetchedAt)
        if (Math.abs(a.progress_ms - expected) > SEEK_TOLERANCE_MS) schedulePresence()
      }
    })
    const unsubscribeFriends = useFriendsStore.subscribe((state, prev) => {
      if (state.connection === 'online' && prev.connection !== 'online') publish()
    })

    // Built before connecting, so someone who hides their online status never shows up online.
    publish()
    useFriendsStore.getState().init()
    void refreshTokens()
    const tokensTimer = window.setInterval(() => void refreshTokens(), TOKENS_REFRESH_MS)
    return () => {
      disposed = true
      unsubscribeTerminals()
      unsubscribeProjects()
      unsubscribeFriends()
      unsubscribeNowPlaying()
      window.clearInterval(tokensTimer)
      if (presenceTimer !== null) window.clearTimeout(presenceTimer)
      if (statusTimer !== null) window.clearTimeout(statusTimer)
    }
  }, [hydrated])
}
