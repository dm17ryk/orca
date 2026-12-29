import { describe, expect, it } from 'vitest'
import {
  getReleaseNotesUrlForVersion,
  getVersionChannel,
  normalizeTagToVersion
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
