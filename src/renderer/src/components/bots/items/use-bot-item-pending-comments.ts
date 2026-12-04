// The desktop's pending comments on an item: sent through the bot's host, a failure as a toast.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  botItemPendingCommentText,
  createBotItemPendingCommentsHook,
  type BotItemPendingComments
} from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../shared/bots/bot-item-refused-reply'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '../bot-presentation'
import { botHostTakes } from '../bot-host-capability'
import { commentOnBotItem } from './use-bot-items'
import { returnBotItemCommentDraft } from './bot-item-comment-draft'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { botItemClearDeliveredAnswers, botItemHeldAnswersScope } from './bot-item-held-answers'
import { useBotItemAnswerSubmitted } from './bot-item-answer-submitted-context'
import { rereadBotItemView } from './use-bot-item-view'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })

export function useBotItemPendingComments(
  bot: BotRef,
  uid: string,
  events: readonly BotItemEvent[]
): BotItemPendingComments {
  const t = useTranslate()
  const onAnswerSubmitted = useBotItemAnswerSubmitted()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const notifyAnswerSubmitted = useLatestHandler((askId: string) => {
    if (mountedRef.current) {
      onAnswerSubmitted?.(askId)
    }
  })
  return usePendingComments(`${botRefKey(bot)}\0${uid}`, events, {
    post: (entry) =>
      commentOnBotItem(
        bot,
        uid,
        botItemPendingCommentText(entry),
        entry.paths,
        entry.requestId ?? undefined,
        entry.questionId ?? undefined,
        entry.plain,
        entry.skills,
        entry.skipped
      ),
    failed: (error, replaced) =>
      toast.error(
        replaced
          ? t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
          : botErrorMessage(error)
      ),
    // An ask of several keeps its picks held for its card's recovery row; only the words they don't
    // keep go back to the box.
    returnText: (text, { intent }) => {
      const held = intent
        ? readNativeChatDraftCache(botItemHeldAnswersScope(bot, uid, intent.askId))
        : ''
      returnBotItemCommentDraft(bot, uid, botItemRefusedReplyText(intent, text, held))
    },
    // The host has a question the item's view hasn't read: the view open now (maybe not the one this
    // was sent from, after Back and the item again) reads it, so its box stops naming the old one.
    refresh: () => rereadBotItemView(bot, uid),
    // Its answers leave the ask's held picks: the host has them.
    delivered: ({ intent }) => {
      if (intent && intent.shape.decisions.length > 1) {
        botItemClearDeliveredAnswers(botItemHeldAnswersScope(bot, uid, intent.askId), intent)
      }
    },
    posted: (entry) => {
      const askId = entry.intent?.askId ?? entry.origin
      if (askId) {
        notifyAnswerSubmitted(askId)
      }
    },
    requestIds: botHostTakes(bot, BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY),
    questionIds: botHostTakes(bot, BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY),
    plain: botHostTakes(bot, BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY),
    skills: botHostTakes(bot, BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY),
    skipped: botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY)
  })
}
