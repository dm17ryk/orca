// Anchored side popover for answering a bot's item directly from the Activity inbox without switching
// workspaces. Reuses BotItemView so quick replies, multi-step asks, comments, attachments, status and
// snooze behave identically to the bot's Home panel.
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { BotItemView } from '@/components/bots/items/BotItemView'
import type { BotItemCommentBoxHandle } from '@/components/bots/items/use-bot-item-comment-box-handle'
import {
  canBotItemPaneTakeFocus,
  typeIntoBotItemComment
} from '@/components/bots/items/bot-item-comment-typing'
import { registerDictationInputOwner } from '@/components/dictation/dictation-insertion-target'
import {
  BotItemAnswerSubmittedContext,
  type BotItemAnswerSubmissionOwner
} from '@/components/bots/items/bot-item-answer-submitted-context'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'

// Toasts render outside the React tree, and item rows handle their own toggle/switch on click.
// Nested menus/dialogs/pickers inside BotItemView are React descendants, so Radix DismissableLayer keeps them open.
// The whole row, so its read/clear actions and checkbox don't dismiss the popover either.
const KEEP_OPEN_OUTSIDE_SELECTOR =
  '[data-sonner-toaster], [data-activity-inbox-item-row], [data-activity-inbox-item-row-controls]'

function shouldIgnoreOutsideInteraction(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(KEEP_OPEN_OUTSIDE_SELECTOR) !== null
}

// Tracks the latest open Activity popover instance so a closing popover's delayed
// onCloseAutoFocus never pulls focus back after another popover has taken ownership.
let latestOpenPopoverInstance = 0

function claimOpenPopoverInstance(): number {
  latestOpenPopoverInstance += 1
  return latestOpenPopoverInstance
}

function isLatestOpenPopoverInstance(token: number): boolean {
  return token === latestOpenPopoverInstance
}

export function ActivityInboxBotItemPopover({
  bot,
  item,
  open,
  canOpenInBot = true,
  onOpenChange,
  onOpenInBot,
  onAnswered,
  renderAnchor
}: {
  bot: Bot
  item: BotItem
  open: boolean
  canOpenInBot?: boolean
  onOpenChange: (open: boolean) => void
  onOpenInBot: () => void
  onAnswered?: (askId: string) => void
  renderAnchor: (controlsId: string, anchorRef: React.Ref<HTMLDivElement>) => React.ReactNode
}): React.JSX.Element {
  return (
    <ActivityInboxBotItemPopoverFrame
      bot={bot}
      itemTitle={item.title}
      open={open}
      canOpenInBot={canOpenInBot}
      onOpenChange={onOpenChange}
      onOpenInBot={onOpenInBot}
      onAnswered={onAnswered}
      renderAnchor={renderAnchor}
    >
      {(commentRef) => (
        <BotItemView
          key={item.uid}
          bot={bot}
          uid={item.uid}
          listed={item}
          takeFocus={canBotItemPaneTakeFocus}
          commentRef={commentRef}
        />
      )}
    </ActivityInboxBotItemPopoverFrame>
  )
}

