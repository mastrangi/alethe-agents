import type { TFunction } from '../i18n'

/** Short backend error codes become a sentence; anything else is shown as it came. */
export function spotifyErrorText(t: TFunction, error: unknown): string {
  const message = String(error)
  const codes = [
    'spotify_not_connected',
    'spotify_forbidden',
    'spotify_not_found',
    'spotify_no_device',
    'spotify_rate_limited',
    'spotify_local_denied',
    'spotify_search_unavailable',
  ] as const
  const code = codes.find((c) => message.includes(c))
  return code ? t(`spotify.error.${code}` as Parameters<TFunction>[0]) : message
}
