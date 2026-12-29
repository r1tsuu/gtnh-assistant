// Gets the mod: downloaded, or built with the pinned JDK. Formats and lints its Java too.
//
//   bun tools/mod.ts build    gives the jar's path
//   bun tools/mod.ts format   Spotless, with palantir-java-format
//   bun tools/mod.ts version  what a release of it is called
//   bun tools/mod.ts lint     Error Prone and Checkstyle, and whether it's formatted
import { $ } from 'bun'
import { rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { version } from '../mcp/src/config.js'
import { jdk } from './jdk.js'

const mod = join(import.meta.dir, '..', 'mod')

const gradle = async (...args: string[]) =>
  $`./gradlew ${args} --console=plain --quiet`
    .cwd(mod)
    .env({ ...process.env, JAVA_HOME: await jdk() })

/** `.github/workflows/mod.yml` puts a jar in each release that's named after git's hash of `mod/`. */
const released = () => `https://github.com/r1tsuu/gtnh-assistant/releases/download/v${version()}`

/** Where Gradle puts the jar. */
export const built = () => join(mod, 'build', 'libs', `gtnh-assistant-${version()}.jar`)

/** What it's called in a `mods` folder. */
export const NAME = 'gtnh-assistant.jar'

/** That, or with a version. */
export const OUR_JAR = /^gtnh-assistant(-\d[\w.-]*)?\.jar$/

/** Git's hash of `mod/`, or nothing when it has changes or this isn't a checkout. */
async function treeOf(): Promise<string | undefined> {
  const git = (...args: string[]) => $`git ${args}`.cwd(mod).quiet().nothrow()
  const [tree, changes] = [
    await git('rev-parse', 'HEAD:./'),
    await git('status', '--porcelain', '.'),
  ]
  if (tree.exitCode || changes.exitCode || changes.stdout.length) return undefined
  return tree.stdout.toString().trim()
}

/** The jar for this checkout's `mod/`: the one GitHub built from the same files, or else one built here. */
export async function modJar(
  from = released(),
  kept = join(mod, '..', '.local', 'jars'),
  hash = treeOf,
): Promise<string> {
  const tree = await hash()
  if (tree) {
    const jar = join(kept, `gtnh-assistant-${tree}.jar`)
    if (await Bun.file(jar).exists()) return jar
    const response = await fetch(`${from}/${basename(jar)}`).catch(() => undefined)
    if (response?.ok) {
      const part = `${jar}.part`
      await Bun.write(part, await response.bytes())
      await rename(part, jar)
      return jar
    }
  }
  console.log(
    "There's no built mod to download for this version, so it's built here. That takes a few minutes the first time",
  )
  return buildMod()
}

/** The jar, built from what's in `mod/` now. */
export async function buildMod(): Promise<string> {
  await gradle('build', '--no-daemon')
  return built()
}

if (import.meta.main) {
  const [what] = process.argv.slice(2)
  if (what === 'build') console.log(await buildMod())
  else if (what === 'version') console.log(version())
  else if (what === 'format') await gradle('spotlessApply')
  else if (what === 'lint')
    await gradle('spotlessCheck', 'compileJava', 'checkstyleMain', '-Plint', '--continue')
  else throw new Error('Usage: bun tools/mod.ts build|format|lint|version')
}
