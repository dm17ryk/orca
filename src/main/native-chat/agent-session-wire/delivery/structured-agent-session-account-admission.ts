// One host-owned account admission decision for fresh sends before delivery and admission notice.
import { orchestrationMailNotice } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission as Sub
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import type {
  StructuredAgentSessionHostDeps as Deps,
  StructuredAgentSessionHostSession as Session,
  StructuredAgentSessionProviderChild as Child
} from '../host/structured-agent-session-host-types'
import { structuredAgentSessionChildHasOpenWork } from '../termination/structured-agent-session-idle-sweep'
import { owesWakeUp } from '../recovery/structured-agent-session-outgrown-child'
import type { retainedStructuredAgentSessionWork } from './structured-agent-session-outgrown-retirement'
import {
  createAccountMoveWaitRegistry,
  createChildAccountChecker,
  holdAccountMoveSubmission,
  noop
} from './structured-agent-session-account-wakes'
type Admission = ReturnType<typeof createStructuredAgentSessionAccountAdmission>
const admissions = new WeakMap<ReadonlyMap<string, Session>, Admission>()
const drainWakes = new WeakMap<ReadonlyMap<string, Session>, (id: string) => void>()
export const accountAdmissionFor = (s: ReadonlyMap<string, Session>) => admissions.get(s)
export const registerAccountMoveDrainWake = (
  s: ReadonlyMap<string, Session>,
  fn: (id: string) => void
) => void drainWakes.set(s, fn)
const addWeak = <K extends object>(m: WeakMap<K, Set<string>>, k: K, v: string) =>
  m.set(k, (m.get(k) ?? new Set<string>()).add(v))
