// Hosts publish running child work only; the Subagents panel remembers what finished, for this app session.

import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import { subagentRosterId } from './native-chat-subagents-panel-model'

/** The last running trees a chat published, and the trees that have since left them. */
export type SubagentHistory = {
  live: readonly AgentChildRowModel[]
  finished: readonly AgentChildRowModel[]
}

export const NO_SUBAGENT_HISTORY: SubagentHistory = { live: [], finished: [] }

/** Far above one chat's finished work; the oldest go first past it. */
const MAX_FINISHED_TREES = 100

type IndexedNode = { row: AgentChildRowModel; parentId: string | null }

/** A tree as it was last seen, ended now. A node that left while running ended in a way the host never said. */
function settledTree(row: AgentChildRowModel, finishedAt: number): AgentChildRowModel {
  return {
    ...row,
    displayState: row.settled ? row.displayState : 'idle',
    settled: true,
    canStop: false,
    settledAt: row.settledAt ?? finishedAt,
    owned: row.owned.map((owned) => settledTree(owned, finishedAt))
  }
}

/**
 * One key for a node however the host spelled it: a resumed agent runs under a new row id but the same provider id,
 * and a legacy `codex-agent:` id matches the bare one.
 */
function nodeKey(row: AgentChildRowModel): string {
  return subagentRosterId(row.providerId || row.id)
}

/** A finished tree without the nodes that run again; their live rows show them. A resumed node's finished work
 *  stays, moved up to the node's owner, since the resumed row starts without it. */
function withoutLive(
  row: AgentChildRowModel,
  liveIds: ReadonlyMap<string, unknown>
): AgentChildRowModel {
  const owned = row.owned.flatMap((child) =>
    liveIds.has(nodeKey(child)) ? withoutLive(child, liveIds).owned : [withoutLive(child, liveIds)]
  )
  return owned.length === row.owned.length && owned.every((child, i) => child === row.owned[i])
    ? row
    : { ...row, owned }
}

function indexTrees(trees: readonly AgentChildRowModel[]): Map<string, IndexedNode> {
  const out = new Map<string, IndexedNode>()
  const visit = (row: AgentChildRowModel, parentId: string | null): void => {
    out.set(nodeKey(row), { row, parentId })
    for (const owned of row.owned) {
      visit(owned, nodeKey(row))
    }
  }
  for (const tree of trees) {
    visit(tree, null)
  }
  return out
}

/** Work that left the running trees joins the finished ones, newest first; work that runs again leaves them. */
export function foldSubagentHistory(
  history: SubagentHistory,
  live: readonly AgentChildRowModel[],
  now: number
): SubagentHistory {
  if (history.live === live) {
    return history
  }
  const liveIds = indexTrees(live)
  const ended: AgentChildRowModel[] = []
  for (const [id, { row, parentId }] of indexTrees(history.live)) {
    // A node whose owner left too rides in its owner's tree.
    if (!liveIds.has(id) && (parentId === null || liveIds.has(parentId))) {
      ended.push(withoutLive(settledTree(row, now), liveIds))
    }
  }
  const endedIds = new Set(ended.map(nodeKey))
  // A root that runs again leaves its finished work behind as roots of their own; its live row starts without it.
  const kept = history.finished.flatMap((tree) => {
    if (endedIds.has(nodeKey(tree))) {
      return []
    }
    return liveIds.has(nodeKey(tree))
      ? withoutLive(tree, liveIds).owned.filter((owned) => !endedIds.has(nodeKey(owned)))
      : [withoutLive(tree, liveIds)]
  })
  const finished =
    ended.length === 0 &&
    kept.length === history.finished.length &&
    kept.every((tree, i) => tree === history.finished[i])
      ? history.finished
      : [...ended, ...kept].slice(0, MAX_FINISHED_TREES)
  return { live, finished }
}
