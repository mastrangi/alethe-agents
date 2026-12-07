import { useEffect } from 'react'

import { buildPresence } from '../lib/friends/presence'
import { normalizeFriendsSharing } from '../lib/friends/sharing'
import { loadLedger, recordObservations, saveLedger, summarizeLedger } from '../lib/tokenLedger'
import { useAgentCostStore } from '../stores/agentCostStore'
import { useFriendsStore } from '../stores/friendsStore'
import { useProjectsStore } from '../stores/projectsStore'
import { useTerminalsStore } from '../stores/terminalsStore'

const COST_REFRESH_MS = 60_000
const PRESENCE_DEBOUNCE_MS = 1_500

/**
 * Keeps the running token total and, when signed in to friends, the presence they see. Mounted
 * once at the app root.
 */
export function useFriends(hydrated: boolean): void {
  useEffect(() => {
    if (!hydrated) return

    let ledger = loadLedger()
    const record = () => {
      const entries = Object.values(useAgentCostStore.getState().byPtyId)
      const next = recordObservations(
        ledger,
        entries
          .filter((entry) => entry.cost)
          .map((entry) => ({
            agent: entry.agent,
            sessionId: entry.sessionId,
            totalTokens: entry.cost?.total_tokens ?? 0,
            costUsd: entry.cost?.cost_usd ?? null,
          })),
      )
      if (next !== ledger) {
        ledger = next
        saveLedger(ledger)
        schedulePresence()
      }
    }

    let presenceTimer: number | null = null
    const publish = () => {
      presenceTimer = null
      const { projects, preferences } = useProjectsStore.getState()
      useFriendsStore
        .getState()
        .publishPresence(
          buildPresence(
            projects,
            useTerminalsStore.getState().byPtyId,
            normalizeFriendsSharing(preferences.friendsSharing),
            summarizeLedger(ledger),
          ),
        )
    }
    const schedulePresence = () => {
      if (presenceTimer !== null) return
      presenceTimer = window.setTimeout(publish, PRESENCE_DEBOUNCE_MS)
    }

    const unsubscribeCost = useAgentCostStore.subscribe(record)
    const unsubscribeTerminals = useTerminalsStore.subscribe(schedulePresence)
    const unsubscribeProjects = useProjectsStore.subscribe((state, prev) => {
      if (state.projects !== prev.projects || state.preferences !== prev.preferences) {
        schedulePresence()
      }
    })
    const unsubscribeFriends = useFriendsStore.subscribe((state, prev) => {
      if (state.connection === 'online' && prev.connection !== 'online') publish()
    })

    // Built before connecting, so someone who hides their online status never shows up online.
    publish()
    useFriendsStore.getState().init()
    void useAgentCostStore.getState().refresh()
    const costTimer = window.setInterval(
      () => void useAgentCostStore.getState().refresh(),
      COST_REFRESH_MS,
    )
    return () => {
      unsubscribeCost()
      unsubscribeTerminals()
      unsubscribeProjects()
      unsubscribeFriends()
      window.clearInterval(costTimer)
      if (presenceTimer !== null) window.clearTimeout(presenceTimer)
    }
  }, [hydrated])
}
