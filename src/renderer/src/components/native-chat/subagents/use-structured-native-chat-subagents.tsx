import { useEffect, useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentSessionCancelResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { StructuredSessionBackgroundTasksView } from '../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentSessionContextFloorSequence } from '../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { NativeChatStructuredSessionStatus } from '../tools/tasks/NativeChatStructuredSessionStatus'
import { useStructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'
import { useWorkerDockColdSeed } from '@/runtime/native-chat/orchestration/worker-dock-feed'
import { NativeChatStructuredDock } from './NativeChatStructuredDock'
import { useNativeChatOpenSubagent } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import {
  noteNativeChatSubagentWork,
  publishNativeChatSubagentPanelFeed,
  retractNativeChatSubagentPanelFeed
} from './native-chat-subagent-panel-feed'
import { NativeChatStructuredSubagentStop } from './NativeChatStructuredSubagentStop'
import { NativeChatSubagentSheetPromptSlot } from './NativeChatSubagentSheetLayer'
import { nativeChatWorkerApprovalParty } from '../worker-approvals/NativeChatWorkerApprovals'

/** A structured chat's agents strip and its subagent sheet, which share the strip's one Stop. */
export function useStructuredNativeChatSubagents({
  sessionId,
  target,
  paneKey,
  isVisible,
  controller
}: {
  sessionId: string
  target: RuntimeClientTarget
  paneKey: string
  isVisible: boolean
  controller: {
    subagentRoster?: StructuredAgentSubagentRoster
    backgroundTasks: StructuredSessionBackgroundTasksView
    stopBackgroundTask: (taskId?: string) => Promise<AgentSessionCancelResult | null>
    prompts: readonly StructuredPromptItem[]
    epoch: string | null
    contextClear: { clears: number; floor?: number }
    /** The host's own /clear floor, which holds even when the loaded page lacks the divider. */
    contextFloor?: AgentJournalCursor
  }
}) {
  const openId = useNativeChatOpenSubagent(paneKey)?.agentId ?? null
  const stop = useStructuredSessionTaskStop(sessionId, controller)
  const prompt = controller.prompts[0]
  const background = controller.backgroundTasks
  const roster = controller.subagentRoster
  // The latest /clear's sequence: the roster still names agents from before it, which the panel leaves out.
  const clearFloor = Math.max(
    controller.contextClear.floor ?? 0,
    agentSessionContextFloorSequence(controller.contextFloor, controller.epoch)
  )
  useEffect(() => {
    const feed = { roster, clearFloor, backgroundTasks: background, stop }
    publishNativeChatSubagentPanelFeed(paneKey, feed)
    return () => retractNativeChatSubagentPanelFeed(paneKey, feed)
  }, [paneKey, roster, clearFloor, background, stop])
  // The listed work, not the view object, which a transcript row alone rebuilds.
  const { tasks, settledTasks, children, finishedRuns } = background
  // A rewind or a /clear replaces the conversation; the panel forgets the old one's finished work. The floor, unlike
  // the live clear count, names the same conversation after a remount.
  const epoch = controller.epoch
  useEffect(() => {
    const conversation = epoch === null ? null : { epoch, floor: clearFloor }
    noteNativeChatSubagentWork(paneKey, conversation, { tasks, settledTasks, children }, Date.now())
  }, [paneKey, epoch, clearFloor, tasks, settledTasks, children])
  useWorkerDockColdSeed(target, sessionId, isVisible, background.workerDock)
  const hasWork = Boolean(
    background.workerDock?.open ||
    background.tasks.length ||
    background.children?.length ||
    background.finishedRuns?.length ||
    background.incomplete
  )
  const strip = (
    <NativeChatStructuredSessionStatus
      sessionId={sessionId}
      target={target}
      paneKey={paneKey}
      isVisible={isVisible}
      backgroundTasks={controller.backgroundTasks}
      stop={stop}
      currentAgentId={openId}
    />
  )
  const views = useMemo(
    () => [...(children ?? []), ...(finishedRuns ?? [])],
    [children, finishedRuns]
  )
  const party = nativeChatWorkerApprovalParty({ sessionId })
  const chip = isVisible ? (
    <NativeChatStructuredDock
      part="chip"
      hasWork={hasWork}
      strip={strip}
      target={target}
      party={party}
      isVisible={isVisible}
    />
  ) : null
  const approvals = isVisible ? (
    <NativeChatStructuredDock
      part="approvals"
      hasWork={hasWork}
      strip={strip}
      target={target}
      party={party}
      isVisible={isVisible}
    />
  ) : null
  return {
    layer: {
      paneKey,
      // A rewind or a /clear replaces the conversation, which closes the sheet like a new session. Unknown while a
      // remounted chat reads its epoch again, which is no replacement.
      sessionKey:
        controller.epoch === null
          ? null
          : `${sessionId}:${controller.epoch}:${controller.contextClear.clears}`,
      stop:
        openId === null ? undefined : (
          <NativeChatStructuredSubagentStop
            agentId={openId}
            paneKey={paneKey}
            backgroundTasks={controller.backgroundTasks}
            stop={stop}
          />
        ),
      waiting: prompt === undefined ? undefined : (prompt.agentId ?? null)
    },
    /** Where an opened workflow agent is read from. */
    workflowAgents: { sessionId, target, views },
    /** Draws the chat's prompt card in the open subagent's sheet when that subagent is the one waiting. */
    promptSlot: (card: React.ReactNode) => (
      <NativeChatSubagentSheetPromptSlot agentId={prompt?.agentId}>
        {card}
      </NativeChatSubagentSheetPromptSlot>
    ),
    /** The worker chip, for the transcript's end. */
    chip,
    /** Workers' open prompts, for the dock above the composer. */
    dock: approvals
  }
}
