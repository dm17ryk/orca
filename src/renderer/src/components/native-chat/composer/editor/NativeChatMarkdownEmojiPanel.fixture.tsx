import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMarkdownEmojiPanel } from './NativeChatMarkdownEmojiPanel'
import { recordNativeChatRecentEmoji } from './native-chat-recent-emojis'

/** Opened after a few picks: the Recent tab leads the categories, all in one row. */
export const recentEmojis = defineFixture({
  width: 340,
  render: () => {
    for (const emoji of ['👍', '🎉', '🔥', '🙏']) {
      recordNativeChatRecentEmoji(emoji)
    }
    return <NativeChatMarkdownEmojiPanel onPick={() => {}} />
  }
})
