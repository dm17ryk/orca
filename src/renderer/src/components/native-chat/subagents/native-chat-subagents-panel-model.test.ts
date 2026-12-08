import { describe, expect, it } from 'vitest'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat/native-chat-types'
import { buildSubagentPanelModel, formatSubagentElapsed } from './native-chat-subagents-panel-model'

function row(id: string, patch: Partial<AgentChildRowModel> = {}): AgentChildRowModel {
  const settled = patch.settled ?? false
  return {
    id,
    providerId: id,
    kind: 'agent',
    displayState: settled ? 'done' : 'working',
    name: id,
    detail: null,
    firstObservedAt: 1_000,
    recencyAt: 1_000,
    canStop: !settled,
    settled,
    owned: [],
    ...patch
  }
}

function roster(...entries: NativeChatSubagentEntry[]): StructuredAgentSubagentRoster {
  return new Map(
    entries.map((entry) => [
      entry.id,
      { entry, rosterItemId: 'item', rosterPosition: { seq: 1 } as never, rosterRevision: 1 }
    ])
  )
}

describe('buildSubagentPanelModel', () => {
  it('keeps a finished owner in Active while a nested agent still runs', () => {
    const tree = row('lead', {
      settled: true,
      settledAt: 5_000,
      owned: [row('child', { owned: [row('grandchild')] })]
    })
    const model = buildSubagentPanelModel([tree], undefined, true)
    expect(buildSubagentPanelModel([tree], undefined, false).active[1].stopId).toBeNull()
    expect(model.active.map((r) => [r.key, r.depth])).toEqual([
      ['lead', 0],
      ['child', 1],
      ['grandchild', 2]
    ])
    expect(model.active[0].stopId).toBeNull()
    expect(model.active.map((r) => r.running)).toEqual([false, true, true])
    expect(model.active[1].stopId).toBe('child')
    expect(model.done).toEqual([])
  })

  it('lists settled trees newest first and opens only agents', () => {
    const older = row('older', { settled: true, settledAt: 2_000 })
    const newer = row('newer', {
      settled: true,
      settledAt: 1_000,
      owned: [row('cmd', { kind: 'command', settled: true, settledAt: 9_000 })]
    })
    const model = buildSubagentPanelModel([older, newer], undefined, true)
    expect(model.done.map((r) => r.key)).toEqual(['newer', 'cmd', 'older'])
    expect(model.done[1].agentId).toBeNull()
    const unknownStart = buildSubagentPanelModel([row('x', { firstObservedAt: 0 })], undefined, true)
    expect(unknownStart.active[0].startedAt).toBeUndefined()
  })

  it('adds roster agents the trees no longer hold, without duplicating live ones', () => {
    const model = buildSubagentPanelModel(
      [row('live')],
      roster(
        { id: 'live', label: 'Live', state: 'working' },
        { id: 'gone', label: 'Gone', state: 'completed', settledAt: 3_000 },
        { id: 'still', label: 'Still', state: 'working' }
      ),
      true
    )
    expect(model.active.map((r) => r.key)).toEqual(['live', 'roster:still'])
    expect(model.done.map((r) => [r.key, r.state, r.agentId])).toEqual([
      ['roster:gone', 'done', 'gone']
    ])
  })
})

describe('formatSubagentElapsed', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatSubagentElapsed(12_400)).toBe('12s')
    expect(formatSubagentElapsed(185_000)).toBe('3m 05s')
    expect(formatSubagentElapsed(3_720_000)).toBe('1h 02m')
  })
})
