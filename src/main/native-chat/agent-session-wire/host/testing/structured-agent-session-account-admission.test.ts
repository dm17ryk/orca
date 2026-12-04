import Database from '../../../../sqlite/sync-database'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../../../agent-session-journal/journal-domain-schema'
import { insertJournalDomainQueueRow } from '../../../agent-session-journal/journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from '../../../agent-session-journal/journal-domain-submission-consume'
import { journalMailSenderKey } from '../../../agent-session-journal/journal-writer-host-facts'
import * as sendMutation from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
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
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { releaseIdleChatsOnOtherAccount } from '../structured-agent-session-account-switch'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { accountAdmissionFor } from '../../delivery/structured-agent-session-account-admission'
import { structuredAgentSessionCompactBody } from '../../operations/structured-agent-session-command-turn'
import type { AdmittedMessage } from '../structured-agent-session-host-types'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })
const settledTask = () =>
  childRecord({ id: 'task-a', kind: 'command', state: 'done', settledAt: NOW + 60_000 })
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

async function idleClaudeChat(autoContinueClock?: () => number, options?: { withToken?: boolean }) {
  await rig?.dispose()
  let selected = '/homes/a'
  let childWork: AgentChildWorkView[] = []
  let dispatchHeld = false
  const accountMoveListeners = new Set<(provider?: StructuredAgentId) => void>()
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(autoContinueClock
      ? {
          now: autoContinueClock,
          usageLimitAutoContinue: {
            isEnabled: () => true,
            isWorkspaceAsleep: () => false,
            subscribe: () => () => {}
          }
        }
      : {}),
    acquiredAccountHome: () => home(selected),
    hostDeps: {
      accountMoveWakes: {
        subscribe: (listener) => {
          accountMoveListeners.add(listener)
          return () => accountMoveListeners.delete(listener)
        },
        ...(options?.withToken !== false
          ? { selectionToken: (provider) => (provider === 'claude' ? selected : null) }
          : {})
      },
      statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
    }
  })
  rig = current
  current.host.deps.launchAccountHome = async () => home(selected)
  current.host.deps.adapter.holdsDispatch = () => dispatchHeld
  await current.settleAccepted(await current.workingSend(), 'one')
  await eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  const journal = () => current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  return {
    rig: current,
    child: () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child,
    select: (path: string, provider: StructuredAgentId | undefined = 'claude') => {
      selected = path
      accountMoveListeners.forEach((listener) => listener(provider))
    },
    emitWake: (provider?: StructuredAgentId) => {
      accountMoveListeners.forEach((listener) => listener(provider))
    },
    setDispatchHeld: (open: boolean) => {
      dispatchHeld = open
      if (!open) {
        current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
      }
    },
    accountMoveListenerCount: () => accountMoveListeners.size,
    moveChats: () => releaseIdleChatsOnOtherAccount(current.host, 'claude', () => true),
    childWork: (next: AgentChildWorkView[]) => {
      childWork = next
    },
    hitUsageLimit: () =>
      appendUsageLimitedTurn(journal(), {
        fence: 1,
        resetsAt: NOW + 60_001,
        name: 'spent',
        at: NOW + 1
      }),
    journal
  }
}

