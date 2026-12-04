import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { hasAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../../managed-data-accounts/service'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'

const SELECTION_KEYS = [
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime',
  'agentDefaultEnv',
  'nativeChatInheritShellEnvironment',
  'nativeChatShellEnvironmentVariables'
] as const satisfies readonly (keyof ReturnType<RuntimeStore['getSettings']>)[]

/** Event-driven wakes for chats waiting on an account move when account selection changes. */
export function accountMoveReleases(
  settings: () => Pick<RuntimeStore, 'onSettingsChanged'> | null
): NonNullable<StructuredAgentSessionHostDeps['accountMoveWakes']> {
  return {
    subscribe: (wake) => {
      const stops = [
        settings()?.onSettingsChanged?.((updates) => {
          if (SELECTION_KEYS.some((key) => key in updates)) {
            wake()
          }
        }),
        hasAppEnvironment() ? getManagedDataAccountService().onChanged(() => wake()) : undefined,
        AGY_HOST_SELECTION.onChanged(() => wake())
      ]
      return () => {
        stops.forEach((stop) => stop?.())
      }
    }
  }
}
