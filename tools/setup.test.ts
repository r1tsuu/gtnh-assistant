import { $ } from 'bun'
import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPins } from '../sources/pins.js'
import { findGames, gameFolder, isRunning, isSandboxed } from './games.js'
import { jdk } from './jdk.js'
import { modJar } from './mod.js'
import { clearly, installer, withChatSetting } from './setup.js'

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

test('games are found in a launcher, and the pack has to be the right version', () =>
  temporary(async (dir) => {
    const { jars } = await readPins()
    const { jar } = jars.find((pin) => pin.modids?.includes('gregtech'))!
    await Bun.write(join(dir, 'GTNH', '.minecraft', 'mods', jar), '')
    await Bun.write(join(dir, 'old GTNH', '.minecraft', 'mods', 'gregtech-5.09.51.jar'), '')
    await Bun.write(join(dir, 'other', 'minecraft', 'mods', 'jei.jar'), '')
    await Bun.write(join(dir, 'server', 'mods', jar), '')
    await Bun.write(join(dir, 'server', 'server.properties'), '')
    await symlink(join(dir, 'GTNH'), join(dir, 'the same GTNH'))
    // Whatever runs on this computer isn't in here.
    const found = (await findGames([dir, join(dir, 'nowhere')])).filter((game) =>
      game.dir.startsWith(dir),
    )
    expect(found.map(({ isServer, isRunning }) => ({ isServer, isRunning }))).toEqual(
      expect.arrayContaining([
        { isServer: false, isRunning: false },
        { isServer: true, isRunning: false },
      ]),
    )
    expect(found).toHaveLength(2)
  }))

test("a game of the launcher's Flatpak is known, also behind a link", () =>
  temporary(async (dir) => {
    const [launcher, linked, other] = ['launcher', 'linked', 'other'].map((name) => join(dir, name))
    for (const game of [linked!, other!, join(launcher!, 'instances', 'own')])
      await mkdir(join(game, '.minecraft', 'mods'), { recursive: true })
    await symlink(linked!, join(launcher!, 'instances', 'linked'))
    const boxed = (game: string) => isSandboxed(join(game, '.minecraft'), launcher)
    expect(await boxed(linked!)).toBe(true)
    expect(await boxed(join(launcher!, 'instances', 'own'))).toBe(true)
    expect(await boxed(other!)).toBe(false)
    expect(await isSandboxed(other!, join(dir, 'nowhere'))).toBe(false)
  }))

test('one that runs is the one, and otherwise the only one', () => {
  const game = (dir: string, isRunning = false) => ({ dir, isServer: false, isRunning })
  expect(clearly([])).toBeUndefined()
  expect(clearly([game('a')])?.dir).toBe('a')
  expect(clearly([game('a'), game('b')])).toBeUndefined()
  expect(clearly([game('a'), game('b', true)])?.dir).toBe('b')
  expect(clearly([game('a', true), game('b', true)])).toBeUndefined()
})

test('the jar replaces an older one, and nothing is done when it is there', () =>
  temporary(async (dir) => {
    const [game, jar] = [join(dir, 'game'), join(dir, 'gtnh-assistant-1a2b3c4.jar')]
    await Bun.write(jar, 'new')
    await Bun.write(join(game, 'mods', 'gtnh-assistant-0.1.0.jar'), 'old')
    for (const version of ['0.1.0-alpha.1', '0.1.0-alpha.1-main.3+81838df123-dirty', 'da0a962'])
      await Bun.write(join(game, 'mods', `gtnh-assistant-${version}.jar`), 'old too')
    await Bun.write(join(game, 'mods', 'gtnh-assistant-addon-1.jar'), 'not ours')
    const change = (text: string) => withChatSetting(text, 'folder', '/here')
    await (await installer(game, jar, change))!()
    expect((await readdir(join(game, 'mods'))).sort()).toEqual([
      'gtnh-assistant-1a2b3c4.jar',
      'gtnh-assistant-addon-1.jar',
    ])
    expect(await Bun.file(join(game, 'mods', 'gtnh-assistant-1a2b3c4.jar')).text()).toBe('new')
    expect(await Bun.file(join(game, 'config', 'gtnhassistant.cfg')).text()).toContain(
      'S:folder=/here',
    )
    expect(await installer(game, jar, change)).toBeUndefined()
    // The same mod under a name that doesn't say its version.
    await rename(
      join(game, 'mods', 'gtnh-assistant-1a2b3c4.jar'),
      join(game, 'mods', 'gtnh-assistant.jar'),
    )
    await (await installer(game, jar, change))!()
    expect(await readdir(join(game, 'mods'))).not.toContain('gtnh-assistant.jar')
    expect(
      await installer(game, jar, (text) => withChatSetting(text, 'folder', '/there')),
    ).toBeDefined()
  }))

test('the built mod for this checkout is downloaded once', () =>
  temporary(async (dir) => {
    const asked: string[] = []
    using site = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: ({ url }) => (asked.push(new URL(url).pathname), new Response('a jar')),
    })
    const release = async () => '0.1.0'
    const jar = await modJar(site.url.origin, dir, release)
    expect(jar).toBe(join(dir, 'gtnh-assistant-0.1.0.jar'))
    expect(await modJar(site.url.origin, dir, release)).toBe(jar)
    expect(asked).toEqual(['/0.1.0/gtnh-assistant-0.1.0.jar'])
    expect(await Bun.file(jar).text()).toBe('a jar')
  }))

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
