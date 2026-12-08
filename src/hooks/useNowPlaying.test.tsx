import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { spotifyGetCurrent, spotifyLocalCurrent, spotifyStatus, mac } = vi.hoisted(() => ({
  spotifyGetCurrent: vi.fn(),
  spotifyLocalCurrent: vi.fn(),
  spotifyStatus: vi.fn(),
  mac: { value: false },
}))

vi.mock('../lib/platform', () => ({ isMacOS: () => mac.value }))

vi.mock('../lib/storageNamespace', () => ({
  readScopedStorage: vi.fn(() => null),
  writeScopedStorage: vi.fn(),
}))

vi.mock('../lib/tauri', () => ({
  spotifyGetCurrent,
  spotifyLocalCurrent,
  spotifyLocalControl: vi.fn(),
  spotifyLogin: vi.fn(),
  spotifyLogout: vi.fn(),
  spotifyStatus,
}))

vi.mock('../stores/projectsStore', () => ({
  useProjectsStore: (selector: (state: unknown) => unknown) =>
    selector({ preferences: { spotifyClientId: '', spotifyClientSecret: '' } }),
}))

import { useNowPlaying } from './useNowPlaying'

describe('useNowPlaying', () => {
  afterEach(() => {
    vi.clearAllMocks()
    mac.value = false
  })

  it('reads the Spotify app on a Mac without signing in to the Web API', async () => {
    mac.value = true
    spotifyStatus.mockResolvedValue(false)
    spotifyLocalCurrent.mockResolvedValue({ artist: 'Band', playing: true, track: 'Local' })

    const { result, unmount } = renderHook(() => useNowPlaying(true))

    await waitFor(() => {
      expect(result.current.current?.track).toBe('Local')
      expect(result.current.source).toBe('local')
    })
    expect(spotifyGetCurrent).not.toHaveBeenCalled()
    unmount()
  })

  it('shares status and current-track requests across concurrent widgets', async () => {
    spotifyStatus.mockResolvedValue(true)
    spotifyGetCurrent.mockResolvedValue({
      album: 'Album',
      album_image_url: null,
      artist: 'Artist',
      playing: true,
      track: 'Track',
      track_url: null,
    })

    const { result, unmount } = renderHook(() => [useNowPlaying(true), useNowPlaying(true)])

    await waitFor(() => {
      expect(result.current[0].current?.track).toBe('Track')
      expect(result.current[1].current?.track).toBe('Track')
    })

    expect(spotifyStatus).toHaveBeenCalledTimes(1)
    expect(spotifyGetCurrent).toHaveBeenCalledTimes(1)
    unmount()
  })
})
