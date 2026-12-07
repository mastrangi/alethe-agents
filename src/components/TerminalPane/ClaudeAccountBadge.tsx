import { useT } from '../../lib/i18n'
import { useProjectsStore } from '../../stores/projectsStore'
import styles from './WslBadge.module.css'

type ClaudeAccountBadgeProps = {
  /** The tab's `CLAUDE_CONFIG_DIR`; nothing is shown for the default account. */
  configDir?: string
}

/** Names the Claude account a pane runs on, so two accounts side by side are told apart. */
export function ClaudeAccountBadge({ configDir }: ClaudeAccountBadgeProps) {
  const t = useT()
  const account = useProjectsStore((s) =>
    configDir
      ? (s.preferences.claudeAccounts ?? []).find((entry) => entry.configDir === configDir)
      : undefined,
  )
  if (!configDir) return null
  const name = account?.name ?? configDir.split(/[\\/]/).filter(Boolean).pop() ?? configDir
  const label = t('term.claudeAccountBadgeLabel', { name, folder: configDir })

  return (
    <span className={styles.badge} title={label} aria-label={label}>
      {name}
    </span>
  )
}