export function createStructuredAgentSessionAccountAdmission(input: {
  deps: Deps
  sessions: ReadonlyMap<string, Session>
  retainedWork: (
    sid: string,
    contId?: string
  ) => ReturnType<typeof retainedStructuredAgentSessionWork>
  readStopping: (sessionId: string) => Promise<boolean>
  stopOutgrownAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
  wakeQueuedDrain: (sessionId: string) => void
  wakeDelivery: (sessionId: string) => void
}) {
  const { deps, sessions } = input
  const continuations = new WeakMap<Session, Set<string>>()
  const announced = new WeakMap<Session, Set<string>>()
  const waitingOnStarting = new Set<string>()
  const wakeDrain = (id: string) => (drainWakes.get(sessions) ?? input.wakeQueuedDrain)(id)
  const waits = createAccountMoveWaitRegistry({
    wakes: () => deps.accountMoveWakes,
    onWake: (id) => (wakeDrain(id), input.wakeDelivery(id))
  })
  const checkChildAccount = createChildAccountChecker(deps, sessions, waits)
  const warn = (msg: string, sessionId: string, error: unknown) =>
    deps.logger.warn(msg, { scope: 'account-admission', sessionId, error })
  const clearWait = (id: string) => (waitingOnStarting.delete(id), waits.remove(id))
  const markWait = (id: string) => waits.mark(id, deps.store.getRecord(id)?.provider)
  const isCont = (s: Session, id: string) => continuations.get(s)?.has(id) === true
  const clearContinuation = (id: string, msgId: string) =>
    sessions.get(id) &&
    (continuations.get(sessions.get(id)!)?.delete(msgId),
    announced.get(sessions.get(id)!)?.delete(msgId))
  const decide = async (
    sid: string,
    retireIfIdle: boolean,
    expected?: Child,
    contId?: string,
    keepWatch = false,
    attempt = 0
  ) => {
    const s = sessions.get(sid)
    const child = expected ?? s?.child
    if (!s || !child || s.child !== child || Boolean(child.close)) {
      return (clearWait(sid), { kind: 'ready' as const, stillCurrent: () => true, release: noop })
    }
    const checked = await checkChildAccount(sid, child, keepWatch)
    if (s.child !== child || child.close || !checked.differs) {
      clearWait(sid)
      return s.child === child && !child.close
        ? { kind: 'ready' as const, stillCurrent: checked.stillCurrent, release: checked.release }
        : (checked.release(), { kind: 'ready' as const, stillCurrent: () => false, release: noop })
    }
    if (child.phase === 'starting' || (await input.readStopping(sid))) {
      return (
        child.phase === 'starting' && waitingOnStarting.add(sid),
        markWait(sid),
        { kind: 'wait' as const }
      )
    }
    const work = input.retainedWork(sid, contId)
    const [cursor, physical, rev, current] = [
      s.journal.cursor(),
      s.journal.physicalCursor(),
      s.operationalRevision,
      await work.currentWork()
    ]
    const open = () =>
      structuredAgentSessionChildHasOpenWork(work, current) ||
      owesWakeUp(current?.newestTurnCompletedAt, work.childWork())
    if (open() || !retireIfIdle) {
      return open()
        ? (markWait(sid), { kind: 'wait' as const })
        : { kind: 'retire-needed' as const }
    }
    if (!checked.stillCurrent() && attempt < 1) {
      return decide(sid, retireIfIdle, expected, contId, keepWatch, attempt + 1)
    }
    await input
      .stopOutgrownAgent(
        sid,
        () =>
          checked.stillCurrent() &&
          s.child === child &&
          !child.close &&
          sameJournalCursor(cursor, s.journal.cursor()) &&
          sameJournalCursor(physical, s.journal.physicalCursor()) &&
          rev === s.operationalRevision &&
          !open()
      )
      .catch((error: unknown) => warn('retiring outgoing-account agent failed', sid, error))
    if (sessions.get(sid)?.child === child && !child.close) {
      return !checked.stillCurrent() && attempt < 1
        ? decide(sid, retireIfIdle, expected, contId, keepWatch, attempt + 1)
        : (markWait(sid), { kind: 'wait' as const })
    }
    return (
      clearWait(sid),
      { kind: 'ready' as const, retired: true as const, stillCurrent: () => false, release: noop }
    )
  }
  const readFresh = async (s: Session, sub: Sub) => {
    const raw = await s.journal.reads.itemBody(agentJournalSubmissionKey(sub.clientMessageId))
    const body = raw?.kind === 'message' ? raw : null
    return {
      body,
      fresh:
        !isCont(s, sub.clientMessageId) &&
        !sub.usageLimitContinuation &&
        Boolean(body && !body.command && !orchestrationMailNotice(body.from))
    }
  }
  const admission = {
    onChildMayBeReady: (id: string) =>
      waitingOnStarting.has(id) &&
      sessions.get(id)?.child?.phase !== 'starting' &&
      (waitingOnStarting.delete(id), wakeDrain(id)),
    clearWait,
    markContinuation: (id: string, msgId: string) =>
      sessions.get(id) && addWeak(continuations, sessions.get(id)!, msgId),
    clearContinuation,
    mustWait: async (id: string, retireIfIdle = true) =>
      (await decide(id, retireIfIdle)).kind === 'wait',
    checkBeforeEnqueue: async (sid: string, child: Child, sub: Sub) => {
      const s = sessions.get(sid)
      const d = !s
        ? ({ kind: 'wait' } as const)
        : (await readFresh(s, sub)).fresh
          ? await decide(sid, false, child, sub.clientMessageId, true)
          : ({ kind: 'ready', stillCurrent: () => true, release: noop } as const)
      return d.kind === 'ready'
        ? { kind: 'ready' as const, stillCurrent: d.stillCurrent, release: d.release }
        : d.kind === 'retire-needed'
          ? ('acquire' as const)
          : ('hold' as const)
    },
    beginHandover: async (
      sid: string,
      child: Child,
      sub: Sub,
      readJoining: () => Promise<boolean>
    ) => {
      const s = sessions.get(sid)
      if (!s) {
        return null
      }
      const id = sub.clientMessageId
      const { body: fallback, fresh } = await readFresh(s, sub)
      const d = fresh ? await decide(sid, true, child, id) : { kind: 'ready' as const }
      if (d.kind !== 'ready') {
        return (await holdAccountMoveSubmission(deps, s, sid, sub), markWait(sid), null)
      }
      if (('retired' in d && d.retired) || s.child !== child) {
        return null
      }
      let joinsRunningTurn = await readJoining()
      const onAdmitted = (body?: AgentJournalMessageItem) => {
        const msg = body ?? fallback
        const active = sessions.get(sid)
        const rec = deps.store.getRecord(sid)
        const notify = deps.onMessageAdmitted
        if (
          !msg ||
          !active ||
          !rec ||
          !notify ||
          isCont(active, id) ||
          sub.usageLimitContinuation !== undefined ||
          announced.get(active)?.has(id)
        ) {
          return
        }
        addWeak(announced, active, id)
        try {
          notify({
            sessionId: sid,
            workspaceId: rec.location.workspaceId,
            clientMessageId: id,
            body: msg,
            joinsRunningTurn
          })
        } catch (error) {
          warn('announcing admitted message failed', sid, error)
        }
      }
      return {
        setJoining: (next: boolean) => (joinsRunningTurn = next),
        onAdmitted,
        continueAccountMove: async <T>(
          binding: Child,
          signal: AbortSignal | undefined,
          startChild: (id: string, startedFor: string) => Promise<T>
        ): Promise<'hold' | null | T> =>
          (await decide(sid, true, binding, id)).kind !== 'ready'
            ? 'hold'
            : sessions.get(sid)?.child === binding && !binding.close
              ? null
              : (signal?.throwIfAborted(), startChild(sid, id)),
        hooks: {
          holdForAccountMove: async (msgId: string, fence: number) => (
            await holdAccountMoveSubmission(
              deps,
              sessions.get(sid),
              sid,
              { clientMessageId: msgId, fence },
              true
            ),
            markWait(sid)
          ),
          onAdmitted,
          onHandoverFinished: () => clearContinuation(sid, id)
        }
      }
    },
    closed: clearWait,
    dispose: () => (admissions.delete(sessions), waitingOnStarting.clear(), waits.dispose())
  }
  admissions.set(sessions, admission)
  return admission
}