it('does not deliver a fresh send to the outgoing account when selection and live dispatch race before delivery commitment', async () => {
  const chat = await idleClaudeChat()
  await chat.hitUsageLimit()
  const admitted: AdmittedMessage[] = []
  const { host } = chat.rig
  host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const journal = chat.journal()
  const write = journal.write.bind(journal)
  vi.spyOn(journal, 'write').mockImplementation(async (operation, prepare) => {
    const result = await write(operation, prepare)
    if (operation.kind === 'send-admission') {
      chat.select('/homes/b')
      chat.setDispatchHeld(true)
    }
    return result
  })
  const recipientFences = (text: string) =>
    chat.rig.dispatch.mock.calls
      .filter(([input]) => JSON.stringify(input.body.blocks).includes(text))
      .map(([input]) => input.fence)

  const sent = chat.rig.send('Update staging')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await chat.rig.drafts()).length + recipientFences('Update staging').length).toBe(1)
  )
  expect(recipientFences('Update staging')).toEqual([])
  expect(admitted).toEqual([])
  expect(await chat.rig.queuePause()).toBeNull()
  expect(chat.accountMoveListenerCount()).toBe(1)

  const row = await journal.queuedMessages.get(sent.id)
  expect(row?.state).toBe('waiting')
  // Replaying the original operation receipt returns the same logical send without duplicating it.
  const body = hostTestMessage('Update staging')
  const sendFields = { body: agentSessionMessagePayload(body) }
  expect(
    await host.send(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(sendFields, 'agentSession.send', sent.id),
      ...sendFields,
      body,
      userSend: true
    })
  ).toMatchObject({ ok: true })
  expect(await chat.rig.drafts()).toEqual([{ messageId: sent.id, state: 'waiting' }])
  expect(admitted).toEqual([])
  const fields = {
    messageId: sent.id,
    expectedBodyFingerprint: row!.fingerprint,
    text: 'Update production'
  }
  expect(
    await host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(
        fields,
        'agentSession.queuedMessageUpdate',
        hostTestOperationId()
      ),
      ...fields
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })

  chat.setDispatchHeld(false)
  const deliveries = () =>
    chat.rig.dispatch.mock.calls
      .map(([input]) => input)
      .filter((input) => JSON.stringify(input.body.blocks).includes('Update '))
  await eventually(() => expect(deliveries()).toHaveLength(1))
  expect(deliveries()[0]).toMatchObject({
    fence: chat.child()?.fence,
    body: { blocks: [{ type: 'text', text: 'Update production' }] }
  })
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admitted).toHaveLength(1)
  expect(admitted[0]).toMatchObject({
    sessionId: SESSION,
    clientMessageId: deliveries()[0]!.clientMessageId,
    body: { blocks: [{ type: 'text', text: 'Update production' }] }
  })
  expect(chat.accountMoveListenerCount()).toBe(0)
})

it('queues a fresh send without announcing admission when a live dispatch opens during account lookup', async () => {
  const chat = await idleClaudeChat()
  await chat.hitUsageLimit()
  chat.select('/homes/b')
  const admitted: AdmittedMessage[] = []
  const { host } = chat.rig
  host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const readHome = host.deps.launchAccountHome!
  host.deps.launchAccountHome = async (...args) => {
    const resolved = await readHome(...args)
    chat.setDispatchHeld(true)
    return resolved
  }

  const sent = chat.rig.send('Ship after dispatch')
  expect(await sent.result).toMatchObject({ ok: true, value: { queued: { messageId: sent.id } } })
  expect(admitted).toEqual([])
  expect(
    chat.rig.dispatch.mock.calls.filter(([input]) =>
      JSON.stringify(input.body.blocks).includes('Ship after dispatch')
    )
  ).toEqual([])

  host.deps.launchAccountHome = readHome
  chat.setDispatchHeld(false)
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Ship after dispatch')
      )
    ).toHaveLength(1)
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admitted).toHaveLength(1)
})

it('sends a fresh message once on the selected account after a held live dispatch closes', async () => {
  const chat = await idleClaudeChat()
  await chat.hitUsageLimit()
  chat.setDispatchHeld(true)
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  chat.select('/homes/b')
  await chat.moveChats()

  const text = 'Start the next task on the selected account'
  const moves = () =>
    chat.rig.dispatch.mock.calls
      .filter(([input]) => JSON.stringify(input.body.blocks).includes(text))
      .map(([input]) => input.fence)
  const sent = chat.rig.send(text)
  expect(await sent.result).toMatchObject({ ok: true, value: { queued: { messageId: sent.id } } })
  expect(moves()).toEqual([])
  expect(admitted).toEqual([])
  expect(await chat.rig.drafts()).toEqual([{ messageId: sent.id, state: 'waiting' }])
  expect(await chat.rig.queuePause()).toBeNull()

  chat.setDispatchHeld(false)
  await eventually(() => expect(moves()).toEqual([chat.child()?.fence]))
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  await eventually(() => expect(admitted).toHaveLength(1))
  expect(chat.accountMoveListenerCount()).toBe(0)
})