export function ActivityInboxBotItemPopoverFrame({
  bot,
  itemTitle,
  open,
  canOpenInBot = true,
  onOpenChange,
  onOpenInBot,
  onAnswered,
  renderAnchor,
  children
}: {
  bot: Bot
  itemTitle: string
  open: boolean
  canOpenInBot?: boolean
  onOpenChange: (open: boolean) => void
  onOpenInBot: () => void
  onAnswered?: (askId: string) => void
  renderAnchor: (controlsId: string, anchorRef: React.Ref<HTMLDivElement>) => React.ReactNode
  children: (commentRef: React.RefObject<BotItemCommentBoxHandle | null>) => React.ReactNode
}): React.JSX.Element {
  const contentId = useId()
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const commentRef = useRef<BotItemCommentBoxHandle | null>(null)
  // Each open instance gets a unique token so late responses or delayed onCloseAutoFocus from an
  // exiting or previous open never close a newer pane or steal focus back from another row.
  const activeOpenTokenRef = useRef<number | null>(null)
  const lastOwnTokenRef = useRef<number | null>(null)
  const closingTokenRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (!open) {
      activeOpenTokenRef.current = null
      return
    }
    closingTokenRef.current = null
    const token = claimOpenPopoverInstance()
    activeOpenTokenRef.current = token
    lastOwnTokenRef.current = token
    return () => {
      if (activeOpenTokenRef.current === token) {
        activeOpenTokenRef.current = null
      }
    }
  }, [open])

  const closeFromInside = (): void => {
    closingTokenRef.current = activeOpenTokenRef.current
    activeOpenTokenRef.current = null
    onOpenChange(false)
  }

  const captureToken = useCallback(() => activeOpenTokenRef.current, [])

  const handleAnswerSubmitted = useLatestHandler((askId: string, token: number | null): void => {
    if (token === null || activeOpenTokenRef.current !== token) {
      return
    }
    onAnswered?.(askId)
    closeFromInside()
  })

  const answerSubmission = useMemo<BotItemAnswerSubmissionOwner>(
    () => ({ captureToken, onSubmitted: handleAnswerSubmitted }),
    [captureToken, handleAnswerSubmitted]
  )

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      activeOpenTokenRef.current = null
    }
    onOpenChange(nextOpen)
  }

  const openInBot = (): void => {
    activeOpenTokenRef.current = null
    closingTokenRef.current = null
    onOpenInBot()
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverAnchor asChild>{renderAnchor(contentId, anchorRef)}</PopoverAnchor>
      <PopoverContent
        id={contentId}
        aria-label={itemTitle}
        tone="panel"
        side="right"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        sticky="always"
        wheelScroll
        onOpenAutoFocus={(event) => {
          closingTokenRef.current = null
          event.preventDefault()
          paneRef.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          const closingToken = closingTokenRef.current
          closingTokenRef.current = null
          // If this popover already reopened or another popover opened before our delayed
          // callback fired, prevent Radix from pulling focus back to this anchor.
          if (
            activeOpenTokenRef.current !== null ||
            (lastOwnTokenRef.current !== null &&
              !isLatestOpenPopoverInstance(lastOwnTokenRef.current))
          ) {
            event.preventDefault()
            return
          }
          if (closingToken === null || !isLatestOpenPopoverInstance(closingToken)) {
            return
          }
          event.preventDefault()
          const active = document.activeElement
          const focusOwnedByClosingPane =
            active === null ||
            active === document.body ||
            active === document.documentElement ||
            paneRef.current?.contains(active) === true
          if (focusOwnedByClosingPane) {
            anchorRef.current
              ?.querySelector<HTMLButtonElement>('[data-activity-inbox-row-button]')
              ?.focus({
                preventScroll: true
              })
          }
        }}
        onEscapeKeyDown={(event) => {
          if (commentRef.current?.holdsEscape(event.target)) {
            event.preventDefault()
            return
          }
          closingTokenRef.current = activeOpenTokenRef.current
        }}
        onInteractOutside={(event) => {
          if (!shouldIgnoreOutsideInteraction(event.target)) {
            closingTokenRef.current = null
          }
        }}
        onPointerDownOutside={(event) => {
          if (shouldIgnoreOutsideInteraction(event.target)) {
            event.preventDefault()
          }
        }}
        onFocusOutside={(event) => {
          if (shouldIgnoreOutsideInteraction(event.target)) {
            event.preventDefault()
          }
        }}
        className="flex h-[min(860px,calc(100vh-24px),var(--radix-popover-content-available-height,860px))] w-[min(460px,var(--radix-popover-content-available-width,460px))] min-w-[280px] flex-col [--bot-item-gutter:16px] [--bot-item-surface:#ffffff] dark:[--bot-item-surface:rgb(31,31,35)]"
      >
        <ActivityInboxBotItemPopoverPane
          bot={bot}
          paneRef={paneRef}
          commentRef={commentRef}
          canOpenInBot={canOpenInBot}
          onClose={closeFromInside}
          answerSubmission={answerSubmission}
          onOpenInBot={openInBot}
        >
          {children}
        </ActivityInboxBotItemPopoverPane>
      </PopoverContent>
    </Popover>
  )
}

function ActivityInboxBotItemPopoverPane({
  bot,
  paneRef,
  commentRef,
  canOpenInBot,
  onClose,
  answerSubmission,
  onOpenInBot,
  children
}: {
  bot: Bot
  paneRef: React.RefObject<HTMLDivElement | null>
  commentRef: React.RefObject<BotItemCommentBoxHandle | null>
  canOpenInBot: boolean
  onClose: () => void
  answerSubmission: BotItemAnswerSubmissionOwner
  onOpenInBot: () => void
  children: (commentRef: React.RefObject<BotItemCommentBoxHandle | null>) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const openShortcutHint =
    getShortcutPlatform() === 'darwin'
      ? t('activityInbox.openInBotMacHint', 'Open in bot (⌘-click)')
      : t('activityInbox.openInBotOtherHint', 'Open in bot (Ctrl-click)')

  useEffect(() => {
    const pane = paneRef.current
    return pane
      ? registerDictationInputOwner(pane, { focusInput: () => commentRef.current?.focus() })
      : undefined
  }, [paneRef, commentRef])

  return (
    <div
      ref={paneRef}
      data-bot-item-pane=""
      tabIndex={-1}
      className="@container/item-pane flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') {
          typeIntoBotItemComment(event, paneRef.current, commentRef.current)
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-full text-[9px]" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          {bot.name}
        </span>
        {offline ? (
          <span className="shrink-0 rounded-sm border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {t('bots.offline', 'Offline')}
          </span>
        ) : null}
        {canOpenInBot ? (
          <Button variant="ghost-muted" size="xs" onClick={onOpenInBot} title={openShortcutHint}>
            <span>{t('activityInbox.openInBot', 'Open in bot')}</span>
            <ExternalLink className="size-3" aria-hidden />
          </Button>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          onClick={onClose}
          aria-label={t('common.close', 'Close')}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <fieldset disabled={offline} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BotItemAnswerSubmittedContext value={answerSubmission}>
          {children(commentRef)}
        </BotItemAnswerSubmittedContext>
      </fieldset>
    </div>
  )
}
