import { useProjectsStore } from '../../stores/projectsStore'
import { type SpotifyCredentials, spotifyLocalControl, spotifyPlay } from '../tauri'

/** Answers meaning the Web API cannot play for this person now: not signed in, or refused. */
const WEB_UNAVAILABLE = ['spotify_not_connected', 'spotify_forbidden']
/** After such an answer, the Spotify app is used directly for a while before trying again. */
const RETRY_WEB_AFTER_MS = 5 * 60_000

let webUnavailableUntil = 0

export function spotifyCredentials(): SpotifyCredentials {
  const { spotifyClientId, spotifyClientSecret } = useProjectsStore.getState().preferences
  return {
    clientId: spotifyClientId.trim() || undefined,
    clientSecret: spotifyClientSecret.trim() || undefined,
  }
}

export type PlayOnMacTarget = { uri?: string; context?: string; positionMs?: number }

/**
 * Plays a song on this Mac's Spotify app. Through the Web API first (Premium, signed in): Spotify
 * starts without coming to the front. Otherwise through the app itself, whose `play track` brings
 * Spotify forward; the backend hides it again right after.
 */
export async function playOnThisMac(target: PlayOnMacTarget): Promise<'web' | 'app'> {
  if (Date.now() >= webUnavailableUntil) {
    try {
      await spotifyPlay(spotifyCredentials(), { ...target, thisMac: true })
      return 'web'
    } catch (error) {
      const message = String(error)
      if (WEB_UNAVAILABLE.some((code) => message.includes(code))) {
        webUnavailableUntil = Date.now() + RETRY_WEB_AFTER_MS
      }
      // Anything else (Spotify not open as a device yet, network): the app, this time.
    }
  }
  if (target.uri && target.positionMs !== undefined) {
    await spotifyLocalControl('playAt', {
      uri: target.uri,
      value: Math.round(target.positionMs / 1000),
    })
  } else {
    await spotifyLocalControl('playUri', { uri: target.uri, context: target.context })
  }
  return 'app'
}

/** Forgets an earlier refusal, e.g. right after the person connects Spotify again. */
export function retrySpotifyWebPlayback(): void {
  webUnavailableUntil = 0
}
