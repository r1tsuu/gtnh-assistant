// Gets the mod: downloaded, or built with the pinned JDK. Formats and lints its Java too.
//
//   bun tools/mod.ts build    gives the jar's path
//   bun tools/mod.ts format   Spotless, with palantir-java-format
//   bun tools/mod.ts lint     Error Prone and Checkstyle, and whether it's formatted
import { $ } from 'bun'
import { readdir, rename, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { jdk } from './jdk.js'

const mod = join(import.meta.dir, '..', 'mod')

const gradle = async (...args: string[]) =>
  $`./gradlew ${args} --console=plain --quiet`
    .cwd(mod)
    .env({ ...process.env, JAVA_HOME: await jdk() })

/** What it's called in a `mods` folder. */
export const NAME = 'gtnh-assistant.jar'

/** That, or with a version. Before the first tag, that's only a commit's hash. */
export const OUR_JAR = /^gtnh-assistant(-(\d|[\da-f]{7})[\w.+-]*)?\.jar$/

const RELEASES = 'https://github.com/r1tsuu/gtnh-assistant/releases/download'

/** The last release, when `mod/` is still the same as in there. */
async function releaseOf(): Promise<string | undefined> {
  const git = async (...args: string[]) => {
    const { exitCode, stdout } = await $`git ${args}`.cwd(mod).quiet().nothrow()
    return exitCode ? undefined : stdout.toString().trim()
  }
  const tag = await git('describe', '--tags', '--abbrev=0')
  const [tree, released] = [await git('rev-parse', 'HEAD:./'), await git('rev-parse', `${tag}:./`)]
  const isSame =
    tag && tree && tree === released && (await git('status', '--porcelain', '.')) === ''
  return isSame ? tag : undefined
}

/** The jar for this checkout's `mod/`: the released one when nothing changed since, or else one built here. */
export async function modJar(
  releases = RELEASES,
  kept = join(mod, '..', '.local', 'jars'),
  release = releaseOf,
): Promise<string> {
  const version = await release()
  if (version) {
    const jar = join(kept, `gtnh-assistant-${version}.jar`)
    if (await Bun.file(jar).exists()) return jar
    const response = await fetch(`${releases}/${version}/${basename(jar)}`).catch(() => undefined)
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

/** The jar that `gradlew build` just made. Git has its version, so the ones from before have other names. */
export async function newest(libs = join(mod, 'build', 'libs')): Promise<string> {
  const jars = (await readdir(libs)).filter(
    (name) => OUR_JAR.test(name) && !/-(dev|sources)\.jar$/.test(name),
  )
  const made = await Promise.all(
    jars.map(async (name) => ({ name, at: (await stat(join(libs, name))).mtimeMs })),
  )
  const last = made.sort((a, b) => b.at - a.at)[0]
  if (!last) throw new Error(`There's no jar in ${libs}`)
  return join(libs, last.name)
}

/** The jar, built from what's in `mod/` now. */
export async function buildMod(): Promise<string> {
  await gradle('build', '--no-daemon')
  return newest()
}

if (import.meta.main) {
  const [what] = process.argv.slice(2)
  if (what === 'build') console.log(await buildMod())
  else if (what === 'format') await gradle('spotlessApply')
  else if (what === 'lint')
    await gradle('spotlessCheck', 'compileJava', 'checkstyleMain', '-Plint', '--continue')
  else throw new Error('Usage: bun tools/mod.ts build|format|lint')
}
