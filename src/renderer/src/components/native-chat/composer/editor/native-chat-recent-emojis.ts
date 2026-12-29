// Emojis picked in any chat's composer, newest first. Read from storage each time, so a pick made in
// another window is never overwritten by an older list held here.
const STORAGE_KEY = 'orca.nativeChat.recentEmojis'
/** Four rows of the picker's grid. */
const LIMIT = 36

export function readNativeChatRecentEmojis(): readonly string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    return Array.isArray(saved)
      ? saved.filter((emoji): emoji is string => typeof emoji === 'string').slice(0, LIMIT)
      : []
  } catch {
    return []
  }
}

export function recordNativeChatRecentEmoji(emoji: string): void {
  const others = readNativeChatRecentEmojis().filter((entry) => entry !== emoji)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([emoji, ...others].slice(0, LIMIT)))
  } catch {
    // Storage full or blocked: the emoji is still inserted, only not remembered.
  }
}
