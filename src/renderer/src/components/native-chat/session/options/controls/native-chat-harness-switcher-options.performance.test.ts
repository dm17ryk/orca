import { expect, it, vi } from 'vitest'
import type * as setup from '../../../../agent/agent-launch-setup-state'
import { agentLaunchSetupState } from '../../../../agent/agent-launch-setup-state'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { harnessRailPick } from './native-chat-harness-switcher-options'

vi.mock('../../../../agent/agent-launch-setup-state', async (actual) => {
  const real = await actual<typeof setup>()
  return { ...real, agentLaunchSetupState: vi.fn(real.agentLaunchSetupState) }
})

it("derives a rail agent's default pick once, not on every click", () => {
  const codex: AgentPickerEntry = {
    agent: 'codex',
    label: 'Codex',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: Array.from({ length: 1000 }, (_, i) => ({
        id: `m-${i}`,
        label: `M ${i}`,
        isDefault: i === 0,
        efforts: []
      }))
    },
    catalogRead: 'settled'
  }
  for (let click = 0; click < 5; click += 1) {
    expect(harnessRailPick('codex', 'claude', 'claude', codex)?.agent).toBe('codex')
  }
  // Perf contract from #56391: each click derived the whole setup state, reading the catalog three times.
  expect(vi.mocked(agentLaunchSetupState).mock.calls.length).toBe(1)
})
