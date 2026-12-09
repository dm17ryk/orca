import { defineFixture } from '../../../component-fixtures/component-fixture'
import type {
  SubagentPanelModel,
  SubagentPanelRow
} from '../../native-chat/subagents/native-chat-subagents-panel-model'
import { SubagentsPanelList } from './SubagentsPanel'

const now = Date.now()
const SEC = 1000

type FixtureRow = Omit<SubagentPanelRow, 'running'>

const rows: { active: FixtureRow[]; done: FixtureRow[] } = {
  active: [
    {
      key: 'lead',
      agentId: 'lead',
      name: 'Plan the auth refactor',
      kind: 'agent',
      state: 'monitoring',
      depth: 0,
      startedAt: now - 412 * SEC,
      stopId: null
    },
    {
      key: 'explore',
      agentId: 'explore',
      name: 'Map token refresh callers',
      kind: 'agent',
      state: 'working',
      depth: 1,
      startedAt: now - 185 * SEC,
      stopId: 'explore'
    },
    {
      key: 'grep',
      agentId: 'grep',
      name: 'Search legacy session cookies',
      kind: 'agent',
      state: 'working',
      depth: 2,
      startedAt: now - 42 * SEC,
      stopId: 'grep'
    },
    {
      key: 'tests',
      agentId: null,
      name: 'pnpm vitest run auth',
      kind: 'command',
      state: 'working',
      depth: 1,
      startedAt: now - 12 * SEC,
      stopId: 'tests'
    }
  ],
  done: [
    {
      key: 'review',
      agentId: 'review',
      name: 'Review the session store diff',
      kind: 'agent',
      state: 'done',
      depth: 0,
      startedAt: now - 1_900 * SEC,
      settledAt: now - 1_520 * SEC,
      stopId: null
    },
    {
      key: 'docs',
      agentId: 'docs',
      name: 'Check refresh race in docs',
      kind: 'agent',
      state: 'failed',
      depth: 1,
      startedAt: now - 1_800 * SEC,
      settledAt: now - 1_760 * SEC,
      stopId: null
    },
    {
      key: 'roster:old',
      agentId: 'old',
      name: 'Audit cookie flags',
      kind: 'agent',
      state: 'interrupted',
      depth: 0,
      stopId: null
    }
  ]
}

const model: SubagentPanelModel = {
  active: rows.active.map((row) => ({ ...row, running: true })),
  done: rows.done.map((row) => ({ ...row, running: false }))
}

const stop = { stoppingTaskIds: new Set(['grep']), stoppingAll: false, onStop: () => {} }

function Panel({ empty = false }: { empty?: boolean }) {
  return (
    <div className="flex h-[420px] flex-col bg-sidebar">
      <SubagentsPanelList
        model={empty ? { active: [], done: [] } : model}
        now={now}
        stop={stop}
        onOpen={() => {}}
      />
    </div>
  )
}

export const nested = defineFixture({ width: 320, render: () => <Panel /> })

export const empty = defineFixture({ width: 320, render: () => <Panel empty /> })
