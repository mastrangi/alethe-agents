import type { ClaudeAccount, SubTab } from './types'

/**
 * Extra Claude Code accounts. Each one is a separate `CLAUDE_CONFIG_DIR`: its own login, settings,
 * skills, memory, MCP servers and transcripts. The default account is no entry at all — a tab
 * without `claudeConfigDir` runs Claude with its usual `~/.claude`, exactly as before.
 */

/** Shared empty list, so store selectors stay referentially stable when no account is set. */
export const NO_CLAUDE_ACCOUNTS: readonly ClaudeAccount[] = []

const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const MAX_ACCOUNTS = 12

/**
 * A folder Alethe can hand to Claude. It must be absolute: `CLAUDE_CONFIG_DIR` reaches the process
 * as a plain environment variable, so nothing would expand a `~`.
 */
export function isValidClaudeConfigDir(dir: string): boolean {
  const trimmed = dir.trim()
  if (!trimmed || trimmed.length > 512) return false
  if (/[\0\r\n]/.test(trimmed)) return false
  return trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
}

export function normalizeClaudeAccounts(raw: unknown): ClaudeAccount[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const seenDirs = new Set<string>()
  const accounts: ClaudeAccount[] = []
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') continue
    const entry = candidate as Record<string, unknown>
    const id = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : ''
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 40) : ''
    const configDir = typeof entry.configDir === 'string' ? entry.configDir.trim() : ''
    if (!ACCOUNT_ID_RE.test(id) || !name || !isValidClaudeConfigDir(configDir)) continue
    if (seenIds.has(id) || seenDirs.has(configDir)) continue
    seenIds.add(id)
    seenDirs.add(configDir)
    accounts.push({ id, name, configDir })
    if (accounts.length >= MAX_ACCOUNTS) break
  }
  return accounts
}

/** A stable id from the name the person typed, unique among the accounts already saved. */
export function claudeAccountIdFor(name: string, taken: readonly string[]): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'conta'
  let id = base
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`
  return id
}

/**
 * The environment a Claude process needs to run on a given account. Applied to every launch and
 * relaunch of the pane, so a restart or a resumed conversation stays on the same account.
 */
export function claudeAccountEnv(
  agent: string | null | undefined,
  configDir: string | null | undefined,
): Record<string, string> {
  if (agent !== 'claude') return {}
  const dir = configDir?.trim()
  return dir && isValidClaudeConfigDir(dir) ? { CLAUDE_CONFIG_DIR: dir } : {}
}

/** The account a tab was opened on, or `undefined` for the default one. */
export function claudeConfigDirOfTab(
  tab: Pick<SubTab, 'type' | 'claudeConfigDir'> | null | undefined,
) {
  return tab?.type === 'claude' ? tab.claudeConfigDir?.trim() || undefined : undefined
}
