// The right sidebar's Subagents panel: the chat's child-work trees and its roster, split into running and finished.

import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import type { AgentChildWorkKind } from '../../../../../shared/agent-status/child-work/agent-status-child-work'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import { backgroundTaskRowStopId } from '../../../../../shared/agent-status/presentation/background-tasks/background-task-roster'
import { SUBAGENT_DOT_STATE } from './NativeChatSubagentStatusIcon'

export type SubagentPanelRow = {
  key: string
  /** The id that opens the agent's transcript; null for work that has none. */
  agentId: string | null
  name: string
  kind: AgentChildWorkKind
  state: AgentDotState
  /** Still running, whatever its dot says (a blocked or waiting row runs too). */
  running: boolean
  /** Nesting under the row's owner, 0 for top-level work. */
  depth: number
  startedAt?: number
  settledAt?: number
  /** The id Stop names, while the work runs and the host can stop it. */
  stopId: string | null
}

export type SubagentPanelModel = {
  active: SubagentPanelRow[]
  done: SubagentPanelRow[]
}

// Older hosts name a Codex child's background task `codex-agent:<thread>` (codexAgentBackgroundTaskId);
// its transcript and the roster use the bare thread id.
const LEGACY_CODEX_AGENT_PREFIX = 'codex-agent:'

/** The id the roster and the transcript know an agent row by. */
export function subagentRosterId(providerId: string): string {
  return providerId.startsWith(LEGACY_CODEX_AGENT_PREFIX)
    ? providerId.slice(LEGACY_CODEX_AGENT_PREFIX.length)
    : providerId
}

function rowAgentId(row: AgentChildRowModel): string | null {
  return row.kind === 'agent' && row.providerId ? subagentRosterId(row.providerId) : null
}

function rowName(row: AgentChildRowModel): string {
  const base = row.name || row.agentType || ''
  return row.idSuffix ? `${base} ${row.idSuffix}`.trim() : base
}

type FlattenContext = {
  supportsStop: boolean
  roster: StructuredAgentSubagentRoster | undefined
}

/** A finished agent reads its ending from the roster, which outlives the host's running list. */
function rowState(
  row: AgentChildRowModel,
  agentId: string | null,
  context: FlattenContext
): AgentDotState {
  const named = row.settled && agentId ? context.roster?.get(agentId) : undefined
  return named ? SUBAGENT_DOT_STATE[named.entry.state] : row.displayState
}

function flattenTree(
  row: AgentChildRowModel,
  depth: number,
  context: FlattenContext,
  out: SubagentPanelRow[]
): void {
  const agentId = rowAgentId(row)
  // The roster knows when an agent really ended; the history only knows when it saw the agent gone, which for a chat
  // that was closed meanwhile is when it reopened.
  const rosterSettledAt =
    row.settled && agentId ? context.roster?.get(agentId)?.entry.settledAt : undefined
  out.push({
    key: row.id,
    agentId,
    name: rowName(row),
    kind: row.kind,
    state: rowState(row, agentId, context),
    running: !row.settled,
    depth,
    // Legacy roster rows hold 0 when the host gave no start time.
    startedAt: row.firstObservedAt > 0 ? row.firstObservedAt : undefined,
    settledAt: rosterSettledAt ?? row.settledAt,
    stopId: backgroundTaskRowStopId(row, context.supportsStop)
  })
  for (const owned of row.owned) {
    flattenTree(owned, depth + 1, context, out)
  }
}

function treeRunning(row: AgentChildRowModel): boolean {
  return !row.settled || row.owned.some(treeRunning)
}

function treeIds(row: AgentChildRowModel, seen: Set<string>): void {
  seen.add(row.id)
  if (row.providerId) {
    seen.add(row.providerId)
    seen.add(subagentRosterId(row.providerId))
  }
  for (const owned of row.owned) {
    treeIds(owned, seen)
  }
}

function latestSettledAt(row: AgentChildRowModel): number {
  return Math.max(row.settledAt ?? 0, ...row.owned.map(latestSettledAt))
}

/** A tree stays in Active while any node in it runs, so a finished owner keeps its running children in view.
 *  `finished` holds trees that have left the host's running list (see foldSubagentHistory). */
export function buildSubagentPanelModel(
  trees: readonly AgentChildRowModel[],
  roster: StructuredAgentSubagentRoster | undefined,
  supportsStop: boolean,
  finished: readonly AgentChildRowModel[] = [],
  /** The latest /clear's sequence; the roster keeps naming agents spawned before it. */
  clearFloor = 0
): SubagentPanelModel {
  const context: FlattenContext = { supportsStop, roster }
  const active: SubagentPanelRow[] = []
  const doneTrees: AgentChildRowModel[] = []
  const seen = new Set<string>()
  for (const tree of trees) {
    treeIds(tree, seen)
    if (treeRunning(tree)) {
      flattenTree(tree, 0, context, active)
    } else {
      doneTrees.push(tree)
    }
  }
  for (const tree of finished) {
    // A resumed agent runs under a new row id but the same provider id.
    if (!seen.has(tree.id) && !(tree.providerId && seen.has(subagentRosterId(tree.providerId)))) {
      treeIds(tree, seen)
      doneTrees.push(tree)
    }
  }
  const done: SubagentPanelRow[] = []
  for (const tree of [...doneTrees].sort((a, b) => latestSettledAt(b) - latestSettledAt(a))) {
    flattenTree(tree, 0, context, done)
  }
  // The roster remembers agents the live trees have dropped; it names no owner, so they stay top-level.
  const rosterRows: SubagentPanelRow[] = []
  for (const [agentId, { entry, rosterPosition }] of roster ?? []) {
    if (seen.has(agentId) || rosterPosition.sequence < clearFloor) {
      continue
    }
    rosterRows.push({
      key: `roster:${agentId}`,
      agentId,
      name: entry.label || entry.agentType || '',
      kind: 'agent',
      state: SUBAGENT_DOT_STATE[entry.state],
      running: entry.state === 'working',
      depth: 0,
      startedAt: entry.startedAt,
      settledAt: entry.settledAt,
      stopId: null
    })
  }
  active.push(...rosterRows.filter((row) => row.running))
  done.push(
    ...rosterRows
      .filter((row) => !row.running)
      .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0))
  )
  return { active, done }
}

/** Whole seconds as `12s`, `3m 05s`, `1h 02m`. */
export function formatSubagentElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`
  }
  return `${seconds}s`
}
