import { describe, expect, it } from 'vitest'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat/native-chat-types'
import { buildSubagentPanelModel, formatSubagentElapsed } from './native-chat-subagents-panel-model'
import { foldSubagentHistory, NO_SUBAGENT_HISTORY } from './native-chat-subagent-panel-history'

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
    entries.map((entry, i) => [
      entry.id,
      {
        entry,
        rosterItemId: 'item',
        rosterPosition: { sequence: (i + 1) * 10 } as never,
        rosterRevision: 1
      }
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
    const unknownStart = buildSubagentPanelModel(
      [row('x', { firstObservedAt: 0 })],
      undefined,
      true
    )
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
    // After a /clear at sequence 15, the roster's earlier agents belong to the cleared conversation.
    const cleared = roster(
      { id: 'old', label: 'Old', state: 'completed' },
      { id: 'new', label: 'New', state: 'completed' }
    )
    expect(buildSubagentPanelModel([], cleared, true, [], 15).done.map((r) => r.key)).toEqual([
      'roster:new'
    ])
  })
})

describe('legacy Codex agent ids', () => {
  it('matches a codex-agent: row to its roster entry and opens the bare thread id', () => {
    const model = buildSubagentPanelModel(
      [row('codex-agent:t1')],
      roster({ id: 't1', label: 'Child', state: 'working' }),
      true
    )
    expect(model.active.map((r) => [r.key, r.agentId])).toEqual([['codex-agent:t1', 't1']])
  })
})

describe('foldSubagentHistory', () => {
  it('moves work that left the running list to finished, keeping its owner and nesting', () => {
    const live = [row('lead', { owned: [row('child', { owned: [row('grand')] }), row('cmd')] })]
    const first = foldSubagentHistory(NO_SUBAGENT_HISTORY, live, 1_000)
    // The child's subtree ends while its owner still runs; the owner then ends too.
    const second = foldSubagentHistory(first, [row('lead', { owned: [row('cmd')] })], 2_000)
    expect(second.finished.map((t) => [t.id, t.owned.map((o) => o.id), t.settled])).toEqual([
      ['child', ['grand'], true]
    ])
    const third = foldSubagentHistory(second, [], 3_000)
    expect(third.finished.map((t) => [t.id, t.settledAt])).toEqual([
      ['lead', 3_000],
      ['child', 2_000]
    ])
    // Work that runs again leaves the finished list; what it finished before stays, on its own.
    expect(foldSubagentHistory(third, [row('child')], 4_000).finished.map((t) => t.id)).toEqual([
      'lead',
      'grand'
    ])
    // Also when an older host names it `codex-agent:<id>`.
    expect(
      foldSubagentHistory(third, [row('codex-agent:child')], 4_000).finished.map((t) => t.id)
    ).toEqual(['lead', 'grand'])
  })

  it('drops finished copies of work that runs again under a new row id or a new owner', () => {
    const done = foldSubagentHistory(
      foldSubagentHistory(
        NO_SUBAGENT_HISTORY,
        [
          row('u1', { providerId: 't1' }),
          row('lead', { owned: [row('helper', { owned: [row('shell', { kind: 'command' })] })] })
        ],
        1_000
      ),
      [],
      2_000
    )
    // t1 resumes as a new child-work row; the helper resumes on its own, outside its finished owner, and its
    // finished shell stays under the owner.
    const resumed = foldSubagentHistory(
      done,
      [row('u2', { providerId: 't1' }), row('helper')],
      3_000
    )
    expect(resumed.finished.map((t) => [t.id, t.owned.map((o) => o.id)])).toEqual([
      ['lead', ['shell']]
    ])
    // The owner resumes too: the shell it finished stays in Done on its own.
    expect(
      foldSubagentHistory(
        resumed,
        [row('u2', { providerId: 't1' }), row('lead'), row('helper')],
        4_000
      ).finished.map((t) => t.id)
    ).toEqual(['shell'])
  })

  it('shows finished trees in Done with the roster ending for agents', () => {
    const history = foldSubagentHistory(
      foldSubagentHistory(NO_SUBAGENT_HISTORY, [row('a1')], 1_000),
      [],
      2_000
    )
    const model = buildSubagentPanelModel(
      [],
      roster({ id: 'a1', label: 'A1', state: 'failed', settledAt: 1_500 }),
      true,
      history.finished
    )
    // The roster's end time wins over when the history saw the agent gone (2_000).
    expect(model.done.map((r) => [r.key, r.state, r.running, r.settledAt])).toEqual([
      ['a1', 'failed', false, 1_500]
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
