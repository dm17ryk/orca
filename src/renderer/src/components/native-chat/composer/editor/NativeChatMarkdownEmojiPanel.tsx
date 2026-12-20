import { useMemo, useState } from 'react'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { EMOJI_CATEGORIES, EMOJI_CATEGORY_ENTRIES } from './emoji-category-data'

const GRID_MAX_HEIGHT_PX = 280

/** Emoji picker with Unicode category tabs; search spans every category. Called by NativeChatMarkdownEmojiButton. */
export function NativeChatMarkdownEmojiPanel({
  onPick
}: {
  onPick: (emoji: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState(0)
  const typed = query.trim()
  const needle = typed.toLowerCase()

  const visible = useMemo(
    () =>
      needle
        ? // A pasted glyph matches its own entry; names and shortcodes match case-insensitively.
          EMOJI_CATEGORY_ENTRIES.filter(
            ([emoji, , , search]) => emoji === typed || search.includes(needle)
          )
        : EMOJI_CATEGORY_ENTRIES.filter(([, index]) => index === category),
    [needle, typed, category]
  )

  return (
    <div className="w-72">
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
        <Tabs
          className="mb-1"
          value={String(category)}
          onValueChange={(value) => setCategory(Number(value))}
        >
          <TabsList variant="line" size="sm" className="h-auto w-full flex-wrap gap-0.5 p-0">
            {EMOJI_CATEGORIES.map((item, index) => (
              <TabsTrigger
                key={item.label}
                value={String(index)}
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
        {needle ? 'Search results' : EMOJI_CATEGORIES[category]?.label}
      </div>
      <div
        className="grid grid-cols-8 gap-0.5 overflow-y-auto"
        style={{ maxHeight: GRID_MAX_HEIGHT_PX }}
      >
        {visible.map(([emoji, , label]) => (
          <button
            key={emoji}
            type="button"
            aria-label={label}
            title={label}
            onClick={() => onPick(emoji)}
            className="flex h-8 w-8 items-center justify-center rounded text-lg hover:bg-accent"
          >
            {emoji}
          </button>
        ))}
        {visible.length === 0 && (
          <div className="col-span-8 py-6 text-center text-sm text-muted-foreground">
            No emoji found
          </div>
        )}
      </div>
    </div>
  )
}