it('switches immediately on an idle chat that only has durable orchestration dispatch custody', async () => {
  const chat = await idleClaudeChat()
  chat.rig.host.deps.hasOpenDispatch = () => true
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  chat.select('/homes/b')

  const sent = chat.rig.send('Run on B right away')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(() => expect(admitted).toHaveLength(1))
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admitted[0]?.body).toMatchObject({
    blocks: [{ type: 'text', text: 'Run on B right away' }]
  })
})

it('waits for a delayed background wake-up before sending on the selected account', async () => {
  const chat = await idleClaudeChat(() => NOW + 131_000)
  chat.childWork([{ ...settledTask(), settledAt: NOW + 1_000 }])
  chat.select('/homes/b')
  const sent = chat.rig.send('Next task after the background result')
  expect(await sent.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: sent.id } }
  })
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))

  await chat.journal().appendItem(
    { provider: 'orca', clientMessageId: 'delayed-wake-up' },
    {
      kind: 'turn',
      turnId: 'delayed-wake-up',
      state: 'completed',
      outcome: 'success',
      completedAt: NOW + 131_000
    },
    { fence: chat.child()!.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () =>
    expect((await chat.rig.handoff(sent.id))?.handedOverAt).toBeDefined()
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
})

it('lets manual Continue settle the old account’s owed wake-up ahead of the held fresh send', async () => {
  const chat = await idleClaudeChat()
  await chat.hitUsageLimit()
  chat.childWork([settledTask()])
  chat.select('/homes/b')
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const sent = chat.rig.send('Next task after settlement')
  expect(await sent.result).toMatchObject({ ok: true, value: { queued: { messageId: sent.id } } })
  const cut = await chat.journal().reads.usageLimitCut()
  expect(cut).not.toBeNull()
  const body = hostTestMessage('Continue the previous turn')
  const fields = {
    body: agentSessionMessagePayload(body),
    usageLimitContinuationOfTurnItemId: cut!.turnItemId
  }
  const id = hostTestOperationId()
  expect(
    await chat.rig.host.send(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(fields, 'agentSession.send', id),
      ...fields,
      body,
      userSend: true
    })
  ).toMatchObject({ ok: true, value: { clientMessageId: id } })
  await eventually(async () => expect((await chat.rig.submission(id))?.handedOverAt).toBeDefined())
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))
  expect(await chat.rig.drafts()).toEqual([{ messageId: sent.id, state: 'waiting' }])
  expect(admitted).toEqual([])
})

it('does not starve outgoing Dispatch settlement mail while a fresh send waits for the selected account', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  chat.select('/homes/b')

  const fresh = chat.rig.send('Fresh work for account B')
  expect(await fresh.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: fresh.id } }
  })
  const row = await chat.journal().queuedMessages.get(fresh.id)
  // Even while the user holds an edit lease on the waiting fresh card, outgoing mail still settles.
  expect(
    await chat
      .journal()
      .queuedMessages.editLeases.acquire(
        { callerKey: QUEUED_RIG_CALLER.callerKey, editId: 'edit-1' },
        { messageId: fresh.id, fingerprint: row!.fingerprint }
      )
  ).toMatchObject({ status: 'held' })

  const mail = chat.rig.send('Worker finished dispatch', 'queue-if-active', {
    internal: true,
    from: MAIL
  })
  expect(await mail.result).toMatchObject({ ok: true })
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Worker finished dispatch')
      )
    ).toHaveLength(1)
  )
  const mailCall = chat.rig.dispatch.mock.calls.find(([input]) =>
    JSON.stringify(input.body.blocks).includes('Worker finished dispatch')
  )!
  expect(mailCall[0].fence).toBe(1)
  expect(chat.child()?.accountHome).toEqual(home('/homes/a'))
  expect(
    chat.rig.dispatch.mock.calls.filter(([input]) =>
      JSON.stringify(input.body.blocks).includes('Fresh work for account B')
    )
  ).toEqual([])
  chat.setDispatchHeld(false)
})

