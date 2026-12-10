import { agentLabel } from '../agentProviders'
import { type FriendsSharing, isShellAgentType, type Project } from '../types'
import type { TokenSummary } from './tokens'
import type { Presence, PresenceListening, PresenceProject } from './types'

type PtyState = { alive: boolean; status: string }

/**
 * What goes to friends, built only from what the person chose to share: project names (never
 * paths), the agents open in those projects and their state, token totals and the track playing.
 * Prompts, titles, output and folders never leave the machine.
 */
export function buildPresence(
  projects: readonly Project[],
  ptys: Readonly<Record<string, PtyState>>,
  sharing: FriendsSharing,
  tokens: TokenSummary | null,
  now: number = Date.now(),
  listening: PresenceListening | null = null,
): Presence {
  if (!sharing.shareOnline) return { status: 'invisible' }
  const shared = new Set(sharing.sharedProjectIds)
  const sharedProjects: PresenceProject[] = []
  let working = false

  for (const project of projects) {
    if (!sharing.shareAllProjects && !shared.has(project.id)) continue
    const agents: PresenceProject['agents'] = []
    for (const terminal of project.terminals) {
      if (terminal.disabled) continue
      for (const tab of terminal.tabs) {
        if (isShellAgentType(tab.type) || !tab.ptyId) continue
        const pty = ptys[tab.ptyId]
        if (!pty?.alive) continue
        if (pty.status === 'working') working = true
        agents.push({
          agent: agentLabel(tab.type),
          status: pty.status,
          title: null,
        })
      }
    }
    sharedProjects.push({ name: project.name.slice(0, 80), agents })
  }

  const presence: Presence = { status: working ? 'working' : 'online', projects: sharedProjects }
  const statusText = sharing.statusText.trim()
  if (statusText && (sharing.statusUntil === null || sharing.statusUntil > now)) {
    presence.statusText = statusText.slice(0, 80)
    if (sharing.statusUntil !== null) presence.statusUntil = sharing.statusUntil
  }
  if (sharing.shareTokens && tokens) {
    presence.tokens = {
      total: Math.round(tokens.total),
      costUsd: Math.round(tokens.costUsd * 100) / 100,
      today: Math.round(tokens.today),
      todayCostUsd: Math.round(tokens.todayCostUsd * 100) / 100,
      week: Math.round(tokens.week),
      weekCostUsd: Math.round(tokens.weekCostUsd * 100) / 100,
      byAgent: tokens.byAgent.slice(0, 10),
    }
  }
  if (sharing.shareListening && listening?.track.trim()) {
    presence.listening = {
      track: listening.track.trim().slice(0, 120),
      artist: listening.artist.trim().slice(0, 120),
    }
    if (listening.uri && /^spotify:track:[A-Za-z0-9]{1,40}$/.test(listening.uri)) {
      presence.listening.uri = listening.uri
      presence.listening.positionMs = Math.max(0, Math.round(listening.positionMs ?? 0))
      presence.listening.at = Math.round(listening.at ?? now)
    }
  }
  return presence
}
