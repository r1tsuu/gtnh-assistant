import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { download, isForHere, mavenPath, pickLibraries, withLines } from './game.js'

test('lines are set, and the others stay', () => {
  expect(withLines('a=1\nlevel-name=World\nlevel-name-x=2\n', { 'level-name': 'Dev', b: '' })).toBe(
    'a=1\nlevel-name-x=2\nlevel-name=Dev\nb=\n',
  )
  expect(withLines('', { guiScale: '2' }, ':')).toBe('guiScale:2\n')
})

test("a library's rules", () => {
  expect(isForHere(undefined)).toBe(true)
  expect(isForHere([{ action: 'allow', os: { name: 'linux' } }], ['linux'])).toBe(true)
  expect(isForHere([{ action: 'allow', os: { name: 'linux-arm64' } }], ['linux'])).toBe(false)
  expect(
    isForHere([{ action: 'allow' }, { action: 'disallow', os: { name: 'linux' } }], ['linux']),
  ).toBe(false)
  expect(
    isForHere([{ action: 'allow' }, { action: 'disallow', os: { name: 'linux' } }], ['osx-arm64']),
  ).toBe(true)
})

test("the newer of two versions, in the older one's place", () => {
  const jar = (name: string) => ({ name, downloads: { artifact: { url: '', sha1: '' } } })
  const natives = { name: 'net.java.jinput:jinput-platform:2.0.5', downloads: { classifiers: {} } }
  const local = { name: 'a:patches:1.0:early', 'MMC-hint': 'local' }
  const picked = pickLibraries(
    [
      jar('com.google.guava:guava:15.0'),
      jar('a:b:1.0'),
      jar('a:b:1.0:natives'),
      natives,
      local,
      jar('com.google.guava:guava:17.0'),
      jar('a:b:0.9'),
    ],
    ['linux'],
  )
  expect(picked.map((each) => each.name)).toEqual([
    'com.google.guava:guava:17.0',
    'a:b:1.0',
    'a:b:1.0:natives',
    'a:patches:1.0:early',
  ])
})

test("Maven's folders", () => {
  expect(mavenPath('org.lwjgl:lwjgl:3.4.3')).toBe('org/lwjgl/lwjgl/3.4.3/lwjgl-3.4.3.jar')
  expect(mavenPath('com.mojang:minecraft:1.7.10:client')).toBe(
    'com/mojang/minecraft/1.7.10/minecraft-1.7.10-client.jar',
  )
})

test('a download is only kept with the right hash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-game-'))
  let asked = 0
  using served = Bun.serve({ port: 0, fetch: () => (asked++, new Response('a jar')) })
  const sha256 = new Bun.CryptoHasher('sha256').update('a jar').digest('hex')
  const want = { file: 'a.jar', url: served.url.href, sha256 }
  await Bun.write(join(dir, 'a.jar'), 'half of a j')
  expect(await Bun.file(await download(want, join(dir, 'a.jar'))).text()).toBe('a jar')
  await download(want, join(dir, 'a.jar'))
  expect(asked).toBe(1)
  expect(
    download({ file: 'b.zip', sha256, from: 'the forum' }, join(dir, 'b.zip')),
  ).rejects.toThrow('the forum')
})
