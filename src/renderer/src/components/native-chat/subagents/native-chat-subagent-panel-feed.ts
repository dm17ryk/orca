// What each mounted structured chat offers the right sidebar's Subagents panel; session-only.

import { useCallback, useSyncExternalStore } from 'react'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { StructuredSessionBackgroundTasksView } from '../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'
import { structuredSessionBackgroundTaskGroups } from '../tools/tasks/background-task-roster'
import {
  foldSubagentHistory,
  NO_SUBAGENT_HISTORY,
  type SubagentHistory
} from './native-chat-subagent-panel-history'

/** The chat's own reads and its one Stop, so the panel and the agents strip never disagree. */
export type NativeChatSubagentPanelFeed = {
  roster: StructuredAgentSubagentRoster | undefined
  /** The sequence of the chat's latest /clear, 0 for none; roster agents spawned before it are not this conversation's. */
  clearFloor: number
  backgroundTasks: StructuredSessionBackgroundTasksView
  stop: StructuredSessionTaskStop
}

// One conversation can show in several views; each publishes, and the latest one still mounted wins.
const feedsByPane = new Map<string, NativeChatSubagentPanelFeed[]>()
// Insertion order is recency: a pane's history moves to the end on every fold, and the oldest go first past the cap.
const historyByPane = new Map<string, { conversation: string | null; history: SubagentHistory }>()
const MAX_PANES_WITH_HISTORY = 50
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function publishNativeChatSubagentPanelFeed(
  paneKey: string,
  feed: NativeChatSubagentPanelFeed
): void {
  const feeds = feedsByPane.get(paneKey) ?? []
  if (feeds.at(-1) !== feed) {
    feedsByPane.set(paneKey, [...feeds.filter((held) => held !== feed), feed])
    notify()
  }
}

/** Only the feed a view published leaves with it; another view of the chat keeps its own. */
export function retractNativeChatSubagentPanelFeed(
  paneKey: string,
  feed: NativeChatSubagentPanelFeed
): void {
  const feeds = feedsByPane.get(paneKey)
  if (!feeds?.includes(feed)) {
    return
  }
  const rest = feeds.filter((held) => held !== feed)
  if (rest.length === 0) {
    feedsByPane.delete(paneKey)
  } else {
    feedsByPane.set(paneKey, rest)
  }
  notify()
}

function currentFeed(paneKey: string | null): NativeChatSubagentPanelFeed | null {
  return (paneKey ? feedsByPane.get(paneKey)?.at(-1) : undefined) ?? null
}

function storeHistory(paneKey: string, conversation: string | null, history: SubagentHistory): void {
  historyByPane.delete(paneKey)
  historyByPane.set(paneKey, { conversation, history })
  for (const oldest of historyByPane.keys()) {
    if (historyByPane.size <= MAX_PANES_WITH_HISTORY) {
      break
    }
    historyByPane.delete(oldest)
  }
}

/**
 * Folds the chat's running work into its finished history, which outlives the chat's views. `conversation` names
 * the conversation the work belongs to (null while unknown); a rewind or /clear starts a new one, which forgets
 * the old one's history.
 */
export function noteNativeChatSubagentWork(
  paneKey: string,
  conversation: string | null,
  background: Pick<StructuredSessionBackgroundTasksView, 'tasks' | 'settledTasks' | 'children'>,
  now: number
): void {
  // Freshness only colours a live row's dot; history keeps the shape, so no status context is needed here.
  const live = structuredSessionBackgroundTaskGroups(
    background.tasks,
    background.settledTasks,
    background.children,
    undefined
  ).flatMap((group) => group.tasks.map((task) => task.row))
  const entry = historyByPane.get(paneKey)
  const replaced =
    entry !== undefined &&
    conversation !== null &&
    entry.conversation !== null &&
    entry.conversation !== conversation
  const held = entry === undefined || replaced ? NO_SUBAGENT_HISTORY : entry.history
  const kept = conversation ?? entry?.conversation ?? null
  const next = foldSubagentHistory(held, live, now)
  // The new live trees are the baseline for the next fold even when nothing a reader shows changed.
  storeHistory(paneKey, kept, next)
  if (next.finished !== (entry?.history ?? NO_SUBAGENT_HISTORY).finished) {
    notify()
  }
}

export function useNativeChatSubagentHistory(paneKey: string | null): SubagentHistory {
  const read = useCallback(
    () => (paneKey ? historyByPane.get(paneKey)?.history : undefined) ?? NO_SUBAGENT_HISTORY,
    [paneKey]
  )
  return useSyncExternalStore(subscribe, read, read)
}

export function useNativeChatSubagentPanelFeed(
  paneKey: string | null
): NativeChatSubagentPanelFeed | null {
  const read = useCallback(() => currentFeed(paneKey), [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}
