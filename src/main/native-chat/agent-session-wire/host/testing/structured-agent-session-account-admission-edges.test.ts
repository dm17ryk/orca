import Database from '../../../../sqlite/sync-database'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../../../agent-session-journal/journal-domain-schema'
import { insertJournalDomainQueueRow } from '../../../agent-session-journal/journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from '../../../agent-session-journal/journal-domain-submission-consume'
import { journalMailSenderKey } from '../../../agent-session-journal/journal-writer-host-facts'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { accountAdmissionFor } from '../../delivery/structured-agent-session-account-admission'
import { structuredAgentSessionCompactBody } from '../../operations/structured-agent-session-command-turn'
import type { AdmittedMessage } from '../structured-agent-session-host-types'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

async function idleClaudeChat() {
  await rig?.dispose()
  let selected = '/homes/a'
  let dispatchHeld = false
  const listeners = new Set<(provider?: StructuredAgentId) => void>()
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    acquiredAccountHome: () => home(selected),
    hostDeps: {
      accountMoveWakes: {
        subscribe: (listener) => {
          listeners.add(listener)
          return () => void listeners.delete(listener)
        },
        selectionToken: (provider) => (provider === 'claude' ? selected : null)
      }
    }
  })
  rig = current
  current.host.deps.launchAccountHome = async () => home(selected)
  current.host.deps.adapter.holdsDispatch = () => dispatchHeld
  await current.settleAccepted(await current.workingSend(), 'initial')
  await eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  const notify = (provider?: StructuredAgentId) => {
    Array.from(listeners).forEach((listener) => listener(provider))
  }
  return {
    rig: current,
    journal: () => current.host.collaboratorsForTests().sessions.get(SESSION)!.journal,
    child: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child,
    select: (path: string) => {
      selected = path
      notify('claude')
    },
    setDispatchHeld: (next: boolean) => {
      dispatchHeld = next
      if (!next) {
        current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
      }
    },
    accountMoveListenerCount: () => listeners.size
  }
}

it('does not announce onMessageAdmitted when a queued /compact command ends unknown', async () => {
  const chat = await idleClaudeChat()
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const compact = vi.fn(async () => {
    throw new Error('compact transport lost')
  })
  chat.rig.host.deps.adapter.compact = compact
  const capabilities = chat.rig.host.deps.agents.capabilities.bind(chat.rig.host.deps.agents)
  vi.spyOn(chat.rig.host.deps.agents, 'capabilities').mockImplementation((agent) => {
    const base = capabilities(agent)
    return base ? { ...base, compact: true } : base
  })

  const id = hostTestOperationId()
  await chat.journal().queuedMessages.insert({
    messageId: id,
    body: structuredAgentSessionCompactBody(),
    deliveryMode: 'queue',
    unattended: false
  })
  await eventually(() => expect(compact).toHaveBeenCalledTimes(1))
  await eventually(async () => {
    const row = await chat.journal().queuedMessages.get(id)
    const sub = row?.consumedAs ? await chat.rig.submission(row.consumedAs) : undefined
    expect(sub?.dispatchState).toBe('unknown')
  })
  expect(admitted).toEqual([])
})

it('does not retire an idle outgoing child when selection flips back before retirement commits', async () => {
  const chat = await idleClaudeChat()
  const initialChild = chat.child()!
  const journal = chat.journal()
  const readWork = journal.reads.work.bind(journal.reads)
  let flipped = false
  vi.spyOn(journal.reads, 'work').mockImplementation(async (...args) => {
    const result = await readWork(...args)
    if (!flipped) {
      flipped = true
      chat.select('/homes/a')
    }
    return result
  })
  chat.select('/homes/b')
  const admission = accountAdmissionFor(chat.rig.host.collaboratorsForTests().sessions)!
  expect(await admission.mustWait(SESSION)).toBe(false)
  expect(chat.child()).toBe(initialChild)
  expect(chat.accountMoveListenerCount()).toBe(0)
})

it('lets a continuation:true retry pass waiting fresh account-move cards on the outgoing account', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  chat.select('/homes/b')
  const fresh = chat.rig.send('Fresh waiting for B')
  expect(await fresh.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: fresh.id, state: 'waiting' } }
  })

  const retryBody = hostTestMessage('Empty-reply retry')
  const retryId = hostTestOperationId()
  const retry = await chat.rig.host.send(QUEUED_RIG_CALLER, {
    envelope: chat.rig.envelope(
      { body: agentSessionMessagePayload(retryBody) },
      'agentSession.send',
      retryId
    ),
    body: retryBody,
    continuation: true
  })
  expect(retry).toMatchObject({ ok: true, value: { clientMessageId: retryId } })
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Empty-reply retry')
      )
    ).toHaveLength(1)
  )
  const retryCall = chat.rig.dispatch.mock.calls.find(([input]) =>
    JSON.stringify(input.body.blocks).includes('Empty-reply retry')
  )
  expect(retryCall?.[0].fence).toBe(1)
  await chat.rig.settleAccepted(retryId, 'retry-done')
  expect(await chat.journal().queuedMessages.get(fresh.id)).toMatchObject({ state: 'waiting' })
})

