import type { Friend } from '../friends/types'
import type { NowPlaying } from '../tauri'

/** Drift (ms) tolerated before a follower seeks to the friend's position. */
export const LISTEN_ALONG_DRIFT_MS = 5_000

export type ListenAlongStep =
  | { kind: 'stop' }
  | { kind: 'pause' }
  | { kind: 'play'; uri: string; seconds: number }
  | { kind: 'seek'; seconds: number }
  | { kind: 'resume' }
  | { kind: 'none' }

/**
 * What the follower's Spotify should do to match a friend: stop following when the friend is gone
 * or stops sharing, pause when they pause, play their track at their position, or seek on drift.
 * `mine` is the follower's track with its position already extrapolated to `now`.
 */
export function listenAlongStep(
  friend: Friend | undefined,
  mine: Pick<NowPlaying, 'uri' | 'playing' | 'progress_ms'> | null,
  now: number = Date.now(),
): ListenAlongStep {
  if (!friend?.online) return { kind: 'stop' }
  const listening = friend.presence?.listening
  if (!listening) return mine?.playing ? { kind: 'pause' } : { kind: 'none' }
  // An older app version shares the name only: nothing to follow.
  if (!listening.uri) return { kind: 'stop' }
  const target = Math.max(0, (listening.positionMs ?? 0) + Math.max(0, now - (listening.at ?? now)))
  const seconds = Math.round(target / 1000)
  if (mine?.uri !== listening.uri) return { kind: 'play', uri: listening.uri, seconds }
  if (Math.abs(mine.progress_ms - target) > LISTEN_ALONG_DRIFT_MS) return { kind: 'seek', seconds }
  if (!mine.playing) return { kind: 'resume' }
  return { kind: 'none' }
}
