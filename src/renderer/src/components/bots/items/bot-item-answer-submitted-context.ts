import { createContext, useContext } from 'react'

export const BotItemAnswerSubmittedContext = createContext<((askId: string) => void) | null>(null)

export function useBotItemAnswerSubmitted(): ((askId: string) => void) | null {
  return useContext(BotItemAnswerSubmittedContext)
}
