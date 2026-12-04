// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemAskText } from '../../../../../shared/bots/bot-item-ask'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'

const host = vi.hoisted(() => ({
  showBotItem: vi.fn(),
  commentOnBotItem: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/components/bots/items/use-bot-items', () => ({
  showBotItem: host.showBotItem,
  commentOnBotItem: host.commentOnBotItem,
  setBotItemsStatus: vi.fn(() => Promise.resolve()),
  botItemLastRead: () => null,
  botItemsLastRead: () => []
}))

vi.mock('./ActivityInboxRowControls', () => ({
  useActivityInboxRowControls: () => ({})
}))

vi.mock('sonner', () => ({
  toast: { error: host.toastError }
}))

vi.mock('@/components/bots/bot-host-capability', () => ({
  botHostTakes: () => true
}))

vi.mock('@/components/bots/bot-presentation', () => ({
  botErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error))
}))

vi.mock('@/lib/bot-host-views', () => ({
  useBotHostOffline: () => false
}))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback?: string) => fallback ?? '',
  useIntlLocale: () => 'en-US'
}))

vi.mock('@/components/bots/BotGroupTranscriptOwner', () => ({
  useBotGroupFileContexts: () => new Map()
}))

vi.mock('@/components/bots/items/BotItemAssigneeMenu', () => ({
  BotItemAssigneeRow: () => null,
  BotItemBotNamesContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotItemHostOwnership: (bot: Bot) => ({ botNames: new Map(), owningBot: bot }),
  useFollowReassignedItem: () => {}
}))

vi.mock('@/components/bots/items/BotItemCommentBox', () => ({
  BotItemCommentBox: () => null
}))

vi.mock('@/components/bots/items/BotItemHeader', () => ({
  BotItemHeader: () => null
}))

vi.mock('@/components/bots/items/BotItemSnooze', () => ({
  useBotItemSnoozing: () => ({ dialog: null })
}))

vi.mock('@/components/bots/items/BotItemStatusNoteDialog', () => ({
  useBotItemStatusNotes: () => ({ move: () => {}, dialog: null })
}))

vi.mock('@/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface', () => ({
  NativeChatPaneFileDropSurface: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}))

vi.mock('@/components/native-chat/selection-quotes/NativeChatSelectionQuote', () => ({
  NativeChatSelectionQuote: () => null
}))

vi.mock('@/components/native-chat/links/actions/use-native-chat-link-actions', () => ({
  useNativeChatLinkActions: () => ({
    onLinkClick: () => {},
    linkActionRequest: null,
    closeLinkActions: () => {}
  })
}))

vi.mock('@/components/link-actions/LinkActionPopover', () => ({
  LinkActionPopover: () => null
}))

vi.mock('@/components/dictation/dictation-insertion-target', () => ({
  registerDictationInputOwner: () => () => {}
}))

const { ActivityInboxBotItemPopover } = await import('./ActivityInboxBotItemPopover')
const { ActivityInboxEntryRow } = await import('./activity-inbox-entries')
const { BotItemAnswerSubmittedContext } =
  await import('@/components/bots/items/bot-item-answer-submitted-context')
const { useBotItemPendingComments } =
  await import('@/components/bots/items/use-bot-item-pending-comments')

const NOW = 1_800_000_000_000

