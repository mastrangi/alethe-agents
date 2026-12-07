import { describe, expect, it } from 'vitest'

import {
  claudeAccountEnv,
  claudeAccountIdFor,
  claudeConfigDirOfTab,
  isValidClaudeConfigDir,
  normalizeClaudeAccounts,
} from './claudeAccounts'

describe('claude accounts', () => {
  it('accepts only absolute folders', () => {
    expect(isValidClaudeConfigDir('/Users/me/.claude-work')).toBe(true)
    expect(isValidClaudeConfigDir('C:\\Users\\me\\.claude-work')).toBe(true)
    expect(isValidClaudeConfigDir('~/.claude-work')).toBe(false)
    expect(isValidClaudeConfigDir('relative/dir')).toBe(false)
    expect(isValidClaudeConfigDir('/tmp/a\nb')).toBe(false)
    expect(isValidClaudeConfigDir('')).toBe(false)
  })

  it('sets CLAUDE_CONFIG_DIR only for Claude tabs on another account', () => {
    expect(claudeAccountEnv('claude', '/Users/me/.claude-work')).toEqual({
      CLAUDE_CONFIG_DIR: '/Users/me/.claude-work',
    })
    expect(claudeAccountEnv('claude', undefined)).toEqual({})
    expect(claudeAccountEnv('claude', '~/.claude-work')).toEqual({})
    expect(claudeAccountEnv('codex', '/Users/me/.claude-work')).toEqual({})
  })

  it('reads the account of Claude tabs only', () => {
    expect(claudeConfigDirOfTab({ type: 'claude', claudeConfigDir: ' /a ' })).toBe('/a')
    expect(claudeConfigDirOfTab({ type: 'codex', claudeConfigDir: '/a' })).toBeUndefined()
    expect(claudeConfigDirOfTab({ type: 'claude' })).toBeUndefined()
    expect(claudeConfigDirOfTab(null)).toBeUndefined()
  })

  it('drops malformed and duplicate accounts', () => {
    expect(
      normalizeClaudeAccounts([
        { id: 'work', name: 'Work', configDir: '/a' },
        { id: 'work', name: 'Again', configDir: '/b' },
        { id: 'other', name: 'Same folder', configDir: '/a' },
        { id: 'bad id', name: 'Bad', configDir: '/c' },
        { id: 'home', name: 'Home', configDir: '~/.claude-home' },
        { id: 'empty', name: '  ', configDir: '/d' },
        'junk',
      ]),
    ).toEqual([{ id: 'work', name: 'Work', configDir: '/a' }])
    expect(normalizeClaudeAccounts(undefined)).toEqual([])
  })

  it('derives a unique id from the name', () => {
    expect(claudeAccountIdFor('Conta Teams', [])).toBe('conta-teams')
    expect(claudeAccountIdFor('Conta Teams', ['conta-teams'])).toBe('conta-teams-2')
    expect(claudeAccountIdFor('Ação', [])).toBe('acao')
    expect(claudeAccountIdFor('!!!', [])).toBe('conta')
  })
})
