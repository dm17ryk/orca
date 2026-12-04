// Event-driven wakes, cached account-diff check, and unsent-hold helper for account moves.
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { childAccountDiffers } from '../recovery/structured-agent-session-outgrown-child'
import type {
  StructuredAgentSessionHostDeps as Deps,
  StructuredAgentSessionHostSession as Session,
  StructuredAgentSessionProviderChild as Child
} from '../host/structured-agent-session-host-types'
export type StructuredAgentSessionAccountMoveWakes = {
  subscribe: (listener: (provider?: StructuredAgentId) => void) => () => void
  selectionToken?: (provider: StructuredAgentId) => string | null
}
export const noop = () => {}
let defaultWakes: StructuredAgentSessionAccountMoveWakes | null = null
export const setDefaultAccountMoveWakes = (w: StructuredAgentSessionAccountMoveWakes | null) =>
  void (defaultWakes = w)
export async function holdAccountMoveSubmission(
  deps: Pick<Deps, 'store'>,
  session: Session | undefined,
  sessionId: string,
  only: Pick<AgentJournalSubmission, 'clientMessageId' | 'fence'>,
  handedOver = false
): Promise<void> {
  if (!session) {
    throw new Error('holding a fresh send for an account switch failed: session closed')
  }
  const fence = structuredAgentSessionConversationFence(deps.store, sessionId)
  const id = only.clientMessageId
  const sub = await session.journal.reads.submission?.(id)
  const hostDirect =
    sub &&
    sub.dispatchState !== 'rejected' &&
    !sub.queuedMessageId &&
    !sub.source &&
    sub.origin === 'host'
  const body = hostDirect
    ? await session.journal.reads.itemBody(agentJournalSubmissionKey(id))
    : null
  if (sub && body?.kind === 'message' && !body.command && !orchestrationMailNotice(body.from)) {
    if (!(await session.journal.queuedMessages.get(id))) {
      await session.journal.queuedMessages.insert({
        messageId: id,
        body,
        deliveryMode: 'queue',
        unattended: true,
        ...(sub.options ? { options: sub.options } : {})
      })
    }
    const w = agentSessionFailureWords(agentSessionFailureFact('chatClosed'), {
      surface: 'rejection'
    })
    await session.journal.resolveDispatch({
      clientMessageId: id,
      state: 'rejected',
      ...w,
      ...(handedOver ? { rejection: { ...w.rejection, neverReachedAgent: true } } : {}),
      fence,
      recovered: true,
      keptAsQueuedMessageId: id
    })
    return
  }
  const commit = await session.journal.write({
    kind: 'hold-unsent',
    fence,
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
  const waiting = new Map<string, StructuredAgentId | null>()
  const watchers = new Set<(p?: StructuredAgentId) => void>()
  const seqs = new Map<string, number>()
  let unsub: (() => void) | null = null
  let disposed = false
  const hit = (p?: StructuredAgentId, t?: StructuredAgentId | null) =>
    p === undefined || t == null || t === p
  const sync = () => {
    if (!waiting.size && !watchers.size) {
      return (unsub?.(), void (unsub = null))
    }
    if (!disposed && !unsub) {
      unsub =
        resolveWakes()?.subscribe((p) => {
          if (!disposed) {
            seqs.set(p ?? '*', (seqs.get(p ?? '*') ?? 0) + 1)
            watchers.forEach((fn) => fn(p))
            waiting.forEach((wp, id) => hit(p, wp) && input.onWake(id))
          }
        }) ?? null
    }
  }
  return {
    mark: (id: string, p?: StructuredAgentId) =>
      void (!disposed && (waiting.set(id, p ?? null), sync())),
    remove: (id: string) => void (waiting.delete(id) && sync()),
    token: (p?: StructuredAgentId) => (p ? (resolveWakes()?.selectionToken?.(p) ?? null) : null),
    seq: (p?: StructuredAgentId) => (seqs.get('*') ?? 0) + (p ? (seqs.get(p) ?? 0) : 0),
    watchOnce: (p: StructuredAgentId | undefined, onChange: () => void) => {
      const fn = (c?: StructuredAgentId) => hit(c, p) && onChange()
      return disposed ? noop : (watchers.add(fn), sync(), () => (watchers.delete(fn), sync()))
    },
    dispose: () => ((disposed = true), waiting.clear(), watchers.clear(), sync())
  }
}
export function createChildAccountChecker(
  deps: Pick<Deps, 'store' | 'adapter' | 'launchAccountHome'>,
  sessions: ReadonlyMap<string, Session>,
  waits: ReturnType<typeof createAccountMoveWaitRegistry>
) {
  const resolved = new WeakMap<Child, { key: string; seq: number; differs: boolean }>()
  return async (sid: string, child: Child, keepWatch = false) => {
    if (!child.accountHome && child.accountKey === undefined) {
      return { differs: false, stillCurrent: () => true, release: noop }
    }
    const p = deps.store.getRecord(sid)?.provider
    const keyOf = () => deps.adapter.launchAccountKey?.(sid) ?? null
    const readHome = async () => {
      const r = deps.store.getRecord(sid)
      return r ? ((await deps.launchAccountHome?.(r, 'identity')) ?? null) : null
    }
    for (let i = 0; i < 3; i += 1) {
      const [tok, key, seq] = [waits.token(p), keyOf(), waits.seq(p)]
      const cKey = tok !== null ? `${tok}\0${key ?? ''}` : null
      const same = () =>
        (tok === null || waits.token(p) === tok) && keyOf() === key && waits.seq(p) === seq
      const live = () => sessions.get(sid)?.child === child && !child.close && same()
      const cached = cKey !== null ? resolved.get(child) : undefined
      if (cached && cached.key === cKey && cached.seq === seq) {
        return { differs: cached.differs, stillCurrent: live, release: noop }
      }
      let [moved, retained] = [false, false]
      const stop = tok === null ? waits.watchOnce(p, () => (moved = true)) : undefined
      try {
        const differs = await childAccountDiffers(child, readHome, keyOf, true)
        if (!moved && same()) {
          void (cKey !== null && resolved.set(child, { key: cKey, seq, differs }))
          retained = keepWatch && !differs && stop !== undefined
          return { differs, stillCurrent: () => !moved && live(), release: retained ? stop! : noop }
        }
        resolved.delete(child)
      } finally {
        void (retained || stop?.())
      }
    }
    return (resolved.delete(child), { differs: true, stillCurrent: () => false, release: noop })
  }
}
