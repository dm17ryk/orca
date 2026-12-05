import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  cancelCodexHistoryNoticeReading,
  readCodexHistoryForNotice,
  stopCodexHistoryNoticeScan
} from './codex-history-size'
import type { CodexHistoryPreviewRequest } from '../codex/history/disk-usage/codex-history-disk-usage-worker-protocol'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('../worker-threads/worker-thread-spawn', () => ({ spawnWorkerThread: spawn }))

function makeStore() {
  const listeners: ((domains?: readonly string[]) => void)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: storage is the fixture boundary
  const store = {
    getSettings: () => ({ deleteAgentTranscriptsWithWorkspace: false }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    onStateWritten: (listener: (domains?: readonly string[]) => void) => {
      listeners.push(listener)
      return () => undefined
    }
  } as unknown as Parameters<typeof readCodexHistoryForNotice>[0]
  return {
    store,
    bumpCatalog: () => {
      for (const listener of listeners) {
        listener(['repos'])
      }
    }
  }
}

function makeWorker() {
  return Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 1) })
}

afterEach(() => {
  cancelCodexHistoryNoticeReading()
  spawn.mockReset()
  vi.useRealTimers()
})

it.skipIf(process.platform === 'win32')(
  'keeps running past the old 10 s cap, delivers interim then full totals, and reuses across idle gaps',
  async () => {
    vi.useFakeTimers()
    const worker = makeWorker()
    spawn.mockReturnValueOnce(worker)
    const { store } = makeStore()
    try {
      const initial = readCodexHistoryForNotice(store)
      // Must not give up after 10 s on a large history.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(worker.terminate).not.toHaveBeenCalled()

      worker.emit('message', { status: 'large', freeableBytes: 2_000_000_000, complete: false })
      expect(await initial).toEqual({
        status: 'large',
        freeableBytes: 2_000_000_000,
        complete: false
      })

      const waitingForFinal = readCodexHistoryForNotice(store, true)
      worker.emit('message', { status: 'large', freeableBytes: 4_000_000_000, complete: true })
      worker.emit('exit', 0)
      expect(await waitingForFinal).toEqual({
        status: 'large',
        freeableBytes: 4_000_000_000,
        complete: true
      })

      // Returning after an idle gap reuses the tiny completed reading without spawning another worker.
      expect(await readCodexHistoryForNotice(store)).toEqual({
        status: 'large',
        freeableBytes: 4_000_000_000,
        complete: true
      })
      expect(spawn).toHaveBeenCalledOnce()
    } finally {
      worker.emit('exit', 1)
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'signals cancel immediately on shutdown, blocks overlap until worker exit, and retries once on catalog drift',
  async () => {
    const first = makeWorker()
    const second = makeWorker()
    const third = makeWorker()
    let firstCancelled: Int32Array<SharedArrayBuffer> | undefined
    spawn
      .mockImplementationOnce(
        (
          _entry: string,
          options: { workerData?: { codexHistoryPreview?: CodexHistoryPreviewRequest } }
        ) => {
          firstCancelled = options.workerData?.codexHistoryPreview?.cancelled
          return first
        }
      )
      .mockReturnValueOnce(second)
      .mockReturnValueOnce(third)
    const { store, bumpCatalog } = makeStore()
    try {
      const pending = readCodexHistoryForNotice(store)
      stopCodexHistoryNoticeScan()
      expect(await pending).toBeNull()
      expect(firstCancelled && Atomics.load(firstCancelled, 0)).toBe(1)
      expect(first.terminate).toHaveBeenCalledOnce()

      // Stalled worker still holds ownership until it exits.
      expect(await readCodexHistoryForNotice(store)).toBeNull()
      expect(spawn).toHaveBeenCalledOnce()

      first.emit('exit', 1)
      await new Promise<void>((resolve) => setImmediate(resolve))

      // Catalog change mid-scan suppresses stale bytes and retries cleanly once.
      const retried = readCodexHistoryForNotice(store)
      bumpCatalog()
      second.emit('message', { status: 'large', freeableBytes: 9_000_000_000, complete: true })
      second.emit('exit', 0)
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(3))
      third.emit('message', { status: 'large', freeableBytes: 3_000_000_000, complete: true })
      third.emit('exit', 0)
      expect(await retried).toEqual({
        status: 'large',
        freeableBytes: 3_000_000_000,
        complete: true
      })
    } finally {
      first.emit('exit', 1)
      second.emit('exit', 1)
      third.emit('exit', 1)
    }
  }
)
