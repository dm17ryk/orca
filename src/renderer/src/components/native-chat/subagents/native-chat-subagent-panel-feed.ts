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
  backgroundTasks: StructuredSessionBackgroundTasksView
  stop: StructuredSessionTaskStop
}

// One conversation can show in several views; each publishes, and the latest one still mounted wins.
const feedsByPane = new Map<string, NativeChatSubagentPanelFeed[]>()
const historyByPane = new Map<string, SubagentHistory>()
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

/** Folds the chat's running work into its finished history, which outlives the chat's views. */
export function noteNativeChatSubagentWork(
  paneKey: string,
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
  const held = historyByPane.get(paneKey) ?? NO_SUBAGENT_HISTORY
  const next = foldSubagentHistory(held, live, now)
  if (next.finished !== held.finished) {
    historyByPane.set(paneKey, next)
    notify()
  } else if (next !== held) {
    // The new live trees are the baseline for the next fold; nothing a reader shows changed.
    historyByPane.set(paneKey, next)
  }
}

export function useNativeChatSubagentHistory(paneKey: string | null): SubagentHistory {
  const read = useCallback(
    () => (paneKey ? historyByPane.get(paneKey) : undefined) ?? NO_SUBAGENT_HISTORY,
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
