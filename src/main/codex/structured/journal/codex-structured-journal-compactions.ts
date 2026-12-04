import { createHash } from 'node:crypto'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'
import { MAX_CODEX_GENERIC_TURN_BUCKETS } from './codex-structured-journal-limits'
import { appendCodexLifecycleItem, publishCodexLifecycle } from './codex-structured-journal-sink'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'

function isCodexCompactionComplete(method: string, params: unknown): boolean {
  return (
    method === 'thread/compacted' ||
    (method === 'item/completed' &&
      readRecord(readRecord(params).item).type === 'contextCompaction')
  )
}

type CodexCompactionRow = {
  identity: AgentJournalItemIdentity
  attribution: ReturnType<CodexRowAttribution>
  tokensBefore?: number
}

/** Codex's context size from a usage report: the last request's total, as context usage reads it. */
function codexUsedTokens(params: unknown): number | undefined {
  const used = readRecord(readRecord(readRecord(params).tokenUsage).last).totalTokens
  return typeof used === 'number' && Number.isFinite(used) && used > 0 ? used : undefined
}

export class CodexJournalCompactions {
  private readonly turns = new Map<string, 'item' | 'legacy'>()
  /** Per thread: the context size Codex last reported, which a compaction starts from. */
  private readonly usedTokens = new Map<string, number>()
  /** Per thread: the compaction whose row takes the next usage report as its size after. */
  private readonly awaitingAfter = new Map<string, CodexCompactionRow>()

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly activeTurn: (threadId: string) => string | null,
    private readonly attributionFor: CodexRowAttribution,
    /** Records compaction evidence for the command carried by this turn. */
    private readonly compacted: (threadId: string, turnId: string) => void
  ) {}

  handle(event: {
    threadId: string
    method: string
    params: unknown
  }): CodexJournalTranslationAdmission | null {
    if (!isCodexCompactionComplete(event.method, event.params)) {
      return null
    }
    const turnId = readCodexTurnId(event.params) ?? this.activeTurn(event.threadId)
    if (!turnId) {
      return null
    }
    this.compacted(event.threadId, turnId)
    // Collapse compactions within a thread/turn; the canonical item replaces its legacy fallback.
    const key = codexCompactionKey(event.threadId, turnId)
    const source = event.method === 'item/completed' ? 'item' : 'legacy'
    const previous = this.turns.get(key)
    if (previous === 'item' || previous === source) {
      return CODEX_JOURNAL_ADMITTED
    }
    const row: CodexCompactionRow = {
      identity: { provider: 'orca', clientMessageId: `codex-compaction:${key}` },
      attribution: this.attributionFor(event.threadId, turnId),
      tokensBefore: this.usedTokens.get(event.threadId)
    }
    const admission = appendCodexLifecycleItem(
      this.sink,
      row.identity,
      agentSessionCompactionRow(row.tokensBefore),
      row.attribution
    )
    if (!admission.accepted) {
      return admission
    }
    const published = publishCodexLifecycle(this.sink)
    if (!published.accepted) {
      return published
    }
    this.turns.set(key, source)
    this.usedTokens.delete(event.threadId)
    this.awaitingAfter.set(event.threadId, row)
    while (this.turns.size > MAX_CODEX_GENERIC_TURN_BUCKETS) {
      const oldest = this.turns.keys().next().value
      if (oldest !== undefined) {
        this.turns.delete(oldest)
      }
    }
    return CODEX_JOURNAL_ADMITTED
  }

  /** Codex restates the context size after compacting; the row's after is that first report. */
  usage(threadId: string, params: unknown): void {
    const used = codexUsedTokens(params)
    if (used === undefined) {
      return
    }
    const row = this.awaitingAfter.get(threadId)
    this.awaitingAfter.delete(threadId)
    if (!row) {
      this.usedTokens.set(threadId, used)
      return
    }
    appendCodexLifecycleItem(
      this.sink,
      row.identity,
      agentSessionCompactionRow(row.tokensBefore, used),
      row.attribution
    )
    publishCodexLifecycle(this.sink)
    this.usedTokens.set(threadId, used)
  }

  clear(): void {
    this.turns.clear()
    this.usedTokens.clear()
    this.awaitingAfter.clear()
  }
}

export function codexCompactionKey(threadId: string, turnId: string): string {
  return createHash('sha256')
    .update(JSON.stringify([threadId, turnId]))
    .digest('hex')
}
