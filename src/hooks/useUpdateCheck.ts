import { useEffect } from 'react'

import { checkForUpdate, type UpdateInfo } from '../lib/updater'
import { useUiStore } from '../stores/uiStore'

/** How often a long-running window asks for a new release. */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60_000
/** Coming back to the window checks again only if the last check is at least this old. */
export const UPDATE_CHECK_ON_FOCUS_AFTER_MS = 10 * 60_000

/**
 * Looks for a new release at startup, every half hour and when the window regains focus after a
 * while, so the notice shows up without reopening the app. A failed check keeps what was known.
 */
export function useUpdateCheck(
  enabled: boolean,
  check: () => Promise<UpdateInfo | null> = checkForUpdate,
): void {
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let running = false
    let lastCheck = 0

    const run = async () => {
      if (running) return
      running = true
      lastCheck = Date.now()
      try {
        const info = await check()
        if (cancelled) return
        const known = useUiStore.getState().updateInfo
        // Only touch the store when the answer changes, so open menus do not rerender every time.
        if (info?.version !== known?.version) useUiStore.getState().setUpdateInfo(info)
      } catch (error) {
        console.error('[update] background check failed:', error)
      } finally {
        running = false
      }
    }

    const onFocus = () => {
      if (Date.now() - lastCheck >= UPDATE_CHECK_ON_FOCUS_AFTER_MS) void run()
    }

    void run()
    const timer = window.setInterval(() => void run(), UPDATE_CHECK_INTERVAL_MS)
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, check])
}
