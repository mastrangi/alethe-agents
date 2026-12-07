import { useProjectsStore } from '../stores/projectsStore'
import { useUiStore } from '../stores/uiStore'
import { type ClaudeAccountUsage, type ClaudeUsage, getClaudeUsage } from './tauri'
import { makeTtlCache } from './ttlCache'
import { isUsageAccessOff } from './usageAccess'

const TTL_MS = 60_000

export const getCachedClaudeUsage = makeTtlCache(getClaudeUsage, TTL_MS)

/**
 * Reads Claude usage into the UI store. The usage API rate limits readily, so a failed read keeps
 * the last reading on screen and records that it could not be refreshed; only a missing token
 * clears it.
 */
export async function loadClaudeUsage(force = false): Promise<ClaudeUsage | null> {
  const { setClaudeUsage, setClaudeUsageError } = useUiStore.getState()
  try {
    const usage = await getCachedClaudeUsage(force)
    setClaudeUsage(usage)
    setClaudeUsageError(null)
    return usage
  } catch (error) {
    // Turned off is a choice, not a failure: leave nothing on screen and report no error.
    if (isUsageAccessOff(error)) {
      setClaudeUsage(null)
      setClaudeUsageError(null)
      return null
    }
    const missingToken = String(error).includes('no_token')
    if (missingToken) setClaudeUsage(null)
    setClaudeUsageError(missingToken ? 'no_token' : 'unavailable')
    return null
  }
}

const accountCaches = new Map<string, (force?: boolean) => Promise<ClaudeUsage>>()

function accountCache(configDir: string) {
  let cache = accountCaches.get(configDir)
  if (!cache) {
    cache = makeTtlCache(() => getClaudeUsage(configDir), TTL_MS)
    accountCaches.set(configDir, cache)
  }
  return cache
}

function accountUsageError(error: unknown): ClaudeAccountUsage['error'] {
  const text = String(error)
  if (text.includes('no_token')) return 'no_token'
  if (text.includes('token_expired')) return 'token_expired'
  return 'unavailable'
}

/**
 * Reads the usage of every extra Claude account into the UI store, one account after the other so
 * the rate-limited usage service sees no burst. Like the default account, a refused refresh keeps
 * the last reading; a missing or expired login clears it.
 */
export async function loadClaudeAccountsUsage(force = false): Promise<void> {
  const accounts = useProjectsStore.getState().preferences.claudeAccounts ?? []
  const previous = useUiStore.getState().claudeAccountUsage
  const next: Record<string, ClaudeAccountUsage> = {}
  for (const account of accounts) {
    try {
      next[account.id] = { usage: await accountCache(account.configDir)(force), error: null }
    } catch (error) {
      if (isUsageAccessOff(error)) return useUiStore.getState().setClaudeAccountUsage({})
      const reason = accountUsageError(error)
      next[account.id] = {
        usage: reason === 'unavailable' ? (previous[account.id]?.usage ?? null) : null,
        error: reason,
      }
    }
  }
  useUiStore.getState().setClaudeAccountUsage(next)
}
