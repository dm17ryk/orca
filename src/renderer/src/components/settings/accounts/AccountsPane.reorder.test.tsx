// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { AccountsPane } from './AccountsPane'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState({ settingsSearchQuery: '' })
})

it.each(['Claude', 'Codex', 'Antigravity'])(
  'shows %s reorder controls only with automatic switching on',
  async (provider) => {
    const accounts = ['first', 'second'].map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    useAppStore.setState({ settingsSearchQuery: provider })
    vi.stubGlobal('api', {
      claudeAccounts: {
        list: async () => ({
          accounts: accounts.map((account) => ({
            ...account,
            authMethod: 'subscription-oauth',
            managedAuthRuntime: 'host'
          })),
          activeAccountId: null
        })
      },
      codexAccounts: {
        getPendingLoginUrl: async () => null,
        onPendingLoginUrlChanged: () => () => {},
        list: async () => ({
          accounts: accounts.map((account) => ({ ...account, managedHomeRuntime: 'host' })),
          activeAccountId: null
        })
      },
      codexConfigSync: { status: async () => ({ state: 'idle' }) },
      runtime: {
        call: async ({ method }: { method: string }) => {
          if (method !== 'accounts.antigravityList') {
            throw new Error(`Unexpected runtime call: ${method}`)
          }
          return {
            ok: true,
            result: {
              accounts: accounts.toReversed().map((account) => ({
                ...account,
                authMethod: 'consumer',
                subject: account.id
              })),
              activeAccountId: null,
              selectedAccountId: null,
              currentAccount: null,
              agyInstalled: false
            }
          }
        },
        subscribe: async () => ({ unsubscribe: () => {} })
      }
    })
    const settings: GlobalSettings = {
      ...getDefaultSettings('/fixture'),
      automaticAccountSwitching: false,
      providerAccountOrder: { claude: ['second', 'first'], codex: ['second', 'first'] }
    }
    const pane = (value: GlobalSettings) => (
      <TooltipProvider>
        <AccountsPane
          settings={value}
          updateSettings={() => {}}
          updateSettingsOrThrow={() => {}}
          hostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </TooltipProvider>
    )
    const grips = () => screen.queryAllByRole('button', { name: /^Reorder / })
    const { rerender } = render(pane(settings))
    await screen.findByText('second@example.test')
    expect(grips()).toHaveLength(0)

    const enabled = { ...settings, automaticAccountSwitching: true }
    rerender(pane(enabled))
    expect(grips()).toHaveLength(2)

    rerender(pane({ ...enabled, automaticAccountSwitching: false }))
    expect(grips()).toHaveLength(0)
  }
)

it.each([false, true, undefined])(
  'remote host with experimentalAccountSwitching=%s gates automatic switching and reorder grips',
  async (experiment) => {
    const accounts = ['first', 'second'].map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }))
    useAppStore.setState({ settingsSearchQuery: 'accounts' })
    const snapshot = {
      claude: {
        accounts: accounts.map((account) => ({
          ...account,
          authMethod: 'subscription-oauth',
          managedAuthRuntime: 'host'
        })),
        activeAccountId: null
      },
      codex: { accounts: [], activeAccountId: null },
      rateLimits: {
        claude: null,
        codex: null,
        inactiveClaudeAccounts: [],
        inactiveCodexAccounts: []
      }
    }
    const call = async ({ method }: { method: string }) => {
      if (method === 'status.get') {
        return {
          ok: true,
          result: {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: 1,
            capabilities: []
          }
        }
      }
      if (method === 'settings.get') {
        return {
          ok: true,
          result: {
            settings: {
              ...(experiment !== undefined ? { experimentalAccountSwitching: experiment } : {}),
              automaticAccountSwitching: true,
              providerAccountOrder: { claude: ['second', 'first'] }
            }
          }
        }
      }
      if (method === 'accounts.list') {
        return { ok: true, result: snapshot }
      }
      if (method === 'accounts.antigravityList') {
        return {
          ok: true,
          result: {
            accounts: [],
            activeAccountId: null,
            selectedAccountId: null,
            currentAccount: null,
            agyInstalled: false
          }
        }
      }
      return { ok: true, result: {} }
    }
    vi.stubGlobal('api', {
      claudeAccounts: { list: async () => ({ accounts: [], activeAccountId: null }) },
      codexAccounts: {
        getPendingLoginUrl: async () => null,
        onPendingLoginUrlChanged: () => () => {},
        list: async () => ({ accounts: [], activeAccountId: null })
      },
      codexConfigSync: { status: async () => ({ state: 'idle' }) },
      opencodeGoCredentials: { getStatus: async () => ({ configured: false }) },
      minimaxCredentials: { getStatus: async () => ({ configured: false }) },
      zcodePlanCredentials: { getStatus: async () => ({ configured: false }) },
      deepseekCredentials: { getStatus: async () => ({ configured: false }) },
      runtime: { call, subscribe: async () => ({ unsubscribe: () => {} }) },
      runtimeEnvironments: {
        call,
        cancelSubscription: async () => {},
        subscribe: async (
          request: { method: string },
          callbacks: { onResponse?: (response: unknown) => void }
        ) => {
          const response =
            request.method === 'accounts.subscribe'
              ? { ok: true, result: { type: 'ready', subscriptionId: 'sub-1', snapshot } }
              : await call(request)
          queueMicrotask(() => callbacks.onResponse?.(response))
          return { ok: true, subscriptionId: 'sub-1', unsubscribe: () => {} }
        }
      }
    })
    const environmentId = `env-${String(experiment)}`
    render(
      <TooltipProvider>
        <AccountsPane
          settings={getDefaultSettings('/fixture')}
          updateSettings={() => {}}
          updateSettingsOrThrow={() => {}}
          hostScope={{ target: { kind: 'environment', environmentId }, available: true }}
        />
      </TooltipProvider>
    )
    await screen.findByText('second@example.test')
    if (experiment === false) {
      expect(screen.queryByRole('switch', { name: 'Switch accounts automatically' })).toBeNull()
      expect(screen.queryAllByRole('button', { name: /^Reorder / })).toHaveLength(0)
    } else {
      await screen.findByRole('switch', { name: 'Switch accounts automatically' })
      expect(screen.queryAllByRole('button', { name: /^Reorder / })).toHaveLength(2)
    }
  }
)
