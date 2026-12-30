// Generated from emojibase-data 18.0.0 (en/data.json, https://github.com/milesj/emojibase).
// Emoji newer than version 17 are left out: the Windows emoji font cannot draw them.
// Regenerate with the generator script in the fork tooling; do not edit by hand.
import emojiEntries from './emoji-category-entries.json'

export type EmojiCategory = { label: string; icon: string }

export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  { label: 'Smileys & Emotion', icon: '😀' },
  { label: 'Hands', icon: '👋' },
  { label: 'People & Body', icon: '🧑' },
  { label: 'Animals & Nature', icon: '🐶' },
  { label: 'Food & Drink', icon: '🍎' },
  { label: 'Travel & Places', icon: '✈️' },
  { label: 'Activities', icon: '⚽' },
  { label: 'Objects', icon: '💡' },
  { label: 'Symbols', icon: '🔣' },
  { label: 'Flags', icon: '🏁' }
]

/** For each category, its [emoji, English name, lowercased search text] in emojibase order. */
export const EMOJI_BY_CATEGORY: readonly (readonly string[][])[] = emojiEntries
