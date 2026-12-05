import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'

export const MAX_UNCLAIMED_BYTES_PER_SESSION = 4 * 1024 * 1024
export const MAX_UNCLAIMED_TOTAL_BYTES = 16 * 1024 * 1024
export const PARKED_REQUEST_TIMEOUT_MS = 5 * 60_000
const MIN_FRAME_BYTES = 64

type ParkedRequest = {
  kind: 'request'
  method: string
  params: unknown
  context: AcpRequestContext
  timer: ReturnType<typeof setTimeout>
  onAbort: () => void
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}
type UnclaimedFrame =
  | { kind: 'notification'; method: string; params: unknown; bytes: number; seq: number | null }
  | { kind: 'prompt-settled'; deliver: () => void }
  | ParkedRequest
type UnclaimedSlot = {
  chatId: string
  frames: UnclaimedFrame[]
  bytes: number
  truncatedThroughSeq: number
}

export type AcpUnclaimedLeaseSink = {
  deliverNotification: (method: string, params: unknown) => void
  handleRequest: (method: string, params: unknown, context: AcpRequestContext) => unknown
}

function estimatePayloadBytes(value: unknown, depth = 0): number {
  if (depth > 8 || value === null || value === undefined) {
    return 8
  }
  if (typeof value === 'string') {
    return value.length * 2 + 16
  }
  if (typeof value !== 'object') {
    return 16
  }
  return Array.isArray(value)
    ? value.reduce((sum, item) => sum + estimatePayloadBytes(item, depth + 1), 32)
    : Object.entries(value).reduce(
        (sum, [k, v]) => sum + k.length * 2 + estimatePayloadBytes(v, depth + 1),
        32
      )
}

function settleCanceled(entry: ParkedRequest, error: Error): void {
  clearTimeout(entry.timer)
  entry.context.signal.removeEventListener('abort', entry.onAbort)
  if (entry.method === 'session/request_permission') {
    entry.resolve({ outcome: { outcome: 'cancelled' } })
  } else {
    entry.reject(error)
  }
}

/** Per-session byte-bounded FIFO queue for unclaimed reattached sessions. */
export class AcpSharedServerUnclaimedBuffer {
  private readonly slots = new Map<string, UnclaimedSlot>()
  private totalBytes = 0

  constructor(
    private readonly ackFloor: AcpSharedServerAckFloor,
    private readonly parkedRequestTimeoutMs = PARKED_REQUEST_TIMEOUT_MS,
    private readonly maxSessionBytes = MAX_UNCLAIMED_BYTES_PER_SESSION,
    private readonly maxTotalBytes = MAX_UNCLAIMED_TOTAL_BYTES
  ) {}

  get size(): number {
    return this.slots.size
  }
  get bufferedBytes(): number {
    return this.totalBytes
  }
  truncatedThrough = (providerSessionId: string): number =>
    this.slots.get(providerSessionId)?.truncatedThroughSeq ?? 0

  register(providerSessionId: string, chatId: string): void {
    const existing = this.slots.get(providerSessionId)
    if (existing) {
      this.totalBytes -= existing.bytes
    }
    this.slots.set(providerSessionId, { chatId, frames: [], bytes: 0, truncatedThroughSeq: 0 })
  }

