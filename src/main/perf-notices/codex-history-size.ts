import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { CodexHistoryNoticeReading } from '../../shared/diagnostics/perf-notice-signals'
import {
  isPerfNoticeOff,
  type PerfNoticeGlobalSettings
} from '../../shared/perf-notices/perf-notice-settings'
import { codexHomeSessionsDir } from '../ai-vault/discovery/session-scanner-roots'
import { GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS } from '../codex-accounts/managed-homes/guest-codex-account-homes'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../codex/configuration/homes/codex-home-paths'
import type { CodexHistoryPreviewRequest } from '../codex/history/disk-usage/codex-history-disk-usage-worker-protocol'
import { resolveHostCodexSessionSourceHome } from '../codex/history/rollouts/codex-session-source-home'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  listedPaths,
  workspaceParentPaths
} from '../workspaces/cleanup/chat-history/deleted-workspace-folders'
import { listedCatalogRevision } from '../workspaces/cleanup/chat-history/listed-catalog-revision'

/** Per-chunk work and wall budget; the worker yields and resumes across chunks until finished. */
const WORKER_CHUNK_BUDGET = { maxEntries: 64_000, timeMs: 8_000 }
const COMPLETED_REUSE_MS = 5 * 60_000
const MAX_CHANGED_ATTEMPTS = 2

type LargeReading = Extract<CodexHistoryNoticeReading, { status: 'large' }>
type Waiter = (reading: CodexHistoryNoticeReading | null) => void
type ActiveScan = {
  controller: AbortController
  interim: LargeReading | null
  interimWaiters: Set<Waiter>
  completeWaiters: Set<Waiter>
}

let active: ActiveScan | null = null

let completed: {
  revision: number
  reading: CodexHistoryNoticeReading
  completedAt: number
} | null = null

type CodexHistoryNoticeStore = Omit<RuntimeStore, 'getSettings'> & {
  getSettings(): ReturnType<RuntimeStore['getSettings']> & PerfNoticeGlobalSettings
}

function noticeDisabled(store: CodexHistoryNoticeStore): boolean {
  const settings = store.getSettings()
  return (
    process.platform === 'win32' ||
    isHostShuttingDown() ||
    settings.deleteAgentTranscriptsWithWorkspace === true ||
    isPerfNoticeOff({ perfNoticesOff: settings.perfNoticesOff }, 'codex-history')
  )
}

function flushWaiters(waiters: Set<Waiter>, reading: CodexHistoryNoticeReading | null): void {
  const pending = [...waiters]
  waiters.clear()
  for (const resolve of pending) {
    resolve(reading)
  }
}

export function cancelCodexHistoryNoticeReading(): void {
  completed = null
  if (!active) {
    return
  }
  active.controller.abort()
  flushWaiters(active.interimWaiters, null)
  flushWaiters(active.completeWaiters, null)
}

/** Stops any in-flight preview worker on app quit or shutdown. */
export function stopCodexHistoryNoticeScan(): void {
  cancelCodexHistoryNoticeReading()
}

