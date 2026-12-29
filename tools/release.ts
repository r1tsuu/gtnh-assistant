// Makes a release: builds the jar, and puts it on GitHub with a tag and the version's part of CHANGELOG.md.
// The Mod action runs this too.
//
//   bun run release 0.1.0-alpha.3
import { $ } from 'bun'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { buildMod } from './mod.js'

const root = join(import.meta.dir, '..')

export const VERSION = /^\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/

/** What CHANGELOG.md has under a version, or nothing. */
export function changesIn(changelog: string, version: string): string {
  const lines = changelog.split(/\r?\n/)
  const from = lines.indexOf(`## ${version}`)
  if (from < 0) return ''
  const to = lines.findIndex((line, i) => i > from && line.startsWith('## '))
  return lines
    .slice(from + 1, to < 0 ? undefined : to)
    .join('\n')
    .trim()
}

/** The text of the release. The first one has nothing to update from. */
export function notes(changes: string, last?: string, commits = ''): string {
  if (!last) return `${changes}\n`
  return `${changes}

**To update:** delete the old jar from \`mods\` and put this one there. Your settings stay.

<details><summary>Every commit since ${last}</summary>

${commits.trim()}

</details>
`
}

const git = async (...args: string[]) => (await $`git ${args}`.cwd(root).quiet()).text().trim()
const works = async (...args: string[]) =>
  !(await $`git ${args}`.cwd(root).quiet().nothrow()).exitCode

/** Why this can't be released now, or its changes. */
async function changesToRelease(version: string): Promise<string> {
  if (!VERSION.test(version)) throw new Error('The version has to look like 0.1.0 or 0.1.0-alpha.2')
  await git('fetch', '--quiet', '--tags', 'origin', 'main')
  if (await works('rev-parse', '-q', '--verify', `refs/tags/${version}`))
    throw new Error(`${version} is already out`)
  const changed = await git('status', '--porcelain')
  if (changed) throw new Error(`Commit these first, or they'd end up in the jar:\n${changed}`)
  if (!(await works('merge-base', '--is-ancestor', 'HEAD', 'origin/main')))
    throw new Error("This commit isn't on GitHub's main. Push it first")
  const changes = changesIn(await Bun.file(join(root, 'CHANGELOG.md')).text(), version)
  if (!changes)
    throw new Error(`CHANGELOG.md has nothing under ## ${version}. Write what's new there first`)
  return changes
}

async function release(version: string) {
  const changes = await changesToRelease(version)
  const commit = await git('rev-parse', 'HEAD')
  const last = (await works('describe', '--tags', '--abbrev=0'))
    ? await git('describe', '--tags', '--abbrev=0')
    : undefined
  const commits = last ? await git('log', '--no-merges', '--format=- %s', `${last}..${commit}`) : ''

  const jar = join(root, 'mod', 'build', 'libs', `gtnh-assistant-${version}.jar`)
  // An older one could be from other code.
  await rm(jar, { force: true })
  console.log(`Building ${version}`)
  // GTNH's Gradle plugin takes this one over git's.
  process.env.VERSION = version
  await buildMod()
  if (!(await Bun.file(jar).exists())) throw new Error(`The build didn't make ${jar}`)

  const text = new Response(notes(changes, last, commits))
  await $`gh release create ${version} ${jar} --target ${commit} --title ${version} --notes-file - --latest < ${text}`.cwd(
    root,
  )
  // The tag is made on GitHub, and `bun run setup` looks for it here.
  await git('fetch', '--quiet', '--tags', 'origin')
}

if (import.meta.main) {
  const [version, ...rest] = process.argv.slice(2)
  try {
    if (!version || rest.length) throw new Error('Usage: bun run release 0.1.0-alpha.3')
    await release(version)
  } catch (error) {
    const { message, stderr } = error as Error & { stderr?: Buffer }
    console.error([message, stderr?.toString().trim()].filter(Boolean).join('\n'))
    process.exit(1)
  }
}
