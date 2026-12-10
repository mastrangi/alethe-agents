import { describe, expect, it } from 'vitest'

import type { Friend, PresenceListening } from '../friends/types'
import { listenAlongStep } from './listenAlong'

const friend = (listening?: PresenceListening, online = true) =>
  ({
    login: 'ana',
    name: null,
    avatarUrl: null,
    online,
    lastSeen: 0,
    presence: { status: 'online', listening },
  }) as Friend

const song = {
  track: 'Song',
  artist: 'Band',
  uri: 'spotify:track:abc',
  positionMs: 10_000,
  at: 1_000,
}

describe('listenAlongStep', () => {
  it('stops when the friend leaves or shares no track id', () => {
    expect(listenAlongStep(friend(song, false), null, 2_000)).toEqual({ kind: 'stop' })
    expect(listenAlongStep(undefined, null)).toEqual({ kind: 'stop' })
    expect(listenAlongStep(friend({ track: 'Old', artist: 'App' }), null)).toEqual({ kind: 'stop' })
  })

  it('pauses with the friend', () => {
    const mine = { uri: 'spotify:track:abc', playing: true, progress_ms: 0 }
    expect(listenAlongStep(friend(undefined), mine)).toEqual({ kind: 'pause' })
    expect(listenAlongStep(friend(undefined), { ...mine, playing: false })).toEqual({
      kind: 'none',
    })
  })

  it('plays the same track at the extrapolated position', () => {
    expect(listenAlongStep(friend(song), null, 4_000)).toEqual({
      kind: 'play',
      uri: 'spotify:track:abc',
      seconds: 13,
    })
  })

  it('seeks only past the drift tolerance and resumes when paused', () => {
    const mine = { uri: 'spotify:track:abc', playing: true, progress_ms: 12_000 }
    expect(listenAlongStep(friend(song), mine, 4_000)).toEqual({ kind: 'none' })
    expect(listenAlongStep(friend(song), { ...mine, progress_ms: 40_000 }, 4_000)).toEqual({
      kind: 'seek',
      seconds: 13,
    })
    expect(listenAlongStep(friend(song), { ...mine, playing: false }, 4_000)).toEqual({
      kind: 'resume',
    })
  })
})
