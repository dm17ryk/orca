import { realpath } from 'node:fs/promises'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { joinClaudeProjectsPath } from '../../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { prepareClaudeLaunchAccount } from './claude-launch-account'

/** Follow the current account selection and pin its environment for this launch. */
export async function resolveClaudeStructuredLaunchHome(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string
): Promise<string> {
  return (await prepareClaudeLaunchAccount(router, env, recordHome)).home
}

/** Where the chat last ran; launches follow the selection, so it can differ from the record's home. */
export function claudeLastLaunchedHome(record: AgentSessionRecord): string | undefined {
  const launched = record.launchedAccount?.accountHome
  return launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined
}

type ClaudeTranscriptPresence = 'present' | 'absent' | 'unknown'

type ClaudeTranscriptLookup = {
  providerSessionId: string
  claudeConfigDir: string
  cwd?: string
  cwdBucketOnly?: boolean
}

async function claudeTranscriptPresence(
  input: ClaudeTranscriptLookup
): Promise<ClaudeTranscriptPresence> {
  try {
    const path = await resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: joinClaudeProjectsPath(input.claudeConfigDir, 'projects'),
      cwd: input.cwd,
      cwdBucketOnly: input.cwdBucketOnly,
      strictErrors: true
    })
    return path !== null ? 'present' : 'absent'
  } catch (error) {
    // An incomplete read is not proof the file is gone. WSL refusals still fail the launch.
    if (error instanceof WslTranscriptFsError) {
      throw error
    }
    return 'unknown'
  }
}

/** Resume while this account still has the transcript. A missing file starts fresh; another account's copy is refused. */
export async function claudeLaunchResumesTranscript(input: {
  router: ClaudeProfileRouter | undefined
  leafUuid: string | null
  /** The chat took over a saved conversation, which has no leaf until its first turn here. */
  adopted?: boolean
  providerSessionId: string
  claudeConfigDir: string
  recordHome: string
  /** The home the chat last ran in, which may hold its transcript or rewind fork. */
  launchedHome?: string
  /** The launch cwd; Claude keeps its transcript in this folder's project bucket. */
  cwd?: string
  /** Claude's --session-id collision check reads only the cwd's bucket, so skip the every-bucket scan. */
  cwdBucketOnly?: boolean
  /** Ephemeral runs write no transcript, so an unreadable folder still starts fresh. */
  ephemeral?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: (lookup: ClaudeTranscriptLookup) => Promise<boolean>
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd } = input
  const hasLeaf = input.leafUuid !== null
  // A chat adopted before its first turn here always resumes: a fresh start would drop its history.
  const adoptedOnly = !hasLeaf && input.adopted === true
  const hasHistory = hasLeaf || adoptedOnly
  if (!input.ephemeral && !router && !input.followDesktopSelection && adoptedOnly) {
    return true
  }
  // Only a search of every bucket proves a saved chat's file is gone.
  const cwdBucketOnly = hasLeaf ? false : input.cwdBucketOnly
  const presence = async (home: string): Promise<ClaudeTranscriptPresence> => {
    const lookup = { providerSessionId, claudeConfigDir: home, cwd, cwdBucketOnly }
    if (!input.hasTranscript) {
      return claudeTranscriptPresence(lookup)
    }
    return (await input.hasTranscript(lookup)) ? 'present' : 'absent'
  }
  const here = await presence(claudeConfigDir)
  if (here === 'present') {
    return true
  }
  if (!hasHistory && !input.followDesktopSelection) {
    return false
  }
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection
      ? chatHomes
      : []
  // Linked accounts share one projects folder; an unresolved one (null) is always searched.
  const resolveProjects = async (home: string): Promise<string | null> =>
    isWslUncPath(home) ? null : realpath(joinClaudeProjectsPath(home, 'projects')).catch(() => null)
  const searched = new Set([await resolveProjects(claudeConfigDir)])
  let unreadable = here === 'unknown'
  for (const home of new Set(otherHomes.filter((home) => home !== claudeConfigDir))) {
    const projects = await resolveProjects(home)
    if (projects !== null && searched.has(projects)) {
      continue
    }
    searched.add(projects)
    const found = await presence(home)
    if (found === 'present') {
      throw new AgentSessionPreSpawnError(
        new Error('claude transcript is not in the selected account'),
        { reason: 'historyInOtherAccount' }
      )
    }
    unreadable ||= found === 'unknown'
  }
  // An unreadable folder may still hold the file; --session-id would collide with it.
  // Ephemeral runs never write one, so an unread folder still starts fresh.
  return !input.ephemeral && (adoptedOnly || (hasLeaf && unreadable))
}