const TEST_BOT: Bot = {
  id: 'bot-reviewer',
  name: 'Eng - Reviewer',
  hostId: 'local',
  folder: 'reviewer',
  folderWorkspaceId: 'fw-reviewer',
  agent: 'claude',
  avatar: mascotAvatar('G1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-reviewer',
  createdAt: 1,
  updatedAt: 1
}

function makeNeedsYouFixture(uid: string): { item: BotItem; events: BotItemEvent[] } {
  const ask = {
    context: 'Ready to merge once you approve.',
    questions: [
      {
        prompt: 'Approve PR #418?',
        options: [{ label: 'Approve' }, { label: 'Request changes' }],
        recommended: 0
      }
    ]
  }
  const askText = botItemAskText(ask)
  const askEvent: BotItemEvent = {
    id: 'e2',
    kind: 'commented',
    actor: { kind: 'bot', botId: TEST_BOT.id, chatId: 'chat-reviewer' },
    data: { text: askText, ask },
    at: NOW - 60_000
  }
  const item = makeTestBotItem(418, {
    uid,
    owner: { botId: TEST_BOT.id, name: TEST_BOT.name },
    title: 'Review PR #418',
    status: 'needs_you',
    waitingAsk: askEvent.id,
    question: { eventId: askEvent.id, text: askText, gist: 'Approve PR #418?' },
    lastEventId: askEvent.id,
    othersLastEventId: askEvent.id,
    lastActivityAt: NOW - 60_000,
    createdAt: NOW - 3_600_000,
    updatedAt: NOW - 60_000
  })
  return { item, events: [askEvent] }
}

type Deferred = {
  promise: Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

function createDeferred(): Deferred {
  let resolve: (value: unknown) => void = () => {}
  let reject: (reason: unknown) => void = () => {}
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('ActivityInboxBotItemPopover auto-close on Needs you submit', () => {
  it('closes the popover only after a Needs you action submit succeeds', async () => {
    const { item, events } = makeNeedsYouFixture('item-close-on-success')
    host.showBotItem.mockResolvedValue({ item, events })
    const submission = createDeferred()
    host.commentOnBotItem.mockReturnValue(submission.promise)
    const onOpenChange = vi.fn()

    render(
      <TooltipProvider>
        <ActivityInboxBotItemPopover
          bot={TEST_BOT}
          item={item}
          open
          onOpenChange={onOpenChange}
          onOpenInBot={() => {}}
          renderAnchor={(controlsId, anchorRef) => (
            <div ref={anchorRef}>
              <button type="button" data-activity-inbox-row-button="" aria-controls={controlsId}>
                Row
              </button>
            </div>
          )}
        />
      </TooltipProvider>
    )

    const approveButton = await screen.findByRole('button', { name: /Approve/ })
    fireEvent.click(approveButton)

    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
    expect(onOpenChange).not.toHaveBeenCalled()

    submission.resolve({ eventId: 'e3' })

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(onOpenChange).toHaveBeenCalledTimes(1)
  })

  it('keeps the popover open with the error when submit fails, and closes after a successful retry', async () => {
    const { item, events } = makeNeedsYouFixture('item-stay-open-on-error')
    host.showBotItem.mockResolvedValue({ item, events })
    const firstAttempt = createDeferred()
    const retryAttempt = createDeferred()
    host.commentOnBotItem
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise)
    const onOpenChange = vi.fn()

    render(
      <TooltipProvider>
        <ActivityInboxBotItemPopover
          bot={TEST_BOT}
          item={item}
          open
          onOpenChange={onOpenChange}
          onOpenInBot={() => {}}
          renderAnchor={(controlsId, anchorRef) => (
            <div ref={anchorRef}>
              <button type="button" data-activity-inbox-row-button="" aria-controls={controlsId}>
                Row
              </button>
            </div>
          )}
        />
      </TooltipProvider>
    )

    const approveButton = await screen.findByRole('button', { name: /Approve/ })
    fireEvent.click(approveButton)

    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
    firstAttempt.reject(new Error('host unreachable'))

    const retryButton = await screen.findByRole('button', { name: 'Retry' })
    expect(host.toastError).toHaveBeenCalledWith('host unreachable')
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.click(retryButton)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(2))
    expect(onOpenChange).not.toHaveBeenCalled()

    retryAttempt.resolve({ eventId: 'e4' })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('does not close after unmount if an in-flight submit resolves late', async () => {
    const { item, events } = makeNeedsYouFixture('item-unmount-before-resolve')
    host.showBotItem.mockResolvedValue({ item, events })
    const submission = createDeferred()
    host.commentOnBotItem.mockReturnValue(submission.promise)
    const onOpenChange = vi.fn()

    const { unmount } = render(
      <TooltipProvider>
        <ActivityInboxBotItemPopover
          bot={TEST_BOT}
          item={item}
          open
          onOpenChange={onOpenChange}
          onOpenInBot={() => {}}
          renderAnchor={(controlsId, anchorRef) => (
            <div ref={anchorRef}>
              <button type="button" data-activity-inbox-row-button="" aria-controls={controlsId}>
                Row
              </button>
            </div>
          )}
        />
      </TooltipProvider>
    )

    const approveButton = await screen.findByRole('button', { name: /Approve/ })
    fireEvent.click(approveButton)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))

    unmount()
    submission.resolve({ eventId: 'e5' })
    await Promise.resolve()
    await Promise.resolve()

    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('does not auto-close on a plain comment that does not answer a Needs you question', async () => {
    const submission = createDeferred()
    host.commentOnBotItem.mockReturnValue(submission.promise)
    const onClose = vi.fn()

    const { result } = renderHook(
      () => useBotItemPendingComments(TEST_BOT, 'item-plain-comment', []),
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <BotItemAnswerSubmittedContext value={onClose}>{children}</BotItemAnswerSubmittedContext>
        )
      }
    )

    act(() => {
      result.current.send('Just a side note', [], 'e1', undefined, true)
    })

    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
    submission.resolve({ eventId: 'e2' })
    await Promise.resolve()
    await Promise.resolve()

    expect(onClose).not.toHaveBeenCalled()
  })

  it('updates the Activity row context to a check icon and "#N · Answered" only after submit succeeds', async () => {
    const { item, events } = makeNeedsYouFixture('item-row-answered-context')
    host.showBotItem.mockResolvedValue({ item, events })
    const failedAttempt = createDeferred()
    const retryAttempt = createDeferred()
    host.commentOnBotItem
      .mockReturnValueOnce(failedAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise)
    const onPopoverOpenChange = vi.fn()

    render(
      <TooltipProvider>
        <div role="list">
          <ActivityInboxEntryRow
            entry={{
              kind: 'item',
              key: `item:${TEST_BOT.id}:${item.uid}`,
              at: item.lastActivityAt,
              bot: TEST_BOT,
              item,
              read: false,
              todo: true
            }}
            selected
            popoverOpen
            onPopoverOpenChange={onPopoverOpenChange}
            onOpened={() => {}}
            onOpenThread={() => {}}
          />
        </div>
      </TooltipProvider>
    )

    const rowButton = screen.getByRole('button', { name: /#418 · Approve PR #418\?/ })
    expect(rowButton.querySelector('svg.lucide-circle-question-mark')).not.toBeNull()
    expect(rowButton.querySelector('svg.lucide-check')).toBeNull()

    const approveButton = await screen.findByRole('button', { name: /Approve/ })
    fireEvent.click(approveButton)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))

    // Failed submit keeps the row showing the question and CircleHelp icon.
    failedAttempt.reject(new Error('host unreachable'))
    const retryButton = await screen.findByRole('button', { name: 'Retry' })
    expect(rowButton.textContent).toContain('#418 · Approve PR #418?')
    expect(rowButton.querySelector('svg.lucide-circle-question-mark')).not.toBeNull()
    expect(rowButton.querySelector('svg.lucide-check')).toBeNull()
    expect(onPopoverOpenChange).not.toHaveBeenCalled()

    // Successful retry closes the popover and switches the row context to Check + "#418 · Answered".
    fireEvent.click(retryButton)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(2))
    retryAttempt.resolve({ eventId: 'e5' })

    await waitFor(() =>
      expect(onPopoverOpenChange).toHaveBeenCalledWith(`item:${TEST_BOT.id}:${item.uid}`, false)
    )
    await waitFor(() => expect(rowButton.textContent).toContain('#418 · Answered'))
    expect(rowButton.textContent).not.toContain('Approve PR #418?')
    expect(rowButton.querySelector('svg.lucide-check')).not.toBeNull()
    expect(rowButton.querySelector('svg.lucide-circle-question-mark')).toBeNull()
  })
})
