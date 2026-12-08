import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/updater', () => ({ checkForUpdate: vi.fn() }))

import { useUiStore } from '../stores/uiStore'
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_ON_FOCUS_AFTER_MS,
  useUpdateCheck,
} from './useUpdateCheck'

const info = { version: '9.9.9', currentVersion: '1.0.0', notes: null, date: null }

describe('useUpdateCheck', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useUiStore.getState().setUpdateInfo(null)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks at startup, on an interval and on focus after a while', async () => {
    const check = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(info)
    const { unmount } = renderHook(() => useUpdateCheck(true, check))
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)
    expect(useUiStore.getState().updateInfo).toBeNull()

    // Focus right after a check does not ask again.
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_ON_FOCUS_AFTER_MS)
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(2)
    expect(useUiStore.getState().updateInfo?.version).toBe('9.9.9')

    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS)
    expect(check).toHaveBeenCalledTimes(3)
    unmount()
  })

  it('keeps the known update when a check fails', async () => {
    useUiStore.getState().setUpdateInfo(info)
    const check = vi.fn().mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = renderHook(() => useUpdateCheck(true, check))
    await vi.advanceTimersByTimeAsync(0)
    expect(useUiStore.getState().updateInfo?.version).toBe('9.9.9')
    unmount()
  })
})