async function measureAttempt(
  store: CodexHistoryNoticeStore,
  signal: AbortSignal,
  onInterim: (reading: LargeReading) => void
): Promise<{
  reading: CodexHistoryNoticeReading | null
  revision: number | null
  drifted: boolean
}> {
  const revision = listedCatalogRevision(store)
  const importHome = resolveHostCodexSessionSourceHome(store.getSettings())
  const cancelled = new Int32Array(new SharedArrayBuffer(4))
  const request: CodexHistoryPreviewRequest = {
    listed: [...new Set(listedPaths(store))],
    parents: workspaceParentPaths(store),
    accountRoots: [
      join(getOrcaUserDataPath(), 'codex-accounts'),
      join(homedir(), ...GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS)
    ],
    primaryHome: dirname(codexHomeSessionsDir()),
    systemHome: getSystemCodexHomePath(),
    managedHome: resolveOrcaManagedCodexHomePath(),
    importHome: importHome && isAbsolute(importHome) ? importHome : undefined,
    cancelled,
    budget: WORKER_CHUNK_BUDGET
  }
  const worker = spawnWorkerThread(
    resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'codex-history-disk-usage-worker-entry.js'
    ),
    { name: 'orca-codex-history-disk-usage', workerData: { codexHistoryPreview: request } }
  )
  let drifted = false
  const stopWorker = (): void => {
    Atomics.store(cancelled, 0, 1)
    Atomics.notify(cancelled, 0)
    void worker.terminate().catch(() => undefined)
  }
  signal.addEventListener('abort', stopWorker, { once: true })
  try {
    const reply = await new Promise<CodexHistoryNoticeReading | null>((resolve) => {
      let finalReading: CodexHistoryNoticeReading | null = null
      worker.on('message', (value: CodexHistoryNoticeReading) => {
        if (signal.aborted || noticeDisabled(store)) {
          stopWorker()
          return
        }
        if (value.status === 'large' && !value.complete) {
          if (revision === null || listedCatalogRevision(store) !== revision) {
            drifted = true
            stopWorker()
            return
          }
          if (value.freeableBytes > 0) {
            onInterim(value)
          }
          return
        }
        finalReading = value
      })
      worker.once('error', stopWorker)
      // Keep ownership until native I/O settles and the worker exits, preventing overlap.
      worker.once('exit', (code) => resolve(code === 0 ? finalReading : null))
    })
    if (signal.aborted || noticeDisabled(store)) {
      return { reading: null, revision, drifted: false }
    }
    const catalogChanged = revision === null || listedCatalogRevision(store) !== revision
    if (drifted || (reply?.status === 'large' && catalogChanged)) {
      return { reading: { status: 'unknown' }, revision, drifted: true }
    }
    if (reply?.status === 'large' && reply.freeableBytes <= 0) {
      return { reading: { status: 'small' }, revision, drifted: false }
    }
    return { reading: reply, revision, drifted: reply?.status === 'unknown' }
  } finally {
    signal.removeEventListener('abort', stopWorker)
  }
}

async function runScan(
  store: CodexHistoryNoticeStore,
  signal: AbortSignal,
  onInterim: (reading: LargeReading) => void
): Promise<{ reading: CodexHistoryNoticeReading | null; revision: number | null }> {
  for (let attempt = 0; attempt < MAX_CHANGED_ATTEMPTS; attempt++) {
    if (signal.aborted || noticeDisabled(store)) {
      return { reading: null, revision: null }
    }
    const outcome = await measureAttempt(store, signal, onInterim)
    if (!outcome.drifted || signal.aborted || noticeDisabled(store)) {
      return { reading: outcome.reading, revision: outcome.revision }
    }
  }
  return { reading: { status: 'unknown' }, revision: listedCatalogRevision(store) }
}

export function readCodexHistoryForNotice(
  store: CodexHistoryNoticeStore,
  waitForComplete = false
): Promise<CodexHistoryNoticeReading | null> {
  if (noticeDisabled(store)) {
    cancelCodexHistoryNoticeReading()
    return Promise.resolve(null)
  }
  const currentRevision = listedCatalogRevision(store)
  if (completed) {
    if (
      currentRevision !== null &&
      completed.revision === currentRevision &&
      Date.now() - completed.completedAt < COMPLETED_REUSE_MS
    ) {
      return Promise.resolve(completed.reading)
    }
    completed = null
  }
  if (!active) {
    const controller = new AbortController()
    const run: ActiveScan = {
      controller,
      interim: null,
      interimWaiters: new Set<Waiter>(),
      completeWaiters: new Set<Waiter>()
    }
    active = run
    void runScan(store, controller.signal, (interim) => {
      if (active !== run || controller.signal.aborted) {
        return
      }
      run.interim = interim
      flushWaiters(run.interimWaiters, interim)
    })
      .catch(() => ({ reading: null, revision: null }))
      .then(({ reading, revision }) => {
        if (active === run) {
          active = null
        }
        const finalReading = controller.signal.aborted || noticeDisabled(store) ? null : reading
        if (finalReading && revision !== null && listedCatalogRevision(store) === revision) {
          completed = { revision, reading: finalReading, completedAt: Date.now() }
        }
        flushWaiters(run.interimWaiters, finalReading)
        flushWaiters(run.completeWaiters, finalReading)
      })
  }
  if (active.controller.signal.aborted) {
    return Promise.resolve(null)
  }
  if (!waitForComplete && active.interim) {
    return Promise.resolve(active.interim)
  }
  const waiters = waitForComplete ? active.completeWaiters : active.interimWaiters
  return new Promise<CodexHistoryNoticeReading | null>((resolve) => {
    waiters.add(resolve)
  })
}
