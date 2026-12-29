// Finds the player's own server and client: in what runs now, and in Prism Launcher's instances.
import { $ } from 'bun'
import { readdir, readlink, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { root } from '../mcp/src/config.js'
import { readPins } from '../sources/pins.js'

/** Something the user has to put right. It's shown without a stack. */
export class Problem extends Error {}

/** A folder with GTNH in it. */
export type Game = { dir: string; isServer: boolean; isRunning: boolean }

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  )

/** Compared by inode, since a launcher's sandbox can have the folder under another path. */
const idOf = (path: string) =>
  stat(path).then(
    ({ dev, ino }) => `${dev}:${ino}`,
    () => undefined,
  )

/** The folder with `mods` in it. For a client it can be the launcher's instance, with the game one further in. */
export async function gameFolder(given: string): Promise<string> {
  const dir = resolve(given.trim().replace(/^~(?=\/|$)/, homedir()))
  for (const inner of [dir, join(dir, '.minecraft'), join(dir, 'minecraft')])
    if (await isFolder(join(inner, 'mods'))) return inner
  throw new Problem(`There's no mods folder in ${dir}`)
}

/** The folders that Java programs run in, as Minecraft does in its own. `path` is as the program sees it. */
async function running(): Promise<{ id: string; path: string }[]> {
  const found = async (at: string, path: Promise<string> | string) => {
    const id = await idOf(at)
    return id ? [{ id, path: await path }] : []
  }
  if (process.platform !== 'linux') {
    const text = await $`lsof -a -c java -d cwd -Fn`.quiet().nothrow().text()
    const paths = text.split('\n').filter((line) => line.startsWith('n'))
    return (await Promise.all(paths.map((line) => found(line.slice(1), line.slice(1))))).flat()
  }
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name))
  const all = pids.map(async (pid) => {
    const name = await Bun.file(`/proc/${pid}/comm`)
      .text()
      .catch(() => '')
    const cwd = `/proc/${pid}/cwd`
    return name.trim() === 'java' ? found(cwd, readlink(cwd)).catch(() => []) : []
  })
  return (await Promise.all(all)).flat()
}

/** Whether a Java program runs in `dir`. */
export async function isRunning(dir: string): Promise<boolean> {
  const own = await idOf(dir)
  return (await running()).some(({ id }) => id === own)
}

const FLATPAK = '.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher'

/** Where a Prism Launcher keeps its instances, by the folder with its settings. */
async function instancesOf(dir: string): Promise<string> {
  const settings = await Bun.file(join(dir, 'prismlauncher.cfg'))
    .text()
    .catch(() => '')
  return resolve(dir, /^InstanceDir=(.+)$/m.exec(settings)?.[1]?.trim() ?? 'instances')
}

/** The same, for each way to install it. */
async function prism(home = homedir()): Promise<string[]> {
  const places =
    process.platform === 'darwin'
      ? [join(home, 'Library/Application Support/PrismLauncher')]
      : [
          join(process.env.XDG_DATA_HOME ?? join(home, '.local/share'), 'PrismLauncher'),
          join(home, FLATPAK),
        ]
  return Promise.all(places.map(instancesOf))
}

const inside = async (dir: string) =>
  (await readdir(dir).catch(() => [])).map((name) => join(dir, name))

/** Whether it's a game of Prism's Flatpak, which can't see this project. An instance can be a link to anywhere. */
export async function isSandboxed(game: string, launcher = join(homedir(), FLATPAK)) {
  const own = await idOf(game)
  for (const instance of await inside(await instancesOf(launcher))) {
    const dir = await gameFolder(instance).catch(() => undefined)
    if (dir && (await idOf(dir)) === own) return true
  }
  return false
}

/** The servers and clients of the pack's version that can be found. `places` are folders with instances in them. */
export async function findGames(places?: string[]): Promise<Game[]> {
  const { jars } = await readPins()
  const gregtech = jars.find((pin) => pin.modids?.includes('gregtech'))!.jar
  const live = await running()
  const instances = (await Promise.all((places ?? (await prism())).map(inside))).flat()
  const games = new Map<string, Game>()
  for (const given of [...live.map(({ path }) => path), ...instances]) {
    const dir = await gameFolder(given).catch(() => undefined)
    const id = dir && (await idOf(dir))
    // The playground's own games are in here.
    if (!id || games.has(id) || dir.startsWith(join(root, '.local') + sep)) continue
    if (!(await Bun.file(join(dir, 'mods', gregtech)).exists())) continue
    const isServer = await Bun.file(join(dir, 'server.properties')).exists()
    games.set(id, { dir, isServer, isRunning: live.some((each) => each.id === id) })
  }
  return [...games.values()]
}
