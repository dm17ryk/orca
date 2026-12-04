import { createContext, useContext } from 'react'

export type BotItemAnswerSubmissionOwner = {
  /** Captures the active popover open-instance token when a submit begins. */
  captureToken: () => number | null
  /** Notifies that `askId` was accepted for the captured token; no-ops if superseded or closed. */
  onSubmitted: (askId: string, token: number | null) => void
}

export const BotItemAnswerSubmittedContext = createContext<BotItemAnswerSubmissionOwner | null>(
  null
)

export function useBotItemAnswerSubmitted(): BotItemAnswerSubmissionOwner | null {
  return useContext(BotItemAnswerSubmittedContext)
}
