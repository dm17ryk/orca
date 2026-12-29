import { expect, it } from 'vitest'
import { nativeChatSendShortcut } from './native-chat-send-shortcut'

it("reads the fork's earlier Enter swap as Shift+Enter to send", () => {
  expect(nativeChatSendShortcut({ nativeChatComposerSwapEnter: true })).toBe('shift-enter')
  expect(nativeChatSendShortcut({ nativeChatComposerSwapEnter: false })).toBe('enter')
})

it('lets a chosen shortcut win over the earlier swap', () => {
  const settings = { nativeChatComposerSwapEnter: true, nativeChatSendShortcut: 'enter' }
  expect(nativeChatSendShortcut(settings)).toBe('enter')
})
