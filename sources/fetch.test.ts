import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archive, toFetch } from './fetch.js'
import { readPins } from './pins.js'

test('a commit can be downloaded without git', () => {
  expect(archive({ repo: 'https://github.com/GTNewHorizons/GT5-Unofficial', commit: 'abc' })).toBe(
    'https://github.com/GTNewHorizons/GT5-Unofficial/archive/abc.tar.gz',
  )
  expect(archive({ repo: 'https://gitlab.com/CDAGaming/UniLib', commit: 'abc' })).toBe(
    'https://gitlab.com/CDAGaming/UniLib/-/archive/abc/abc.tar.gz',
  )
})

test('what is missing or out of date still has to be fetched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-sources-'))
  try {
    const { all, missing } = await toFetch(dir)
    expect(missing).toBe(all)
    const pin = (await readPins()).jars.find(({ kind }) => kind === 'git')!
    const commit = join(dir, 'git', pin.folder!, '.commit')
    await Bun.write(commit, pin.commit!)
    expect(await toFetch(dir)).toEqual({ all, missing: all - 1 })
    await Bun.write(commit, 'an older one')
    expect(await toFetch(dir)).toEqual({ all, missing: all })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
