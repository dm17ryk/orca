import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.4.326' } }))

import { publishedForkTag } from './updater-fork-release-tag'

const entry = (tag: string, version: string) => ({ tag, version, releasedAt: null })

it('asks for the newest fork build of a plain stable version', async () => {
  const feed = async () => [
    entry('v1.4.327-dm.2', '1.4.327'),
    entry('v1.4.327-dm.10', '1.4.327'),
    entry('v1.4.326-dm.11', '1.4.326')
  ]
  expect(await publishedForkTag('v1.4.327', undefined, feed)).toBe('v1.4.327-dm.10')
  expect(await publishedForkTag(' 1.4.326 ', undefined, feed)).toBe('v1.4.326-dm.11')
})

it('falls back to the first build when the feed has no answer', async () => {
  expect(await publishedForkTag('v1.4.320', undefined, async () => [])).toBe('v1.4.320-dm.1')
  expect(await publishedForkTag('v1.4.320', undefined, async () => null)).toBe('v1.4.320-dm.1')
})

it('leaves fork tags, prereleases and junk alone without asking the feed', async () => {
  const feed = vi.fn(async () => [])
  for (const tag of ['v1.4.327-dm.3', 'v1.4.327-rc.1', 'nonsense']) {
    expect(await publishedForkTag(tag, undefined, feed)).toBe(tag)
  }
  expect(feed).not.toHaveBeenCalled()
})
