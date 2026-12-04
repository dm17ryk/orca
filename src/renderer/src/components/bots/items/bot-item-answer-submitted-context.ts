import { createContext, useContext } from 'react'

export const BotItemAnswerSubmittedContext = createContext<(() => void) | null>(null)

export function useBotItemAnswerSubmitted(): (() => void) | null {
  return useContext(BotItemAnswerSubmittedContext)
}
