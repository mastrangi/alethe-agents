import type { Jam, JamTrack } from '../friends/types'
import type { NowPlaying } from '../tauri'

/** Drift (ms) tolerated before this Mac seeks to the jam's position. */
export const JAM_DRIFT_MS = 3_000
/** The last stretch of a song (ms), left alone while the jam moves to the next one. */
const END_GRACE_MS = 1_500

export type JamStep =
  | { kind: 'pause' }
  | { kind: 'play'; uri: string; seconds: number }
  | { kind: 'seek'; seconds: number }
  | { kind: 'resume' }
  /** DJ only: this Mac's Spotify moved on by itself; the jam follows it. */
  | { kind: 'autoplay' }
  /** DJ only: ask this Mac's Spotify for its next song (its own autoplay picks it). */
  | { kind: 'skip' }
  | { kind: 'none' }

/** Where the jam's track is now (ms). `offset` is the server clock minus this machine's. */
export function jamPosition(jam: Jam, offset: number, now: number = Date.now()): number {
  const elapsed = jam.playing ? Math.max(0, now + offset - jam.at) : 0
  const position = jam.positionMs + elapsed
  const duration = jam.track?.durationMs ?? 0
  return duration > 0 ? Math.min(position, duration) : position
}

/**
 * What the Spotify app on this Mac should do to match the jam: play its track at its position,
 * seek on drift, pause or resume. `mine` has its position already extrapolated to `now`.
 */
export function jamStep(
  jam: Jam,
  offset: number,
  mine: Pick<NowPlaying, 'uri' | 'playing' | 'progress_ms'> | null,
  now: number = Date.now(),
  dj = false,
): JamStep {
  if (!jam.track) return mine?.playing ? { kind: 'pause' } : { kind: 'none' }
  if (jam.waitingAutoplay) {
    // The queue ran out. The DJ's Spotify picks a song like the last one; the others wait in
    // silence instead of hearing their own Spotify's pick for a moment.
    if (!mine) return { kind: 'none' }
    const onEnded = mine.uri === jam.track.uri
    if (!dj) return mine.playing && !onEnded ? { kind: 'pause' } : { kind: 'none' }
    if (onEnded || (mine.uri != null && jam.recent?.includes(mine.uri))) return { kind: 'skip' }
    if (mine.playing && mine.uri?.startsWith('spotify:track:')) return { kind: 'autoplay' }
    return { kind: 'none' }
  }
  const target = jamPosition(jam, offset, now)
  // At the very end Spotify may already start a song of its own; the server moves the jam on
  // half a second after the end, and that change brings this Mac along.
  if (jam.playing && jam.track.durationMs > 0 && target >= jam.track.durationMs - END_GRACE_MS) {
    return { kind: 'none' }
  }
  const seconds = Math.round(target / 1000)
  if (mine?.uri !== jam.track.uri) {
    // A paused jam is matched once the song is loaded; playing it first is what loads it.
    return { kind: 'play', uri: jam.track.uri, seconds }
  }
  if (jam.playing !== mine.playing) return jam.playing ? { kind: 'resume' } : { kind: 'pause' }
  if (Math.abs(mine.progress_ms - target) > JAM_DRIFT_MS) return { kind: 'seek', seconds }
  return { kind: 'none' }
}

/** The song this Mac plays, as a jam shares it. */
export function jamTrackOf(
  np: Pick<NowPlaying, 'uri' | 'track' | 'artist' | 'cover_url' | 'duration_ms'> | null,
): JamTrack | null {
  if (!np?.uri?.startsWith('spotify:track:')) return null
  return {
    uri: np.uri,
    name: np.track,
    artist: np.artist,
    coverUrl: np.cover_url,
    durationMs: np.duration_ms,
  }
}