  bufferNotification(
    providerSessionId: string,
    method: string,
    params: unknown,
    seq: number | null
  ): boolean {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return false
    }
    this.ackFloor.noteUnclaimedFrame(providerSessionId, seq)
    const bytes = Math.max(MIN_FRAME_BYTES, estimatePayloadBytes(params))
    while (slot.bytes + bytes > this.maxSessionBytes) {
      if (!this.evictOldestNotification(slot)) {
        break
      }
    }
    while (this.totalBytes + bytes > this.maxTotalBytes) {
      const victim = this.largestNotificationSlot()
      if (!victim || !this.evictOldestNotification(victim)) {
        break
      }
    }
    if (slot.bytes + bytes > this.maxSessionBytes || this.totalBytes + bytes > this.maxTotalBytes) {
      slot.truncatedThroughSeq = Math.max(slot.truncatedThroughSeq, seq ?? 1)
      return true
    }
    slot.frames.push({ kind: 'notification', method, params, bytes, seq })
    slot.bytes += bytes
    this.totalBytes += bytes
    return true
  }

  enqueuePromptSettled(providerSessionId: string, deliver: () => void): boolean {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return false
    }
    slot.frames.push({ kind: 'prompt-settled', deliver })
    return true
  }

  parkRequest(
    providerSessionId: string,
    method: string,
    params: unknown,
    context: AcpRequestContext,
    seq: number | null
  ): Promise<unknown> | undefined {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return undefined
    }
    this.ackFloor.noteUnclaimedFrame(providerSessionId, seq)
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        const idx = slot.frames.indexOf(entry)
        if (idx !== -1) {
          slot.frames.splice(idx, 1)
        }
        settleCanceled(entry, new AcpConnectionClosedError('ACP unclaimed request cancelled'))
      }
      const entry: ParkedRequest = {
        kind: 'request',
        method,
        params,
        context,
        timer: setTimeout(cancel, this.parkedRequestTimeoutMs),
        onAbort: cancel,
        resolve,
        reject
      }
      entry.timer.unref?.()
      if (context.signal.aborted) {
        cancel()
        return
      }
      context.signal.addEventListener('abort', entry.onAbort, { once: true })
      slot.frames.push(entry)
    })
  }

  claimAndDrain(providerSessionId: string, lease: AcpUnclaimedLeaseSink): void {
    const slot = this.takeSlot(providerSessionId)
    if (!slot) {
      return
    }
    for (const frame of slot.frames) {
      if (frame.kind === 'notification') {
        lease.deliverNotification(frame.method, frame.params)
      } else if (frame.kind === 'prompt-settled') {
        frame.deliver()
      } else {
        clearTimeout(frame.timer)
        frame.context.signal.removeEventListener('abort', frame.onAbort)
        try {
          Promise.resolve(lease.handleRequest(frame.method, frame.params, frame.context)).then(
            frame.resolve,
            frame.reject
          )
        } catch (error) {
          frame.reject(error)
        }
      }
    }
  }

  drop(providerSessionId: string, error?: Error): void {
    const slot = this.takeSlot(providerSessionId)
    if (!slot) {
      return
    }
    const err = error ?? new AcpConnectionClosedError('ACP unclaimed session dropped')
    for (const frame of slot.frames) {
      if (frame.kind === 'request') {
        settleCanceled(frame, err)
      }
    }
  }

  dropAll(error: Error): void {
    for (const providerSessionId of this.slots.keys()) {
      this.drop(providerSessionId, error)
    }
  }

  private takeSlot(providerSessionId: string): UnclaimedSlot | undefined {
    const slot = this.slots.get(providerSessionId)
    if (!slot) {
      return undefined
    }
    this.slots.delete(providerSessionId)
    this.totalBytes = Math.max(0, this.totalBytes - slot.bytes)
    this.ackFloor.clearUnclaimedSession(providerSessionId)
    return slot
  }

  private evictOldestNotification(slot: UnclaimedSlot): boolean {
    const idx = slot.frames.findIndex((frame) => frame.kind === 'notification')
    if (idx === -1) {
      return false
    }
    const [removed] = slot.frames.splice(idx, 1)
    if (removed?.kind === 'notification') {
      slot.bytes = Math.max(0, slot.bytes - removed.bytes)
      this.totalBytes = Math.max(0, this.totalBytes - removed.bytes)
      slot.truncatedThroughSeq = Math.max(slot.truncatedThroughSeq, removed.seq ?? 1)
    }
    return true
  }

  private largestNotificationSlot(): UnclaimedSlot | null {
    let best: UnclaimedSlot | null = null
    for (const slot of this.slots.values()) {
      if (slot.bytes > 0 && (!best || slot.bytes > best.bytes)) {
        best = slot
      }
    }
    return best
  }
}
