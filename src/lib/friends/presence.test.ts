import { describe, expect, it } from 'vitest'

import type { Project } from '../types'
import { buildPresence } from './presence'
import { normalizeFriendsSharing } from './sharing'

const project = (id: string, name: string, tabs: Array<{ type: string; ptyId?: string }>) =>
  ({
    id,
    name,
    defaultCwd: `/Users/someone/${name}`,
    terminals: [
      {
        id: `${id}-t`,
        name: 'pane',
        cwd: `/Users/someone/${name}`,
        disabled: false,
        tabs: tabs.map((tab, index) => ({ id: `${id}-${index}`, cwd: '/secret', ...tab })),
      },
    ],
  }) as unknown as Project

const projects = [
  project('p1', 'shop', [
    { type: 'claude', ptyId: 'a' },
    { type: 'shell', ptyId: 'b' },
  ]),
  project('p2', 'private', [{ type: 'codex', ptyId: 'c' }]),
]
const ptys = {
  a: { alive: true, status: 'working' },
  b: { alive: true, status: 'waiting' },
  c: { alive: true, status: 'working' },
}
const tokens = {
  total: 1234.4,
  costUsd: 1.234,
  today: 10,
  todayCostUsd: 0.011,
  week: 600,
  weekCostUsd: 0.6,
  byAgent: [{ agent: 'claude', total: 1234 }],
}

describe('friends presence', () => {
  it('shares only the projects marked, by name, without shells or paths', () => {
    const presence = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({
        shareOnline: true,
        shareTokens: true,
        shareAllProjects: false,
        sharedProjectIds: ['p1'],
      }),
      tokens,
    )
    expect(presence.projects).toEqual([
      { name: 'shop', agents: [{ agent: 'Claude Code', status: 'working', title: null }] },
    ])
    expect(presence.status).toBe('working')
    expect(JSON.stringify(presence)).not.toContain('/Users')
    expect(JSON.stringify(presence)).not.toContain('private')
    expect(presence.tokens?.total).toBe(1234)
    expect(presence.tokens?.costUsd).toBe(1.23)
  })

  it('hides tokens and everything else when the person asks', () => {
    expect(
      buildPresence(
        projects,
        ptys,
        normalizeFriendsSharing({
          shareOnline: true,
          shareTokens: false,
          shareAllProjects: false,
          sharedProjectIds: [],
        }),
        tokens,
      ),
    ).toEqual({ status: 'online', projects: [] })
    expect(
      buildPresence(
        projects,
        ptys,
        {
          shareOnline: false,
          shareTokens: true,
          shareAllProjects: false,
          sharedProjectIds: ['p1'],
        },
        tokens,
      ),
    ).toEqual({ status: 'invisible' })
  })
  it('shares every project, by name, when the person picks all of them', () => {
    const presence = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({
        shareOnline: true,
        shareTokens: true,
        shareAllProjects: true,
        sharedProjectIds: [],
      }),
      tokens,
    )
    expect(presence.projects?.map((project) => project.name)).toEqual(
      projects.map((project) => project.name),
    )
    expect(JSON.stringify(presence)).not.toContain('/Users')
  })
  it('shares the status line until it expires', () => {
    const base = { shareOnline: true, shareTokens: true, sharedProjectIds: [] }
    const live = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({ ...base, statusText: ' focado no app ', statusUntil: 2000 }),
      tokens,
      1000,
    )
    expect(live.statusText).toBe('focado no app')
    expect(live.statusUntil).toBe(2000)
    expect(live.tokens?.week).toBe(600)
    const expired = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({ ...base, statusText: 'focado', statusUntil: 500 }),
      tokens,
      1000,
    )
    expect(expired.statusText).toBeUndefined()
  })
  it('shares the track playing only while the person allows it', () => {
    const base = { shareOnline: true, sharedProjectIds: [] }
    const song = { track: ' Song ', artist: 'Band' }
    const shared = buildPresence(projects, ptys, normalizeFriendsSharing(base), null, 1000, song)
    expect(shared.listening).toEqual({ track: 'Song', artist: 'Band' })
    const hidden = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({ ...base, shareListening: false }),
      null,
      1000,
      song,
    )
    expect(hidden.listening).toBeUndefined()
    const withUri = buildPresence(projects, ptys, normalizeFriendsSharing(base), null, 1000, {
      ...song,
      uri: 'spotify:track:abc123',
      positionMs: 4200.6,
    })
    expect(withUri.listening).toEqual({
      track: 'Song',
      artist: 'Band',
      uri: 'spotify:track:abc123',
      positionMs: 4201,
      at: 1000,
    })
    const badUri = buildPresence(projects, ptys, normalizeFriendsSharing(base), null, 1000, {
      ...song,
      uri: 'spotify:track:a" & quit',
    })
    expect(badUri.listening?.uri).toBeUndefined()
    const nothing = buildPresence(projects, ptys, normalizeFriendsSharing(base), null, 1000, null)
    expect(nothing.listening).toBeUndefined()
    const offline = buildPresence(
      projects,
      ptys,
      normalizeFriendsSharing({ ...base, shareOnline: false }),
      null,
      1000,
      song,
    )
    expect(offline.listening).toBeUndefined()
  })
})