it('adds no polling timers while waiting on an account move and announces one admission per send across 100 and 1,000 queued sends', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  chat.select('/homes/b')

  const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
  try {
    const first = chat.rig.send('Wait without polling')
    expect(await first.result).toMatchObject({
      ok: true,
      value: { queued: { messageId: first.id } }
    })
    expect(setIntervalSpy).not.toHaveBeenCalled()
    setTimeoutSpy.mockClear()
    await Promise.resolve()
    expect(setTimeoutSpy).not.toHaveBeenCalled()
  } finally {
    setIntervalSpy.mockRestore()
    setTimeoutSpy.mockRestore()
  }
  expect(admitted).toEqual([])

  const journal = chat.journal()
  for (let i = 1; i < 100; i += 1) {
    await journal.queuedMessages.insert({
      messageId: `queued-100-${i}`,
      body: hostTestMessage(`batch 100 #${i}`),
      deliveryMode: 'queue',
      unattended: false
    })
  }
  expect((await journal.queuedMessages.list()).filter((c) => c.state === 'waiting')).toHaveLength(
    100
  )
  expect(admitted).toEqual([])

  for (let i = 100; i < 1_000; i += 1) {
    await journal.queuedMessages.insert({
      messageId: `queued-1000-${i}`,
      body: hostTestMessage(`batch 1000 #${i}`),
      deliveryMode: 'queue',
      unattended: false
    })
  }
  expect((await journal.queuedMessages.list()).filter((c) => c.state === 'waiting')).toHaveLength(
    1_000
  )
  expect(admitted).toEqual([])

  chat.setDispatchHeld(false)
  await eventually(() => expect(admitted).toHaveLength(1))
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admitted[0]?.body).toMatchObject({
    blocks: [{ type: 'text', text: 'Wait without polling' }]
  })
  expect(chat.accountMoveListenerCount()).toBe(0)
})

it('releases a paused card hold on Send-now during an account wait so it delivers once after the wake', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const journal = chat.journal()
  const cardId = hostTestOperationId()
  await journal.queuedMessages.insert({
    messageId: cardId,
    body: hostTestMessage('Paused card sent via Send-now'),
    deliveryMode: 'queue',
    unattended: false,
    holdReason: 'user'
  })
  chat.select('/homes/b')

  expect(
    await chat.rig.host.queuedMessageSend(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(
        { messageId: cardId },
        'agentSession.queuedMessageSend',
        hostTestOperationId()
      ),
      messageId: cardId
    })
  ).toMatchObject({ ok: true, value: { queued: { messageId: cardId, state: 'waiting' } } })
  expect(admitted).toEqual([])

  chat.setDispatchHeld(false)
  await eventually(() => expect(admitted).toHaveLength(1))
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  expect(admitted[0]?.body).toMatchObject({
    blocks: [{ type: 'text', text: 'Paused card sent via Send-now' }]
  })
})

it('fails delivery cleanly instead of leaving a submission pending when hold-unsent fails', async () => {
  const chat = await idleClaudeChat()
  const journal = chat.journal()
  const write = journal.write.bind(journal)
  vi.spyOn(journal, 'write').mockImplementation(async (operation, prepare) => {
    if (operation.kind === 'hold-unsent') {
      throw new Error('simulated hold write failure')
    }
    const result = await write(operation, prepare)
    if (operation.kind === 'send-admission') {
      chat.select('/homes/b')
      chat.setDispatchHeld(true)
    }
    return result
  })

  const sent = chat.rig.send('Hold fails visibly')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await chat.rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(
    chat.rig.dispatch.mock.calls.filter(([input]) =>
      JSON.stringify(input.body.blocks).includes('Hold fails visibly')
    )
  ).toEqual([])
})

it('does not enqueue on the outgoing account when selection switches mid-lookup', async () => {
  const chat = await idleClaudeChat(undefined, { withToken: false })
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  let selectedPath = '/homes/a'
  let switchedMidLookup = false
  let calls = 0
  chat.rig.host.deps.launchAccountHome = async () => {
    calls += 1
    const snapshot = selectedPath
    if (!switchedMidLookup && calls === 2) {
      switchedMidLookup = true
      await Promise.resolve()
      selectedPath = '/homes/b'
      chat.select('/homes/b')
    }
    return home(snapshot)
  }

  const sent = chat.rig.send('Race mid-lookup')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(() => expect(admitted).toHaveLength(1))
  const delivered = chat.rig.dispatch.mock.calls.filter(([input]) =>
    JSON.stringify(input.body.blocks).includes('Race mid-lookup')
  )
  expect(delivered).toHaveLength(1)
  expect(delivered[0][0].fence).toBeGreaterThan(1)
  expect(delivered[0][0].fence).toBe(chat.child()?.fence)
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
})

