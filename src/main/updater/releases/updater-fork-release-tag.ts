import {
  FORK_BUILD_SUFFIX,
  getVersionChannel,
  normalizeTagToVersion
} from '#shared/updater/release-channel'
import { fetchReleaseFeedTags } from './updater-release-feed-fetch'

const buildNumber = (tag: string): number => Number(tag.slice(tag.lastIndexOf('.') + 1))

/**
 * Fork patch: a server is asked for a plain upstream version, but the fork publishes only
 * v<version>-dm.<n>. Returns its newest build in the release feed, or the first one, which every
 * published version has, when the feed doesn't list it. Any other tag is returned as it is.
 */
export async function publishedForkTag(
  requestedTag: string,
  signal?: AbortSignal,
  fetchTags: typeof fetchReleaseFeedTags = fetchReleaseFeedTags
): Promise<string> {
  const tag = requestedTag.trim()
  if (FORK_BUILD_SUFFIX.test(tag) || getVersionChannel(tag) !== 'stable') {
    return tag
  }
  const version = normalizeTagToVersion(tag)
  const builds = ((await fetchTags(signal)) ?? [])
    .filter((entry) => entry.version === version && FORK_BUILD_SUFFIX.test(entry.tag))
    .map((entry) => entry.tag)
    .sort((left, right) => buildNumber(right) - buildNumber(left))
  return builds[0] ?? `v${version}-dm.1`
}
