import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  automaticAccountSwitchHistoryWrites,
  cancelAutomaticAccountSwitchCuts
} from '../../../shared/settings/host-owned-settings'

export function applyAutomaticAccountSwitchSettingsUpdate(
  current: GlobalSettings,
  requested: Partial<GlobalSettings>,
  updates: Partial<GlobalSettings>
): void {
  if (!automaticAccountSwitchHistoryWrites.delete(requested)) {
    delete updates.automaticAccountSwitchHistory
  }
  if (requested.automaticAccountSwitching === undefined) {
    return
  }
  const enabled = requested.automaticAccountSwitching === true
  updates.automaticAccountSwitching = enabled
  if (current.automaticAccountSwitching === true && !enabled) {
    Object.assign(
      updates,
      cancelAutomaticAccountSwitchCuts(current, AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
    )
  }
}
