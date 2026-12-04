import { useEffect, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  automaticAccountSwitchAcceptedAt,
  readHostOwnedSetting
} from '../../../../../../shared/settings/host-owned-settings'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsTitleWithBadge } from '../../form-controls/SettingsTitleWithBadge'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

const readSetting = (settings: HostSettingsReply) =>
  readHostOwnedSetting(settings, 'automaticAccountSwitching')
export function useAutomaticAccountSwitching({
  available,
  environmentId,
  settings,
  updateSettingsOrThrow
}: {
  available: boolean
  environmentId: string | null
} & Pick<AccountsPaneSectionModel, 'settings' | 'updateSettingsOrThrow'>) {
  const t = useTranslate()
  const owner = available ? environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const { setting, retry, update } = useServerSettingValue({
    environmentId: owner,
    read: readSetting,
    updateFailedMessage
  })
  useEffect(
    () =>
      owner ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(owner)) : undefined,
    [owner, retry]
  )
  if (!available || (owner && setting.state !== 'ready')) {
    return null
  }
  const value = setting.state === 'ready' ? setting.value : settings.automaticAccountSwitching
  return {
    enabled: automaticAccountSwitchAcceptedAt(value) !== undefined,
    save: async (on: boolean) => {
      const patch = { automaticAccountSwitching: on ? { acceptedAt: Date.now() } : null }
      try {
        await (owner ? update(patch) : updateSettingsOrThrow(patch))
      } catch {
        toast.error(updateFailedMessage)
      }
    }
  }
}

export function AutomaticAccountSwitchingSetting({
  label,
  badge,
  switching: { enabled, save: saveSetting }
}: {
  label: string
  badge?: React.ReactNode
  switching: NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>
}): React.JSX.Element {
  const t = useTranslate()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, startTransition] = useTransition()
  const save = (on: boolean) => {
    startTransition(() => saveSetting(on))
  }
  return (
    <>
      <div id="accounts-automatic-switch" className="scroll-mt-6">
        <SettingsGroup>
          <SearchableSetting title={label} forceVisible>
            <SettingsSwitchRow
              label={<SettingsTitleWithBadge title={label} badge={badge} />}
              ariaLabel={label}
              checked={enabled}
              disabled={saving}
              onChange={() => (enabled ? save(false) : setConfirmOpen(true))}
            />
          </SearchableSetting>
        </SettingsGroup>
      </div>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent size="confirm" surface="security" initialFocus="cancel">
          <DialogHeader>
            <DialogTitle>
              {t('accounts.automaticSwitch.dialogTitle', 'Switch accounts automatically?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'accounts.automaticSwitch.risk',
                "When an agent's account runs out of usage, Orca will switch to your next saved account. Providers set their own rules for using multiple accounts."
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>{t('accounts.automaticSwitch.cancel', 'Cancel')}</DialogCancel>
            <Button
              size="sm"
              disabled={saving}
              onClick={() => {
                setConfirmOpen(false)
                save(true)
              }}
            >
              {t('accounts.automaticSwitch.confirm', 'Turn on')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
