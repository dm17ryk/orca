import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
const ENV = [
  'agentDefaultEnv',
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables'
] as const
const BY_PROVIDER = {
  claude: [
    'activeClaudeManagedAccountId',
    'activeClaudeManagedAccountIdsByRuntime',
    'claudeManagedAccounts'
  ],
  codex: [
    'activeCodexManagedAccountId',
    'activeCodexManagedAccountIdsByRuntime',
    'codexManagedAccounts'
  ]
} as const
/** Event-driven wakes and zero-IO selection tokens for chats waiting on an account move. */
export function accountMoveReleases(
  settings: () => Pick<RuntimeStore, 'onSettingsChanged' | 'getSettings'> | null
): NonNullable<StructuredAgentSessionHostDeps['accountMoveWakes']> {
  return {
    subscribe: (wake) => {
      const stops = [
        settings()?.onSettingsChanged?.((u) => {
          if (ENV.some((k) => k in u)) {
            return wake()
          }
          for (const p of ['claude', 'codex'] as const) {
            if (BY_PROVIDER[p].some((k) => k in u)) {
              wake(p)
            }
          }
        }),
        hasAppEnvironment()
          ? getManagedDataAccountService().onChanged(() => wake('acp'))
          : undefined,
        AGY_HOST_SELECTION.onChanged(() => wake('antigravity'))
      ]
      return () => stops.forEach((s) => s?.())
    },
    selectionToken: (p: StructuredAgentId) => {
      if (p === 'antigravity') {
        return AGY_HOST_SELECTION.target()
      }
      const s = settings()?.getSettings?.()
      return s && (p === 'claude' || p === 'codex')
        ? JSON.stringify([...BY_PROVIDER[p], ...ENV].map((k) => s[k]))
        : null
    }
  }
}
