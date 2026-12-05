import { describe, expect, it } from 'vitest'
import {
  MAIN_RELEASE_REPO,
  getReleaseNotesUrlForVersion,
  getReleaseRepoForChannel,
  getVersionChannel,
  hasDedicatedReleaseRepo,
  isReleaseChannel,
  normalizeTagToVersion,
  parseDevBuildStamp
} from './release-channel'

// Fork patch: releases here are tagged v<upstream version>-dm.<n>.
describe('fork release tags', () => {
  it('reads a fork tag as the upstream version the app carries', () => {
    expect(normalizeTagToVersion('v1.4.291-dm.2')).toBe('1.4.291')
    expect(getVersionChannel('v1.4.291-dm.1')).toBe('stable')
  })

  it('links release notes to a fork release that exists', () => {
    const releases = 'https://github.com/dm17ryk/orca/releases'
    expect(getReleaseNotesUrlForVersion('v1.4.291-dm.2')).toBe(`${releases}/tag/v1.4.291-dm.2`)
    expect(getReleaseNotesUrlForVersion('1.4.291')).toBe(`${releases}/tag/v1.4.291-dm.1`)
    expect(getReleaseNotesUrlForVersion(null)).toBe(releases)
  })
})

// The daily channel was retired; installs and settings from that era must degrade to the main release feed.
describe('retired daily release channel', () => {
  const legacyDailyVersion = '1.4.178-daily.202611281200'

  it('rejects a persisted daily override', () => {
    expect(isReleaseChannel('daily')).toBe(false)
    expect(isReleaseChannel('rc')).toBe(true)
  })

  it('routes an installed daily build to the main repo as a prerelease', () => {
    const channel = getVersionChannel(legacyDailyVersion)
    expect(channel).toBe('rc')
    expect(channel && hasDedicatedReleaseRepo(channel)).toBe(false)
    expect(parseDevBuildStamp(legacyDailyVersion)).toBeNull()
    expect(getReleaseRepoForChannel(channel ?? 'stable')).toBe(MAIN_RELEASE_REPO)
  })

  it('still classifies the remaining dev channels', () => {
    expect(getVersionChannel('1.4.178-hourly.202611281200')).toBe('hourly')
    expect(getVersionChannel('v1.4.178-adhoc.20261128120000')).toBe('adhoc')
  })
})
