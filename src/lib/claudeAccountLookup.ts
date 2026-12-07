import { useProjectsStore } from '../stores/projectsStore'
import { claudeConfigDirOfTab } from './claudeAccounts'

// Kept apart from `claudeAccounts.ts`, which the store's migrations import: reading the store from
// there would close an import cycle.

/** Finds the tab running in a pty, for code paths that only know the pty. */
export function claudeConfigDirForPty(ptyId: string): string | undefined {
  for (const project of useProjectsStore.getState().projects) {
    for (const terminal of project.terminals) {
      const tab = terminal.tabs.find((entry) => entry.ptyId === ptyId)
      if (tab) return claudeConfigDirOfTab(tab)
    }
  }
  return undefined
}