it('releases a failed-turn pause on Send-now during an account wait so the card drains onto B', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  chat.select('/homes/b')
  const queued = chat.rig.send('Queued before failure')
  expect(await queued.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: queued.id, state: 'waiting' } }
  })
  await appendUsageLimitedTurn(chat.journal(), {
    fence: 1,
    resetsAt: NOW + 60_001,
    name: 'spent',
    at: NOW + 1
  })
  expect(await chat.journal().queuedMessages.pauses()).toMatchObject([{ reason: 'failed' }])

  expect(
    await chat.rig.host.queuedMessageSend(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(
        { messageId: queued.id },
        'agentSession.queuedMessageSend',
        hostTestOperationId()
      ),
      messageId: queued.id
    })
  ).toMatchObject({ ok: true, value: { queued: { messageId: queued.id, state: 'waiting' } } })
  expect(await chat.journal().queuedMessages.pauses()).toEqual([])

  chat.setDispatchHeld(false)
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Queued before failure')
      )
    ).toHaveLength(1)
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
})

it('preserves write refusal and clears continuation tracking when cleanup reads reject', async () => {
  const chat = await idleClaudeChat()
  const journal = chat.journal()
  const admission = accountAdmissionFor(chat.rig.host.collaboratorsForTests().sessions)!
  const clearSpy = vi.spyOn(admission, 'clearContinuation')
  vi.spyOn(journal, 'write').mockRejectedValueOnce(new Error('disk full'))
  vi.spyOn(journal.reads, 'submission').mockRejectedValueOnce(new Error('read failed'))

  const failingBody = hostTestMessage('Failing retry')
  const retryId = hostTestOperationId()
  const result = await chat.rig.host.send(QUEUED_RIG_CALLER, {
    envelope: chat.rig.envelope(
      { body: agentSessionMessagePayload(failingBody) },
      'agentSession.send',
      retryId
    ),
    body: failingBody,
    continuation: true
  })
  expect(result).toMatchObject({ ok: false })
  expect(clearSpy).toHaveBeenCalledWith(SESSION, retryId)
})

it('skips fresh cards in SQL while delivering mail behind edit-held fresh cards', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const target = { sessionId: SESSION, epoch: 'epoch-1' }
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,'ws-1',?)`
    ).run(target.sessionId, target.epoch)
    db.exec('BEGIN')
    try {
      for (let i = 0; i < 20; i += 1) {
        insertJournalDomainQueueRow(db, target, {
          messageId: `fresh-${i}`,
          body: hostTestMessage(`fresh #${i}`),
          position: i + 1,
          fingerprint: `fp-${i}`,
          state: 'waiting',
          holdReason: null,
          returnedReason: null,
          returnedRejection: null,
          consumedAs: null,
          queuedAt: { epoch: target.epoch, sequence: i + 1 },
          deliveryMode: 'queue',
          unattended: false
        })
      }
      db.prepare(
        `INSERT INTO journal_edit_leases(session_id,epoch,owner_id,caller_key,edit_id,message_id,card_revision,expires_at)
         VALUES(?,?,?,?,?,?,1,?)`
      ).run(target.sessionId, target.epoch, 'owner', 'caller', 'edit-1', 'fresh-0', NOW + 60_000)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    expect(
      nextJournalDomainQueueCard(db, target, {
        reopenFloor: null,
        now: NOW,
        automatic: true,
        steer: false,
        skipFreshCards: true
      })
    ).toEqual({ kind: 'selected', card: null })

    insertJournalDomainQueueRow(db, target, {
      messageId: 'mail-behind-fresh',
      body: { ...hostTestMessage('mail behind fresh'), from: MAIL },
      position: 21,
      fingerprint: 'fp-mail',
      state: 'waiting',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: null,
      queuedAt: { epoch: target.epoch, sequence: 21 },
      deliveryMode: 'queue',
      unattended: true
    })
    const picked = nextJournalDomainQueueCard(db, target, {
      reopenFloor: null,
      now: NOW,
      automatic: true,
      steer: false,
      skipFreshCards: true,
      mail: [[journalMailSenderKey(MAIL), 'owed']]
    })
    expect(picked.kind).toBe('selected')
    if (picked.kind === 'selected') {
      expect(picked.card?.messageId).toBe('mail-behind-fresh')
    }
  } finally {
    db.close()
  }
})
