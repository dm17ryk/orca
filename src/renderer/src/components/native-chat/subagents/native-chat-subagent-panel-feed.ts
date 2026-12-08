// What each mounted structured chat offers the right sidebar's Subagents panel; session-only.

import { useCallback, useSyncExternalStore } from 'react'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { StructuredSessionBackgroundTasksView } from '../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'

/** The chat's own reads and its one Stop, so the panel and the agents strip never disagree. */
export type NativeChatSubagentPanelFeed = {
  roster: StructuredAgentSubagentRoster | undefined
  backgroundTasks: StructuredSessionBackgroundTasksView
  stop: StructuredSessionTaskStop
}

const feedByPane = new Map<string, NativeChatSubagentPanelFeed>()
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
  if (feedByPane.get(paneKey) !== feed) {
    feedByPane.set(paneKey, feed)
    notify()
  }
}

/** Only the feed a view published leaves with it: a second view of the chat may have replaced it. */
export function retractNativeChatSubagentPanelFeed(
  paneKey: string,
  feed: NativeChatSubagentPanelFeed
): void {
  if (feedByPane.get(paneKey) === feed) {
    feedByPane.delete(paneKey)
    notify()
  }
}

export function useNativeChatSubagentPanelFeed(
  paneKey: string | null
): NativeChatSubagentPanelFeed | null {
  const read = useCallback(() => (paneKey ? (feedByPane.get(paneKey) ?? null) : null), [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}
