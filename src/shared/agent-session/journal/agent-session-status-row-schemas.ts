import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AgentJournalHarnessSwitchSchema = lazyZodSchema(() =>
  z.object({
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    toModel: z.string().min(1).optional()
  })
)

/** A compaction row's reported sizes: malformed ones are dropped, never the row. */
export const AgentJournalCompactionTokensSchema = lazyZodSchema(() =>
  z
    .object({
      tokensBefore: z.number().int().positive().optional(),
      tokensAfter: z.number().int().positive().optional()
    })
    .optional()
    .catch(undefined)
)
