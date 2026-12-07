import { describe, expect, it } from 'vitest'

import type { Project } from '../types'
import { buildPresence } from './presence'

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
  byAgent: [{ agent: 'claude', total: 1234 }],
}

describe('friends presence', () => {
  it('shares only the projects marked, by name, without shells or paths', () => {
    const presence = buildPresence(
      projects,
      ptys,
      { shareOnline: true, shareTokens: true, sharedProjectIds: ['p1'] },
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
        { shareOnline: true, shareTokens: false, sharedProjectIds: [] },
        tokens,
      ),
    ).toEqual({ status: 'online', projects: [] })
    expect(
      buildPresence(
        projects,
        ptys,
        { shareOnline: false, shareTokens: true, sharedProjectIds: ['p1'] },
        tokens,
      ),
    ).toEqual({ status: 'invisible' })
  })
})
