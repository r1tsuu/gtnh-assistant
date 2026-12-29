import { expect, test } from 'bun:test'
import { archive } from './fetch.js'

test('a commit can be downloaded without git', () => {
  expect(archive({ repo: 'https://github.com/GTNewHorizons/GT5-Unofficial', commit: 'abc' })).toBe(
    'https://github.com/GTNewHorizons/GT5-Unofficial/archive/abc.tar.gz',
  )
  expect(archive({ repo: 'https://gitlab.com/CDAGaming/UniLib', commit: 'abc' })).toBe(
    'https://gitlab.com/CDAGaming/UniLib/-/archive/abc/abc.tar.gz',
  )
})
