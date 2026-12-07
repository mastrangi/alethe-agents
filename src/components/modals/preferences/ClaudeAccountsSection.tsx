import { Trash2, UserRound } from 'lucide-react'
import { useState } from 'react'

import {
  claudeAccountIdFor,
  isValidClaudeConfigDir,
  NO_CLAUDE_ACCOUNTS,
} from '../../../lib/claudeAccounts'
import { pickDirectory } from '../../../lib/dialog'
import { useT } from '../../../lib/i18n'
import { useProjectsStore } from '../../../stores/projectsStore'
import controls from '../controls.module.css'
import styles from '../PreferencesModal.module.css'
import local from './ClaudeAccountsSection.module.css'

const MAX_ACCOUNTS = 12

/**
 * Extra Claude Code accounts. Each is a folder used as `CLAUDE_CONFIG_DIR`, so its login, skills,
 * memory and MCP servers never mix with the default account. New Claude terminals pick one in the
 * New session dialog.
 */
export function ClaudeAccountsSection() {
  const t = useT()
  const accounts = useProjectsStore(
    (state) => state.preferences.claudeAccounts ?? NO_CLAUDE_ACCOUNTS,
  )
  const setPreferences = useProjectsStore((state) => state.setPreferences)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [error, setError] = useState<string | null>(null)

  const pickFolder = async () => {
    const dir = await pickDirectory({ defaultPath: folder || undefined })
    if (dir) {
      setFolder(dir)
      setError(null)
    }
  }

  const add = () => {
    const trimmedName = name.trim()
    const trimmedFolder = folder.trim()
    if (!trimmedName) return setError(t('prefs.claudeAccountsErrorName'))
    if (!isValidClaudeConfigDir(trimmedFolder))
      return setError(t('prefs.claudeAccountsErrorFolder'))
    if (accounts.some((account) => account.configDir === trimmedFolder)) {
      return setError(t('prefs.claudeAccountsErrorTaken'))
    }
    if (accounts.length >= MAX_ACCOUNTS) return setError(t('prefs.claudeAccountsErrorLimit'))
    const id = claudeAccountIdFor(
      trimmedName,
      accounts.map((account) => account.id),
    )
    setPreferences({
      claudeAccounts: [
        ...accounts,
        { id, name: trimmedName.slice(0, 40), configDir: trimmedFolder },
      ],
    })
    setName('')
    setFolder('')
    setError(null)
  }

  const remove = (id: string) =>
    setPreferences({ claudeAccounts: accounts.filter((account) => account.id !== id) })

  return (
    // The account list and the form stay in separate blocks: `.agentList` styles every label as a
    // card and every input as a checkbox, which would squash the text fields.
    <div className={styles.integrationFields}>
      {accounts.length > 0 ? (
        <div className={styles.agentList}>
          {accounts.map((account) => (
            <div key={account.id} className={styles.cliPathRow}>
              <span className={styles.agentIcon}>
                <UserRound size={18} />
              </span>
              <span className={styles.agentCopy}>
                <strong>{account.name}</strong>
                <span className={styles.cliPathValue} title={account.configDir}>
                  {account.configDir}
                </span>
              </span>
              <span className={styles.cliPathActions}>
                <button
                  type="button"
                  onClick={() => remove(account.id)}
                  aria-label={t('prefs.claudeAccountsRemove', { name: account.name })}
                  title={t('prefs.claudeAccountsRemove', { name: account.name })}
                >
                  <Trash2 size={14} />
                </button>
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <label>
        <span>{t('prefs.claudeAccountsName')}</span>
        <input
          className={controls.input}
          value={name}
          maxLength={40}
          placeholder={t('prefs.claudeAccountsNamePlaceholder')}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          spellCheck={false}
        />
      </label>
      <div className={local.folderRow}>
        <label>
          <span>{t('prefs.claudeAccountsFolder')}</span>
          <input
            className={controls.input}
            value={folder}
            placeholder={t('prefs.claudeAccountsFolderPlaceholder')}
            onChange={(event) => {
              setFolder(event.target.value)
              setError(null)
            }}
            spellCheck={false}
          />
        </label>
        <span className={styles.cliPathActions}>
          <button type="button" onClick={() => void pickFolder()}>
            {t('prefs.claudeAccountsPickFolder')}
          </button>
        </span>
      </div>
      <div className={styles.cliPathActions}>
        <button type="button" onClick={add}>
          {t('prefs.claudeAccountsAdd')}
        </button>
      </div>
      {error ? <p className={styles.cliWarning}>{error}</p> : null}
      <p>{t('prefs.claudeAccountsHint')}</p>
    </div>
  )
}
