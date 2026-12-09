import { useMemo } from 'react'
import { Square } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { useNow } from '@/lib/window-activity/use-now'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { ActivitySection } from '../../bots/ActivitySection'
import {
  useNativeChatSubagentClearFloor,
  useNativeChatSubagentHistory,
  useNativeChatSubagentPanelFeed
} from '../../native-chat/subagents/native-chat-subagent-panel-feed'
import { openNativeChatSubagent } from '../../native-chat/subagents/native-chat-open-subagent'
import {
  buildSubagentPanelModel,
  formatSubagentElapsed,
  type SubagentPanelModel,
  type SubagentPanelRow
} from '../../native-chat/subagents/native-chat-subagents-panel-model'
import { structuredSessionBackgroundTaskGroups } from '../../native-chat/tools/tasks/background-task-roster'
import { useStructuredSessionChildRowContext } from '../../native-chat/tools/tasks/use-structured-session-child-row-context'
import type { StructuredSessionTaskStop } from '../../native-chat/tools/tasks/use-structured-session-task-stop'

const DEPTH_INDENT_PX = 14

/** The focused chat's subagents and background work, running and finished, as one nested list. */
export default function SubagentsPanel(): React.JSX.Element {
  const t = useTranslate()
  const sessionId = useAppStore(
    (state) => selectFocusedChatTab(state, state.activeWorktreeId)?.entityId ?? null
  )
  const paneKey = sessionId ? chatPaneKey(sessionId) : null
  const feed = useNativeChatSubagentPanelFeed(paneKey)
  const history = useNativeChatSubagentHistory(paneKey)
  // A remounted chat may not have paged back to its latest /clear; the panel remembers the floor it saw.
  const clearFloor = Math.max(feed?.clearFloor ?? 0, useNativeChatSubagentClearFloor(paneKey))
  const context = useStructuredSessionChildRowContext(paneKey ?? '', paneKey !== null)
  const background = feed?.backgroundTasks
  const roster = feed?.roster
  const model = useMemo(() => {
    const trees = background
      ? structuredSessionBackgroundTaskGroups(
          background.tasks,
          background.settledTasks,
          background.children,
          context
        ).flatMap((group) => group.tasks.map((task) => task.row))
      : []
    return buildSubagentPanelModel(
      trees,
      roster,
      background?.supportsStop ?? false,
      history.finished,
      clearFloor
    )
  }, [background, context, roster, history.finished, clearFloor])
  const now = useNow(1000, model.active.length > 0)

  if (paneKey === null || feed === null) {
    return (
      <PanelMessage>
        {t('rightSidebar.subagents.noChat', 'Focus a chat to see its subagents.')}
      </PanelMessage>
    )
  }
  return (
    <SubagentsPanelList
      model={model}
      now={now}
      stop={feed.stop}
      onOpen={(agentId) => openNativeChatSubagent(paneKey, agentId)}
    />
  )
}

/** The panel's list alone, so a fixture can draw it without a mounted chat. */
export function SubagentsPanelList({
  model,
  now,
  stop,
  onOpen
}: {
  model: SubagentPanelModel
  now: number
  stop: StructuredSessionTaskStop
  onOpen: (agentId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (model.active.length === 0 && model.done.length === 0) {
    return (
      <PanelMessage>
        {t('rightSidebar.subagents.empty', 'This chat has not started any subagents.')}
      </PanelMessage>
    )
  }
  const renderRow = (row: SubagentPanelRow): React.JSX.Element => {
    const agentId = row.agentId
    return (
      <SubagentRow
        key={row.key}
        row={row}
        now={now}
        stop={stop}
        unnamed={t('rightSidebar.subagents.unnamed', 'Subagent')}
        stopLabel={t('rightSidebar.subagents.stop', 'Stop')}
        onOpen={agentId ? () => onOpen(agentId) : undefined}
      />
    )
  }
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-3">
      {model.active.length > 0 ? (
        <ActivitySection
          title={t('rightSidebar.subagents.active', 'Active')}
          count={model.active.length}
        >
          {model.active.map(renderRow)}
        </ActivitySection>
      ) : null}
      {model.done.length > 0 ? (
        <ActivitySection
          title={t('rightSidebar.subagents.done', 'Done')}
          count={model.done.length}
        >
          {model.done.map(renderRow)}
        </ActivitySection>
      ) : null}
    </div>
  )
}

function PanelMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="px-4 py-6 text-center text-xs text-muted-foreground">{children}</div>
}

function rowElapsed(row: SubagentPanelRow, now: number): string | null {
  if (row.startedAt === undefined) {
    return null
  }
  // A finished row with no end time has no honest duration; never let it count up.
  const end = row.running ? now : row.settledAt
  return end === undefined ? null : formatSubagentElapsed(end - row.startedAt)
}

function SubagentRow({
  row,
  now,
  stop,
  unnamed,
  stopLabel,
  onOpen
}: {
  row: SubagentPanelRow
  now: number
  stop: StructuredSessionTaskStop
  unnamed: string
  stopLabel: string
  onOpen?: () => void
}): React.JSX.Element {
  const elapsed = rowElapsed(row, now)
  const stopId = row.stopId
  const stopping = stopId !== null && (stop.stoppingAll || stop.stoppingTaskIds.has(stopId))
  return (
    <div
      className="group flex min-w-0 items-center gap-1 rounded-sm pr-1 hover:bg-accent"
      style={{ paddingLeft: row.depth * DEPTH_INDENT_PX }}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1 text-left enabled:cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        disabled={!onOpen}
        onClick={onOpen}
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          <AgentStateDot state={row.state} size="sm" />
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
          {row.name || unnamed}
        </span>
        {elapsed ? (
          <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">{elapsed}</span>
        ) : null}
      </button>
      {stopId !== null ? (
        <button
          type="button"
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          aria-label={`${stopLabel} ${row.name || unnamed}`}
          title={stopLabel}
          disabled={stopping}
          onClick={() => stop.onStop(stopId)}
        >
          <Square className="size-3" fill="currentColor" />
        </button>
      ) : null}
    </div>
  )
}
