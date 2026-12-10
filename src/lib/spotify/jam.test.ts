import { describe, expect, it } from 'vitest'

import type { Jam } from '../friends/types'
import { jamPosition, jamStep, jamTrackOf } from './jam'

const track = {
  uri: 'spotify:track:abc',
  name: 'Song',
  artist: 'Band',
  coverUrl: null,
  durationMs: 200_000,
}

function jam(partial: Partial<Jam> = {}): Jam {
  return {
    id: 'j',
    members: [],
    track,
    playing: true,
    positionMs: 10_000,
    at: 1_000,
    serverNow: 1_000,
    queue: [],
    version: 1,
    ...partial,
  }
}

describe('jamPosition', () => {
  it('moves on while playing, corrected by the clock offset', () => {
    expect(jamPosition(jam(), 0, 6_000)).toBe(15_000)
    // This machine runs 2 s behind the server.
    expect(jamPosition(jam(), 2_000, 4_000)).toBe(15_000)
    expect(jamPosition(jam({ playing: false }), 0, 60_000)).toBe(10_000)
    expect(jamPosition(jam(), 0, 999_999)).toBe(200_000)
  })
})

describe('jamStep', () => {
  const mine = { uri: track.uri, playing: true, progress_ms: 15_000 }

  it('plays the jam song at its position', () => {
    expect(jamStep(jam(), 0, null, 6_000)).toEqual({ kind: 'play', uri: track.uri, seconds: 15 })
    expect(jamStep(jam(), 0, { ...mine, uri: 'spotify:track:other' }, 6_000)).toEqual({
      kind: 'play',
      uri: track.uri,
      seconds: 15,
    })
  })

  it('pauses, resumes and seeks to match', () => {
    expect(jamStep(jam(), 0, mine, 6_000)).toEqual({ kind: 'none' })
    expect(jamStep(jam({ playing: false }), 0, mine, 6_000)).toEqual({ kind: 'pause' })
    expect(jamStep(jam(), 0, { ...mine, playing: false }, 6_000)).toEqual({ kind: 'resume' })
    expect(jamStep(jam(), 0, { ...mine, progress_ms: 40_000 }, 6_000)).toEqual({
      kind: 'seek',
      seconds: 15,
    })
    expect(jamStep(jam({ track: null }), 0, mine)).toEqual({ kind: 'pause' })
    expect(jamStep(jam({ track: null }), 0, null)).toEqual({ kind: 'none' })
  })

  it('leaves the last moment of a song alone while the jam moves on', () => {
    const other = { uri: 'spotify:track:next', playing: true, progress_ms: 1_000 }
    expect(jamStep(jam({ positionMs: 199_000 }), 0, other, 1_000)).toEqual({ kind: 'none' })
  })
})

describe('jamTrackOf', () => {
  it('shares only Spotify tracks', () => {
    const np = { uri: track.uri, track: 'Song', artist: 'Band', cover_url: null, duration_ms: 1 }
    expect(jamTrackOf(np)?.uri).toBe(track.uri)
    expect(jamTrackOf({ ...np, uri: 'spotify:episode:x' })).toBeNull()
    expect(jamTrackOf(null)).toBeNull()
  })
})

describe('jamStep when the queue runs out', () => {
  const ended = jam({ waitingAutoplay: true, positionMs: 200_000, recent: [track.uri] })
  const next = { uri: 'spotify:track:new', playing: true, progress_ms: 1_000 }

  it('lets the DJ follow its own Spotify, never back to a song already played', () => {
    const onEnded = { uri: track.uri, playing: true, progress_ms: 120_000 }
    expect(jamStep(ended, 0, onEnded, 0, true)).toEqual({ kind: 'skip' })
    expect(jamStep(ended, 0, next, 0, true)).toEqual({ kind: 'autoplay' })
    const repeat = jam({ ...ended, recent: [track.uri, next.uri] })
    expect(jamStep(repeat, 0, next, 0, true)).toEqual({ kind: 'skip' })
  })

  it('keeps the others quiet instead of on their own Spotify pick', () => {
    expect(jamStep(ended, 0, next, 0, false)).toEqual({ kind: 'pause' })
    expect(jamStep(ended, 0, { ...next, playing: false }, 0, false)).toEqual({ kind: 'none' })
    expect(jamStep(ended, 0, { ...next, uri: track.uri }, 0, false)).toEqual({ kind: 'none' })
  })
})
