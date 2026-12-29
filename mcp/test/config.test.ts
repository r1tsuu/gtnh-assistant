import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Asking, changeConfig, learn, readConfig } from '../src/config.js'
import { mapFolder } from '../src/map.js'
import { type Place, suggestBases } from '../src/world.js'

const temporary = async (use: (file: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'gtnh-config-'))
  try {
    await use(join(dir, 'config.json'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const ann = { name: 'Ann', uuid: '12bf0c29-e1bd-4903-9490-6e2ff9e38244' }
const game: Asking = {
  server: { dir: '/games/server', port: 25590 },
  client: { dir: '/games/client/.minecraft', port: 25591 },
  player: ann,
}

test('the config fills itself in from the first question', () =>
  temporary(async (file) => {
    await learn(game, file)
    const config = await readConfig(file)
    expect(config).toMatchObject({ ...game, bases: [], world: '/games/server/world' })
    // What's set by hand stays, and so does what a question from the menu doesn't say.
    await changeConfig((kept) => {
      kept.wiki = false
      kept.bases = [{ name: 'main', center: [1, 2] }]
    }, file)
    await learn({ server: { dir: '/games/other', port: 25590 } }, file)
    expect(await Bun.file(file).json()).toEqual({
      ...game,
      server: { dir: '/games/other', port: 25590 },
      wiki: false,
      bases: [{ name: 'main', center: [1, 2] }],
    })
  }))

test('a config that already says it is left as it is', () =>
  temporary(async (file) => {
    const written =
      '{"server":{"dir":"~/server"},"client":{"dir":"~/client"},"player":{"name":"Ann","uuid":"12bf0c29-e1bd-4903-9490-6e2ff9e38244"}}'
    await Bun.write(file, written)
    const at = (dir: string, port: number) => ({ dir: join(homedir(), dir), port })
    const same = { server: at('server', 25590), client: at('client', 25591), player: ann }
    await learn(same, file)
    expect(await Bun.file(file).text()).toBe(written)
    await learn({ ...same, player: { ...ann, name: 'Bob' } }, file)
    expect(await Bun.file(file).json()).toMatchObject({
      server: { dir: '~/server' },
      player: { name: 'Bob' },
    })
  }))

test('singleplayer worlds each have their own bases and map', () =>
  temporary(async (file) => {
    const dir = join(file, '..', '.minecraft')
    const world = (name: string) => join(dir, 'saves', name)
    for (const [name, opened] of [
      ['Old', 1000],
      ['New', 2000],
    ] as const) {
      await Bun.write(join(world(name), 'session.lock'), '')
      await utimes(join(world(name), 'session.lock'), opened, opened)
    }
    // A folder that isn't a world.
    await mkdir(world('NEI'))
    const half = { dir, port: 25590 }
    const asking = { server: half, client: { ...half, port: 25591 }, player: ann }

    // The one that was opened last needs no line in the config.
    await learn({ ...asking, world: world('New') }, file)
    expect(await Bun.file(file).json()).toEqual(asking)
    expect((await readConfig(file)).world).toBe(world('New'))
    const at = { center: [1, 2] as [number, number] }
    await changeConfig((config) => {
      config.bases = [
        { name: 'main', ...at, world: 'New' },
        { name: 'main', ...at, world: 'Old' },
        { name: 'on the server', ...at },
      ]
    }, file)
    const bases = async () =>
      (await readConfig(file)).bases.map(({ name, world }) => `${name}, ${world}`)
    expect(await bases()).toEqual(['main, New'])

    await learn({ ...asking, world: world('Old') }, file)
    expect((await readConfig(file)).world).toBe(world('Old'))
    expect(await bases()).toEqual(['main, Old'])
    await learn({ ...asking, world: world('New') }, file)
    expect(await Bun.file(file).json()).not.toHaveProperty('world')

    // The same config for a server.
    const server = join(file, '..', 'server')
    await Bun.write(join(server, 'server.properties'), 'level-name=World\n')
    const onServer = { ...asking, server: { ...half, dir: server }, world: join(server, 'World') }
    await learn(onServer, file)
    expect((await readConfig(file)).world).toBe(join(server, 'World'))
    expect(await bases()).toEqual(['on the server, undefined'])

    expect(mapFolder(dir, dir, world('New'))).rejects.toThrow('no map of this world yet')
    const map = join(dir, 'journeymap/data/sp/New')
    await Bun.write(join(map, 'DIM0/day/0,0.png'), '')
    expect(await mapFolder(dir, dir, world('New'))).toBe(map)
  }))

test('a base is as wide as what stands in it', () => {
  const place = (x: number, z: number): Place => ({
    dimension: 0,
    position: [x, 64, z],
    block: 'BaseMetaTileEntity',
    items: [],
    live: false,
  })
  const row = Array.from({ length: 7 }, (_, i) => place(i * 30, 0))
  expect(suggestBases([...row, place(5000, 5000)])).toEqual([
    { dimension: 0, center: [90, 0], radius: 98, blocks: 7 },
    { dimension: 0, center: [5000, 5000], radius: 40, blocks: 1 },
  ])
})
