// Setup runs this too. Fetches what sources.toml pins into `.sources/`: checkouts in `git/`, decompiled Java in `decompiled/`.
//
//   bun run sources:fetch                       fetch and decompile what's missing
//   bun run sources:fetch --from <mods folder>  take jars from there, and only download the packs for the rest
//   bun run sources:fetch --decompile IC2       decompile that one again
import { $ } from 'bun'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { decompileAll, type Options } from './decompile.js'
import { exists, type Pin, readPins, sourcesDir } from './pins.js'

const head = async (dir: string) =>
  (await exists(join(dir, '.git')))
    ? (await $`git -C ${dir} rev-parse HEAD`.quiet().nothrow()).stdout.toString().trim()
    : ''

async function fetchGit(pin: Pin): Promise<'downloaded' | 'kept'> {
  const dir = join(sourcesDir, 'git', pin.folder!)
  if ((await head(dir)) === pin.commit) return 'kept'
  const part = `${dir}.part`
  await rm(part, { recursive: true, force: true })
  await $`git init -q ${part}`.quiet()
  await $`git -C ${part} remote add origin ${pin.repo}`.quiet()
  await $`git -C ${part} fetch -q --depth 1 origin ${pin.commit}`
    .env({ ...process.env, GIT_TERMINAL_PROMPT: '0' })
    .quiet()
  await $`git -C ${part} checkout -q FETCH_HEAD`.quiet()
  await rm(dir, { recursive: true, force: true })
  await rename(part, dir)
  return 'downloaded'
}

/** Tried again, since one of 230 downloads is easily cut off. */
async function patiently<T>(work: () => Promise<T>, tries = 3): Promise<T> {
  for (let left = tries - 1; ; left--) {
    try {
      return await work()
    } catch (error) {
      if (!left) throw error
      await Bun.sleep(2000 * (tries - left))
    }
  }
}

/** Brings `.sources/` up to date. Gives what failed, and the rest is there. */
export async function fetchSources(options: Options): Promise<string[]> {
  const pins = await readPins()
  await mkdir(join(sourcesDir, 'git'), { recursive: true })
  // Two jars can come from one checkout.
  const queue = [
    ...new Map(
      pins.jars.filter((pin) => pin.kind === 'git').map((pin) => [pin.folder!, pin]),
    ).values(),
  ]
  const counts = { kept: 0, downloaded: 0 }
  const failed: string[] = []
  const work = async () => {
    for (let pin = queue.shift(); pin; pin = queue.shift()) {
      const each = pin
      try {
        counts[await patiently(() => fetchGit(each))]++
        if (counts.downloaded && counts.downloaded % 50 === 0)
          console.log(`${counts.downloaded} downloaded, ${queue.length} to go`)
      } catch (error) {
        failed.push(
          `${pin.jar}: ${error instanceof $.ShellError ? error.stderr.toString().trim() : String(error)}`,
        )
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  console.log(`Checkouts: ${counts.downloaded} downloaded, ${counts.kept} already here`)
  // What decompiles them can fail to download, and then the checkouts are still good.
  return [
    ...failed,
    ...(await decompileAll(pins.jars, options).catch((error) => [
      `Decompiling: ${error instanceof $.ShellError ? error.stderr.toString().trim() : error instanceof Error ? error.message : String(error)}`,
    ])),
  ]
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      from: { type: 'string', multiple: true, default: [] },
      decompile: { type: 'string', multiple: true, default: [] },
    },
  })
  const failed = await fetchSources({ from: values.from, only: values.decompile })
  if (failed.length) {
    console.error(`${failed.length} failed:\n  ${failed.join('\n  ')}`)
    process.exit(1)
  }
}
