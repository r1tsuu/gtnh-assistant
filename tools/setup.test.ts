import { $ } from 'bun'
import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jdk } from './jdk.js'
import { gameFolder, isRunning, pickPlayer, withChatSetting } from './setup.js'

const temporary = async (use: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-setup-'))
  try {
    await use(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a chat setting is added or replaced, and the rest stays', () => {
  const ports = '# Configuration file\n\nports {\n    I:serverPort=25690\n}\n'
  const added = withChatSetting(ports, 'folder', '/a $& b')
  expect(added).toBe(`${ports}\nchat {\n    S:folder=/a $& b\n}\n`)
  expect(withChatSetting(added, 'folder', '/c')).toBe(`${ports}\nchat {\n    S:folder=/c\n}\n`)
  expect(withChatSetting('', 'server', '/s')).toBe('chat {\n    S:server=/s\n}\n')
  // As the mod writes it on its first start.
  const fresh =
    "chat {\n    # The server's folder [default: ]\n    S:server=\n}\n\n\nports {\n    I:clientPort=1\n}\n"
  expect(withChatSetting(fresh, 'server', '/s')).toBe(fresh.replace('S:server=', 'S:server=/s'))
  expect(withChatSetting('chat {\n    S:other=x\n}\n', 'server', '/s')).toBe(
    'chat {\n    S:server=/s\n    S:other=x\n}\n',
  )
})

test('the player is the only one, or the one named', () => {
  const [a, b] = [
    { name: 'Ann', uuid: '1' },
    { name: 'Bob', uuid: '2' },
  ]
  expect(pickPlayer([])).toBeUndefined()
  expect(pickPlayer([a])).toEqual(a)
  expect(pickPlayer([a, b], 'bob')).toEqual(b)
  expect(() => pickPlayer([a, b])).toThrow('Ann, Bob')
  expect(() => pickPlayer([a], 'Cat')).toThrow("Cat hasn't joined")
})

test("a launcher's instance folder leads to the game's", () =>
  temporary(async (dir) => {
    await mkdir(join(dir, '.minecraft', 'mods'), { recursive: true })
    expect(await gameFolder(dir)).toBe(join(dir, '.minecraft'))
    expect(await gameFolder(join(dir, '.minecraft'))).toBe(join(dir, '.minecraft'))
    expect(gameFolder(join(dir, 'nowhere'))).rejects.toThrow('no mods folder')
    expect(await isRunning(dir)).toBe(false)
  }))

test('the JDK is unpacked once, and a wrong download is refused', () =>
  temporary(async (dir) => {
    // Laid out like a Mac's bundle.
    await Bun.write(join(dir, 'jdk-1', 'Contents', 'Home', 'bin', 'java'), 'java')
    await $`tar -czf jdk.tar.gz jdk-1`.cwd(dir).quiet()
    const archive = await Bun.file(join(dir, 'jdk.tar.gz')).bytes()
    let requests = 0
    using site = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => (requests++, new Response(archive)),
    })
    const pin = {
      url: site.url.href,
      sha256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
      folder: 'jdk-1',
    }
    const jdks = join(dir, 'jdks')
    await expect(jdk({ ...pin, sha256: '0' }, jdks)).rejects.toThrow("isn't the pinned")
    expect(await jdk(pin, jdks)).toBe(join(jdks, 'jdk-1'))
    expect(await jdk(pin, jdks)).toBe(join(jdks, 'jdk-1'))
    expect(requests).toBe(2)
    expect(await Bun.file(join(jdks, 'jdk-1', 'bin', 'java')).text()).toBe('java')
    expect(await readdir(jdks)).toEqual(['jdk-1'])
  }))
