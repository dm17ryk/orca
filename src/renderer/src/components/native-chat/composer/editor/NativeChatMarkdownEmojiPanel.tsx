import { useMemo, useState } from 'react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { EMOJI_BY_CATEGORY, EMOJI_CATEGORIES } from './emoji-category-data'
import {
  recordNativeChatRecentEmoji,
  readNativeChatRecentEmojis
} from './native-chat-recent-emojis'

const GRID_MAX_HEIGHT_PX = 280
const RECENT = 'recent'

/** Emoji picker with a Recent tab and Unicode category tabs; search spans every category. Called by NativeChatMarkdownEmojiButton. */
export function NativeChatMarkdownEmojiPanel({
  onPick
}: {
  onPick: (emoji: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  // Picking closes the panel, so the list only has to be read as it opens.
  const [recent] = useState(readNativeChatRecentEmojis)
  // Opens on the recent ones once there are any.
  const [tab, setTab] = useState(() => (recent.length > 0 ? RECENT : '0'))
  const tabs = [
    { value: RECENT, label: t('components.native-chat.composer.recent', 'Recent'), icon: '🕘' },
    ...EMOJI_CATEGORIES.map((item, index) => ({ ...item, value: String(index) }))
  ]
  const typed = query.trim()
  const needle = typed.toLowerCase()

  const visible = useMemo(() => {
    if (needle) {
      // A pasted glyph matches its own entry; names and shortcodes match case-insensitively.
      return EMOJI_BY_CATEGORY.flat().filter(
        ([emoji, , search]) => emoji === typed || search.includes(needle)
      )
    }
    if (tab === RECENT) {
      const entries = new Map(EMOJI_BY_CATEGORY.flat().map((entry) => [entry[0], entry]))
      return recent.flatMap((emoji) => {
        const entry = entries.get(emoji)
        return entry ? [entry] : []
      })
    }
    return EMOJI_BY_CATEGORY[Number(tab)]
  }, [needle, typed, tab, recent])

  return (
    <div className="w-80">
      <input
        // Opened from a button, so typing should search right away, also after the lazy load.
        autoFocus
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t(
          'auto.components.settings.RepositoryIconPicker.searchEmojiPlaceholder',
          'Search emoji'
        )}
        className="mb-2 w-full rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus:ring-1 focus:ring-ring"
      />
      {!needle && (
        // The shared Tabs primitive gives the category strip roving focus, arrow keys and Home/End.
        <Tabs className="mb-1" value={tab} onValueChange={setTab}>
          <TabsList variant="line" size="sm" className="h-auto w-full flex-wrap gap-0 p-0">
            {tabs.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                aria-label={item.label}
                title={item.label}
                className="h-7 w-7 flex-none px-0 text-base"
              >
                {item.icon}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      <div className="px-0.5 pb-1 text-xs text-muted-foreground">
        {needle ? 'Search results' : tabs.find((item) => item.value === tab)?.label}
      </div>
      <div
        className="grid grid-cols-9 gap-0.5 overflow-y-auto"
        style={{ maxHeight: GRID_MAX_HEIGHT_PX }}
      >
        {visible.map(([emoji, label]) => (
          <button
            key={emoji}
            type="button"
            aria-label={label}
            title={label}
            onClick={() => {
              recordNativeChatRecentEmoji(emoji)
              onPick(emoji)
            }}
            className="flex h-8 w-8 items-center justify-center rounded text-lg hover:bg-accent"
          >
            {emoji}
          </button>
        ))}
        {visible.length === 0 && (
          <div className="col-span-9 py-6 text-center text-sm text-muted-foreground">
            {needle ? 'No emoji found' : 'Emoji you pick will appear here'}
          </div>
        )}
      </div>
    </div>
  )
}
