// Perf contracts guarding PR #57130 (STA-23036): cached account-diff checks and O(1) mail-only SQL skip.
import Database from '../../../../sqlite/sync-database'
import { afterEach, expect, it, vi } from 'vitest'
import { migrateJournalDomainSchema } from '../../../agent-session-journal/journal-domain-schema'
import { insertJournalDomainQueueRow } from '../../../agent-session-journal/journal-domain-queue-rows'
import { nextJournalDomainQueueCard } from '../../../agent-session-journal/journal-domain-submission-consume'
import { journalMailSenderKey } from '../../../agent-session-journal/journal-writer-host-facts'
import * as sendMutation from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

const home = (path: string) => ({ variable: 'CLAUDE_CONFIG_DIR', path })
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

it('reuses cached account-diff checks across repeated unchanged gates without redundant lookups (#57130)', async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    acquiredAccountHome: () => home('/homes/a'),
    hostDeps: {
      accountMoveWakes: {
        subscribe: () => () => {},
        selectionToken: (provider) => (provider === 'claude' ? '/homes/a' : null)
      }
    }
  })
  rig.host.deps.launchAccountHome = async () => home('/homes/a')
  await rig.settleAccepted(await rig.workingSend(), 'warm')

  const lookup = vi.fn(async () => home('/homes/a'))
  rig.host.deps.launchAccountHome = lookup
  for (let i = 0; i < 5; i += 1) {
    const id = await rig.workingSend()
    await rig.settleAccepted(id, `unchanged-${i}`)
  }
  expect(lookup).toHaveBeenCalledTimes(5)
})

it('skips 1,000 edit-held fresh cards in SQL with zero fresh-card decodes while finding mail behind them (#57130)', () => {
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