it('reuses cached account-diff checks across repeated unchanged sends and admission gates', async () => {
  const chat = await idleClaudeChat()
  const lookup = vi.fn(async () => home('/homes/a'))
  chat.rig.host.deps.launchAccountHome = lookup
  const admission = accountAdmissionFor(chat.rig.host.collaboratorsForTests().sessions)!

  // Warm cache on child A already holds from initial turn; 10 mustWait checks add 0 lookups.
  for (let i = 0; i < 10; i += 1) {
    expect(await admission.mustWait(SESSION)).toBe(false)
  }
  expect(lookup).toHaveBeenCalledTimes(0)

  // Across 5 unchanged sends, only the existing retirement check runs (1/send); our 3 new gates add 0 lookups.
  for (let i = 0; i < 5; i += 1) {
    const id = await chat.rig.workingSend()
    await chat.rig.settleAccepted(id, `unchanged-${i}`)
  }
  expect(lookup).toHaveBeenCalledTimes(5)
})

it('closes the fallback post-lookup pre-enqueue gap without a selectionToken and releases the watcher', async () => {
  const chat = await idleClaudeChat(undefined, { withToken: false })
  const sessions = chat.rig.host.collaboratorsForTests().sessions
  const admission = accountAdmissionFor(sessions)!
  const child = chat.child()!
  const sent = chat.rig.send('Fallback post-lookup switch')
  expect(await sent.result).toMatchObject({ ok: true })
  const sub = (await chat.rig.submission(sent.id))!

  const check = await admission.checkBeforeEnqueue(SESSION, child, sub)
  expect(typeof check).toBe('object')
  if (typeof check === 'object') {
    expect(chat.accountMoveListenerCount()).toBe(1)
    expect(check.stillCurrent()).toBe(true)
    chat.select('/homes/b')
    expect(check.stillCurrent()).toBe(false)
    check.release?.()
    expect(chat.accountMoveListenerCount()).toBe(0)
  }
})

it('ignores provider-unrelated account wakes and clears listeners when the last waiting card is deleted', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  chat.select('/homes/b')
  const first = chat.rig.send('Delete me while waiting')
  expect(await first.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: first.id, state: 'waiting' } }
  })
  expect(chat.accountMoveListenerCount()).toBe(1)

  const wakeSpy = vi.spyOn(chat.rig.host.collaboratorsForTests().conversationDelivery.loop, 'wake')
  chat.emitWake('codex')
  expect(wakeSpy).not.toHaveBeenCalled()
  wakeSpy.mockRestore()

  expect(
    await chat.rig.host.queuedMessageDelete(QUEUED_RIG_CALLER, {
      envelope: chat.rig.envelope(
        { messageId: first.id },
        'agentSession.queuedMessageDelete',
        hostTestOperationId()
      ),
      messageId: first.id
    })
  ).toMatchObject({ ok: true, value: { deleted: true, messageId: first.id } })
  expect(chat.accountMoveListenerCount()).toBe(0)
})

it('retains accepted host-origin automation prompts on both direct queue and mid-delivery account holds', async () => {
  const chat = await idleClaudeChat()
  chat.setDispatchHeld(true)
  chat.select('/homes/b')

  const queuedAuto = chat.rig.send('Automation prompt after switch', undefined, { internal: true })
  expect(await queuedAuto.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: queuedAuto.id, state: 'waiting' } }
  })

  chat.setDispatchHeld(false)
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Automation prompt after switch')
      )
    ).toHaveLength(1)
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
  const settledId = chat.rig.dispatch.mock.calls.at(-1)![0].clientMessageId
  await chat.rig.settleAccepted(settledId, 'auto-queued')

  // Race case: host-origin prompt admitted before the switch, then held at handover.
  const journal = chat.journal()
  const write = journal.write.bind(journal)
  let tripped = false
  vi.spyOn(journal, 'write').mockImplementation(async (operation, prepare) => {
    const result = await write(operation, prepare)
    if (!tripped && operation.kind === 'send-admission') {
      tripped = true
      chat.setDispatchHeld(true)
      chat.select('/homes/c')
    }
    return result
  })
  const racingAuto = chat.rig.send('Automation prompt racing switch', undefined, { internal: true })
  expect(await racingAuto.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await journal.queuedMessages.get(racingAuto.id)).toMatchObject({
      messageId: racingAuto.id,
      state: 'waiting',
      unattended: true
    })
  )
  expect(
    chat.rig.dispatch.mock.calls.filter(([input]) =>
      JSON.stringify(input.body.blocks).includes('Automation prompt racing switch')
    )
  ).toEqual([])

  chat.setDispatchHeld(false)
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Automation prompt racing switch')
      )
    ).toHaveLength(1)
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/c'))
})

