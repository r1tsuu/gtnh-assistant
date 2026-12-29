// Makes sources.toml for a pack from the list for an earlier one.
//
//   bun sources/pin.ts --version 2.9.3 --from <its sources.toml> --mods <mods folder> [--mods <another>]
//
// A jar with a known hash keeps its pin. A changed one takes its repository's tag for the new version, and only when
// that release ships a jar of the same name and size.
import { $ } from 'bun'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Pin, pinsFile, readPins, writePins } from './pins.js'

type Jar = { name: string; path: string; sha256: string; size: number }

async function jarsIn(folder: string): Promise<Jar[]> {
  const names = (await readdir(folder, { recursive: true })).filter((name) => name.endsWith('.jar'))
  return Promise.all(
    names.map(async (name) => {
      const path = join(folder, name)
      const bytes = await Bun.file(path).bytes()
      const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
      return { name: name.split('/').at(-1)!, path, sha256, size: bytes.length }
    }),
  )
}

/** A jar's name without its version, to match a mod's old jar with its new one. */
export function stem(jar: string): string {
  return jar
    .replace(/\.jar$/, '')
    .toLowerCase()
    .replace(
      /[-_+]?v?\d[\w.]*(-(gtnh|1\.7\.10|backhand|fairplay|unlimited|pre|beta|snapshot)[\w.]*)*$/i,
      '',
    )
    .replace(/-1\.7\.10$/, '')
}

// Mods our profile adds that the pack doesn't ship, by stem, with a tag to take the version's place in.
const extras: Pin[] = [
  ['RTG-0.0.jar', 'Realistic-Terrain-Generation', '0.0-GTNH'],
  ['ClimateControl-0.0.jar', 'Climate-Control', '0.0-GTNH'],
  ['worldedit-0.0.jar', 'worldedit-gtnh', '0.0'],
].map(([jar, name, tag]) => ({
  jar: jar!,
  sha256: '',
  kind: 'git',
  folder: name,
  repo: `https://github.com/GTNewHorizons/${name}`,
  tag,
}))

type Release = { tag_name: string; assets: { name: string; size: number; digest?: string }[] }

async function release(repo: string, tag: string): Promise<Release | undefined> {
  const slug = repo.replace('https://github.com/', '').replace(/\.git$/, '')
  const got = await $`gh api repos/${slug}/releases/tags/${tag}`.quiet().nothrow()
  return got.exitCode === 0 ? (JSON.parse(got.stdout.toString()) as Release) : undefined
}

async function commitOf(repo: string, tag: string): Promise<string | undefined> {
  const out = await $`git ls-remote --tags ${repo} ${`refs/tags/${tag}`} ${`refs/tags/${tag}^{}`}`
    .quiet()
    .nothrow()
  const lines = out.stdout.toString().trim().split('\n').filter(Boolean)
  // An annotated tag's commit is the peeled line.
  return (lines.find((line) => line.endsWith('^{}')) ?? lines[0])?.slice(0, 40)
}

/** Tags the new version may have, from how the old tag named the old version. */
function tagsFor(old: Pin, jar: string): string[] {
  const numbers = (text: string) => text.match(/\d+(?:\.\d+)+/g) ?? []
  const tag = old.tag ?? ''
  const was = numbers(tag).at(0)
  const found = numbers(jar).filter(
    (version) => version !== '1.7.10' && !version.startsWith('10.13.4'),
  )
  if (!was) return []
  return found.map((version) => tag.replace(was, version))
}

async function pinChanged(jar: Jar, old: Pin): Promise<Pin> {
  const { name, sha256 } = jar
  if (old.kind !== 'git' || !old.repo)
    return {
      ...old,
      jar: name,
      sha256,
      kind: 'unpublished',
      evidence: 'Changed, and its earlier version had no public source.',
    }
  for (const tag of tagsFor(old, name)) {
    const found = await release(old.repo, tag)
    const asset = found?.assets.find((each) => each.size === jar.size)
    const commit = found && (await commitOf(old.repo, tag))
    if (!asset || !commit) continue
    const exact = asset.digest === `sha256:${sha256}`
    const slug = old.repo.replace('https://github.com/', '')
    return {
      jar: name,
      sha256,
      version: tag,
      modids: old.modids,
      kind: 'git',
      folder: old.folder,
      repo: old.repo,
      tag,
      commit,
      evidence: `${slug} release ${tag} ships ${asset.name} (${exact ? 'same SHA-256' : 'exact size match'}).`,
    }
  }
  return {
    jar: name,
    sha256,
    modids: old.modids,
    kind: 'unpublished',
    evidence: `No release of ${old.repo} ships this jar.`,
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      from: { type: 'string' },
      mods: { type: 'string', multiple: true },
      out: { type: 'string', default: pinsFile },
    },
  })
  if (!values.version || !values.from || !values.mods?.length)
    throw new Error('Needs --version, --from and --mods')
  const old = (await readPins(values.from)).jars
  const byHash = new Map(old.map((pin) => [pin.sha256, pin]))
  const byStem = new Map([...extras, ...old].map((pin) => [stem(pin.jar), pin]))
  const jars = new Map(
    (await Promise.all(values.mods.map(jarsIn))).flat().map((jar) => [jar.sha256, jar]),
  )
  const pins = await Promise.all(
    [...jars.values()].map(async (jar): Promise<Pin> => {
      const same = byHash.get(jar.sha256)
      if (same) return { ...same, jar: jar.name }
      const before = byStem.get(stem(jar.name))
      return before
        ? pinChanged(jar, before)
        : {
            jar: jar.name,
            sha256: jar.sha256,
            kind: 'unpublished',
            evidence: 'Not in the earlier list.',
          }
    }),
  )
  pins.sort((a, b) => a.jar.localeCompare(b.jar, 'en'))
  await Bun.write(values.out, writePins({ version: values.version, jars: pins }))
  const gaps = pins.filter((pin) => !byHash.has(pin.sha256) && pin.kind !== 'git')
  console.log(
    `${pins.length} jars, ${pins.filter((pin) => byHash.has(pin.sha256)).length} unchanged, ${gaps.length} changed or new without a source:`,
  )
  for (const gap of gaps) console.log(`  ${gap.jar}: ${gap.evidence}`)
}
