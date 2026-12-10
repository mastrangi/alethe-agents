import { useFriendsStore } from '../../stores/friendsStore'
import { extrapolatedProgress, useNowPlayingStore } from '../../stores/nowPlayingStore'
import type { JamTrack } from '../friends/types'
import type { SpotifyLocalAction, SpotifyLocalOptions, SpotifyTrack } from '../tauri'
import { jamTrackOf } from './jam'

export function jamTrackFromSpotify(track: SpotifyTrack): JamTrack {
  return {
    uri: track.uri,
    name: track.name,
    artist: track.artist,
    coverUrl: track.cover_url,
    durationMs: track.duration_ms,
  }
}

/**
 * In a jam, the playback buttons change the jam for everyone instead of this Mac's Spotify (which
 * then follows it). Returns false when there is no jam or the action stays local (volume, shuffle,
 * repeat), so the caller controls Spotify itself.
 */
export function controlJam(action: SpotifyLocalAction, options: SpotifyLocalOptions = {}): boolean {
  const { jam, jamControl } = useFriendsStore.getState()
  if (!jam) return false
  switch (action) {
    case 'playpause':
      jamControl(jam.playing ? 'pause' : 'resume')
      return true
    case 'play':
      jamControl('resume')
      return true
    case 'pause':
      jamControl('pause')
      return true
    case 'next':
      jamControl('next')
      return true
    case 'previous':
      jamControl('previous')
      return true
    case 'seek':
      jamControl('seek', { positionMs: Math.max(0, (options.value ?? 0) * 1000) })
      return true
    default:
      return false
  }
}

/** What this Mac plays now, to start a jam with it. */
export function currentForJam(): { track: JamTrack; positionMs: number } | null {
  const { current, fetchedAt } = useNowPlayingStore.getState()
  const track = jamTrackOf(current)
  return track && current ? { track, positionMs: extrapolatedProgress(current, fetchedAt) } : null
}