it('wakes queued cards held while an outgoing child was starting once it becomes ready', async () => {
  const chat = await idleClaudeChat()
  const child = chat.child()!
  child.phase = 'starting'
  chat.select('/homes/b')

  const sent = chat.rig.send('Wait for starting child')
  expect(await sent.result).toMatchObject({
    ok: true,
    value: { queued: { messageId: sent.id, state: 'waiting' } }
  })

  child.phase = 'ready'
  chat.rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
  await eventually(() =>
    expect(
      chat.rig.dispatch.mock.calls.filter(([input]) =>
        JSON.stringify(input.body.blocks).includes('Wait for starting child')
      )
    ).toHaveLength(1)
  )
  expect(chat.child()?.accountHome).toEqual(home('/homes/b'))
})

it('announces onMessageAdmitted when a queued /compact command is admitted', async () => {
  const chat = await idleClaudeChat()
  const admitted: AdmittedMessage[] = []
  chat.rig.host.deps.onMessageAdmitted = (message) => {
    admitted.push(message)
  }
  const compact = vi.fn(async () => ({ state: 'admitted' as const }))
  chat.rig.host.deps.adapter.compact = compact
  const capabilities = chat.rig.host.deps.agents.capabilities.bind(chat.rig.host.deps.agents)
  vi.spyOn(chat.rig.host.deps.agents, 'capabilities').mockImplementation((agent) => {
    const base = capabilities(agent)
    return base ? { ...base, compact: true } : base
  })

  const body = structuredAgentSessionCompactBody()
  const id = hostTestOperationId()
  await chat.journal().queuedMessages.insert({
    messageId: id,
    body,
    deliveryMode: 'queue',
    unattended: false
  })
  await eventually(() => expect(compact).toHaveBeenCalledTimes(1))
  await eventually(() => expect(admitted).toHaveLength(1))
  expect(admitted[0]?.body.command?.name).toBe('compact')
})

it('skips fresh cards in SQL with zero fresh-card decodes across 1,000 edit-held cards while delivering mail behind them', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const target = { sessionId: SESSION, epoch: 'epoch-1' }
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,'ws-1',?)`
    ).run(target.sessionId, target.epoch)
    db.exec('BEGIN')
    try {
      for (let i = 0; i < 1_000; i += 1) {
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

    const fpSpy = vi.spyOn(sendMutation, 'agentSessionSendBodyFingerprint')
    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect(
          nextJournalDomainQueueCard(db, target, {
            reopenFloor: null,
            now: NOW,
            automatic: true,
            steer: false,
            skipFreshCards: true
          })
        ).toEqual({ kind: 'selected', card: null })
      }
      expect(fpSpy).toHaveBeenCalledTimes(0)

      insertJournalDomainQueueRow(db, target, {
        messageId: 'mail-behind-1000',
        body: { ...hostTestMessage('mail behind 1000'), from: MAIL },
        position: 1001,
        fingerprint: 'fp-mail',
        state: 'waiting',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: null,
        queuedAt: { epoch: target.epoch, sequence: 1001 },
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
        expect(picked.card?.messageId).toBe('mail-behind-1000')
      }
      expect(fpSpy).toHaveBeenCalledTimes(1)
    } finally {
      fpSpy.mockRestore()
    }
  } finally {
    db.close()
  }
})
