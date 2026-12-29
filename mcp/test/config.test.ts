import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Asking, changeConfig, learn, readConfig } from '../src/config.js'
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
