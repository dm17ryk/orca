// Event-driven wake registry and unsent-hold helper for fresh sends waiting on an account move.

import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'

export type StructuredAgentSessionAccountMoveWakes = {
  subscribe: (listener: () => void) => () => void
}

let defaultWakes: StructuredAgentSessionAccountMoveWakes | null = null
export function setDefaultAccountMoveWakes(wakes: StructuredAgentSessionAccountMoveWakes | null) {
  defaultWakes = wakes
}

export async function holdAccountMoveSubmission(
  deps: Pick<StructuredAgentSessionHostDeps, 'store'>,
  session: StructuredAgentSessionHostSession | undefined,
  sessionId: string,
  only: Pick<AgentJournalSubmission, 'clientMessageId' | 'fence'>,
  handedOver = false
): Promise<void> {
  if (!session) {
    throw new Error('holding a fresh send for an account switch failed: session closed')
  }
  const commit = await session.journal.write({
    kind: 'hold-unsent',
    fence: structuredAgentSessionConversationFence(deps.store, sessionId),
    ...(handedOver ? { unrun: { only } } : {}),
    hold: { cause: 'chatClosed', select: { only } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hold-unsent returns its settled writer result.
  const result = commit.value as JournalWriterSettled<number | null>
  if ('failure' in result) {
    throw restoreJournalSqlFailure(result.failure)
  }
}

export function createAccountMoveWaitRegistry(input: {
  wakes: () => StructuredAgentSessionAccountMoveWakes | undefined
  onWake: (sessionId: string) => void
}) {
  const resolveWakes = () => input.wakes() ?? defaultWakes ?? undefined
  const waiting = new Set<string>()
  let unsubscribe: (() => void) | null = null
  let disposed = false

  const remove = (sessionId: string): void => {
    if (!waiting.delete(sessionId)) {
      return
    }
    if (waiting.size === 0 && unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
  }

  const mark = (sessionId: string): void => {
    if (disposed || waiting.has(sessionId)) {
      return
    }
    waiting.add(sessionId)
    const active = resolveWakes()
    if (!unsubscribe && active) {
      unsubscribe = active.subscribe(() => {
        if (!disposed) {
          waiting.forEach((id) => input.onWake(id))
        }
      })
    }
  }

  return {
    mark,
    remove,
    dispose: (): void => {
      disposed = true
      waiting.clear()
      unsubscribe?.()
      unsubscribe = null
    }
  }
}
