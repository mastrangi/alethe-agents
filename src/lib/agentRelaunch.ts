import { useProjectsStore } from '../stores/projectsStore'
import { useTerminalsStore } from '../stores/terminalsStore'
import { preparePtyRuntimeLaunch } from './agentRuntimeAdapter'
import { claudeConfigDirForPty } from './claudeAccountLookup'
import { claudeAccountEnv } from './claudeAccounts'
import { claudeLaunchExtras, recordClaudeLaunch } from './claudeMcpConfigs'
import { ptyLaunchTarget } from './ptyLaunchTarget'
import { type AgentLaunch, buildAgentLaunch } from './sessionLaunch'
import { restartPty } from './tauri'
import type { AgentRuntimeProfile, AgentType } from './types'

/**
 * Replaces the process in a pane's pty with a fresh launch of its agent. Every relaunch goes
 * through here so a Claude pane always gets its MCP servers and hooks back, which it only reads at
 * launch (#248). Throws when the restart fails; the launch is only recorded once it went through.
 */
export async function relaunchAgentPty({
  ptyId,
  agent,
  runtimeProfile,
  extraArgs,
  sessionId,
  cwd,
  graphifyRepo,
  runAsAdmin,
}: {
  ptyId: string
  agent: AgentType
  runtimeProfile?: AgentRuntimeProfile
  extraArgs?: string[]
  sessionId?: string
  cwd?: string
  graphifyRepo?: string | null
  runAsAdmin?: boolean
}): Promise<AgentLaunch> {
  const prepared = preparePtyRuntimeLaunch(agent, runtimeProfile, extraArgs ?? [], undefined, {
    claudeFullscreen: useProjectsStore.getState().preferences.claudeFullscreen,
  })
  const extras =
    agent === 'claude' ? await claudeLaunchExtras({ ptyId, cwd, graphifyRepo }) : undefined
  const launch = buildAgentLaunch(
    agent,
    prepared.args,
    sessionId,
    undefined,
    extras?.mcpConfigPaths,
    extras?.hooksSettingsPath,
  )
  useTerminalsStore.getState().beginRestart(ptyId)
  await restartPty({
    id: ptyId,
    cols: 80,
    rows: 24,
    // A plain shell tab has no CLI and restarts on the shell chosen in Preferences, if any.
    ...ptyLaunchTarget(agent),
    cwd: cwd || undefined,
    extraArgs: launch.args,
    runAsAdmin: agent === 'shell' && runAsAdmin,
    // The pane's tab says which Claude account it runs on, so a restart or a resumed conversation
    // keeps it instead of falling back to the default account.
    env: {
      ...(prepared.env ?? {}),
      ...claudeAccountEnv(agent, claudeConfigDirForPty(ptyId)),
      ALETHE_PLANNER: ptyId,
    },
  })
  if (extras) recordClaudeLaunch(ptyId, extras.orchestrator)
  return launch
}
