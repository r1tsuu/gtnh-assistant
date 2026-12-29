// Builds the mod, and formats and lints its Java, with the pinned JDK.
//
//   bun tools/mod.ts build    gives the jar's path
//   bun tools/mod.ts format   Spotless, with palantir-java-format
//   bun tools/mod.ts lint     Error Prone and Checkstyle, and whether it's formatted
import { $ } from 'bun'
import { join } from 'node:path'
import { jdk } from './jdk.js'

const mod = join(import.meta.dir, '..', 'mod')

const gradle = async (...args: string[]) =>
  $`./gradlew ${args} --console=plain --quiet`
    .cwd(mod)
    .env({ ...process.env, JAVA_HOME: await jdk() })

/** The jar, built from what's in `mod/` now. */
export async function buildMod(): Promise<string> {
  await gradle('build', '--no-daemon')
  const version = /^version = '([\d.]+)'/m.exec(await Bun.file(join(mod, 'build.gradle')).text())
  return join(mod, 'build', 'libs', `gtnh-assistant-${version![1]}.jar`)
}

if (import.meta.main) {
  const [what] = process.argv.slice(2)
  if (what === 'build') console.log(await buildMod())
  else if (what === 'format') await gradle('spotlessApply')
  else if (what === 'lint')
    await gradle('spotlessCheck', 'compileJava', 'checkstyleMain', '-Plint', '--continue')
  else throw new Error('Usage: bun tools/mod.ts build|format|lint')
}
