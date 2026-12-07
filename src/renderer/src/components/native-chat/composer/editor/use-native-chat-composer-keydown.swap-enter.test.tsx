// @vitest-environment happy-dom

import React, { useRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { useAppStore } from '@/store'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { MarkdownTextEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function swapKeys(): void {
  const { settings } = useAppStore.getState()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test sets one setting on whatever settings the store starts with.
  useAppStore.setState({ settings: { ...settings, nativeChatComposerSwapEnter: true } as never })
}

type Calls = {
  send: Mock<(intent?: unknown) => void>
  mention: Mock<(path: string) => void>
  steer: Mock<() => boolean>
  /** The Shift each key the `@` list saw carried; the list never takes the key here. */
  listShift: boolean[]
  edits: MarkdownTextEdit[]
}

const MENTION: ComposerAutocomplete = { mode: 'mention', query: 'a', triggerKey: '@a' }

function Composer(props: {
  draft: string
  calls: Calls
  autocomplete: ComposerAutocomplete
  loading: boolean
}): React.JSX.Element {
  const { draft, calls, autocomplete, loading } = props
  // The caret at the draft's end, where a list line's continuation applies.
  const inputRef = useRef<NativeChatComposerInput | null>({
    value: draft,
    selectionStart: draft.length,
    selectionEnd: draft.length,
    disabled: false,
    focus: () => {},
    select: () => {},
    setSelectionRange: () => {},
    applyTextEdit: (edit) => {
      calls.edits.push(edit)
      return true
    }
  })
  const onKeyDown = useNativeChatComposerKeyDown({
    inputRef,
    autocomplete,
    mentionFiles: { files: loading ? [] : ['a.ts'], loading, failed: false },
    completeMention: calls.mention,
    mentionKey: (_event, _active, shift) => {
      calls.listShift.push(shift)
      return false
    },
    steerHead: calls.steer,
    activeSuggestion: 0,
    draft,
    isComposing: () => false,
    completePickerItem: () => {},
    dispatchPickerCommand: () => {},
    dismissPicker: () => {},
    interrupt: undefined,
    send: calls.send,
    setActiveSuggestion: () => {},
    setDraft: () => {},
    setCaret: () => {}
  })
  return <textarea aria-label="Message" onKeyDown={onKeyDown} />
}

function setup(
  draft: string,
  autocomplete: ComposerAutocomplete = { mode: 'none' },
  loading = false
): Calls {
  const calls: Calls = {
    send: vi.fn<(intent?: unknown) => void>(),
    mention: vi.fn<(path: string) => void>(),
    steer: vi.fn<() => boolean>(() => true),
    listShift: [],
    edits: []
  }
  render(<Composer draft={draft} calls={calls} autocomplete={autocomplete} loading={loading} />)
  return calls
}

function press(init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
    ...init
  })
  act(() => {
    screen.getByRole('textbox', { name: 'Message' }).dispatchEvent(event)
  })
  return event
}

it('sends on Enter and leaves Shift+Enter to the editor by default', () => {
  const calls = setup('hello')
  press()
  expect(calls.send).toHaveBeenCalledTimes(1)
  expect(press({ shiftKey: true }).defaultPrevented).toBe(false)
  expect(calls.send).toHaveBeenCalledTimes(1)
})

it('leaves Enter to the editor and sends on Shift+Enter when the keys are swapped', () => {
  swapKeys()
  const calls = setup('hello')
  expect(press().defaultPrevented).toBe(false)
  expect(calls.send).not.toHaveBeenCalled()
  expect(press({ shiftKey: true }).defaultPrevented).toBe(true)
  expect(calls.send).toHaveBeenCalledTimes(1)
  expect(calls.send).toHaveBeenCalledWith()
})

it('continues a list on a swapped Enter as Shift+Enter does by default', () => {
  const byDefault = setup('- a')
  press({ shiftKey: true })
  cleanup()
  swapKeys()
  const swapped = setup('- a')
  press()
  expect(byDefault.edits).toHaveLength(1)
  expect(swapped.edits).toEqual(byDefault.edits)
  expect(swapped.send).not.toHaveBeenCalled()
})

it('keeps the Cmd/Ctrl+Enter send when the keys are swapped', () => {
  swapKeys()
  const calls = setup('hello')
  press({ ctrlKey: true, metaKey: true })
  expect(calls.send).toHaveBeenCalledWith({ alternate: true })
})

it('still picks from an open picker on Enter when the keys are swapped', () => {
  swapKeys()
  const calls = setup('@a', MENTION)
  press()
  expect(calls.mention).toHaveBeenCalledWith('a.ts')
  expect(calls.send).not.toHaveBeenCalled()
})

it('picks on the swapped Shift+Enter send instead of sending a half-typed mention', () => {
  swapKeys()
  const open = setup('@a', MENTION)
  press({ shiftKey: true })
  cleanup()
  const loading = setup('@a', MENTION, true)
  const early = press({ shiftKey: true })
  expect(open.mention).toHaveBeenCalledWith('a.ts')
  expect(open.send).not.toHaveBeenCalled()
  expect(early.defaultPrevented).toBe(true)
  expect(loading.send).not.toHaveBeenCalled()
})

it('hands the @ list the swapped Shift+Enter as the Enter that picks', () => {
  swapKeys()
  const calls = setup('@a', MENTION)
  press({ shiftKey: true })
  press()
  expect(calls.listShift).toEqual([false, false])
})

it('steers on Cmd/Ctrl+Shift+Enter over an open picker when the keys are swapped', () => {
  swapKeys()
  const calls = setup('@a', MENTION)
  const event = press({ shiftKey: true, ctrlKey: true, metaKey: true })
  expect(calls.listShift).toEqual([true])
  expect(calls.mention).not.toHaveBeenCalled()
  expect(calls.steer).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(true)
})
