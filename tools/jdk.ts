// The JDK pinned in jdk.toml, kept in `.local/jdks/`, so nobody has to install one.
import { $ } from 'bun'
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

type Pin = { url: string; sha256: string; folder: string }

const root = join(import.meta.dir, '..')
const os = process.platform === 'darwin' ? 'macos' : process.platform
const system = `${os}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

/** The JDK's home, downloaded the first time. */
export async function jdk(pin?: Pin, jdks = join(root, '.local', 'jdks')): Promise<string> {
  pin ??= (
    Bun.TOML.parse(await Bun.file(join(import.meta.dir, 'jdk.toml')).text()) as Record<string, Pin>
  )[system]
  if (!pin) throw new Error(`tools/jdk.toml has no JDK for ${system}`)
  const home = join(jdks, pin.folder)
  if (await exists(join(home, 'bin', 'java'))) return home

  console.log('Downloading JDK 25, about 140 MB')
  const response = await fetch(pin.url)
  if (!response.ok) throw new Error(`${pin.url}: ${response.status}`)
  const archive = await response.bytes()
  const actual = new Bun.CryptoHasher('sha256').update(archive).digest('hex')
  if (actual !== pin.sha256)
    throw new Error(`${pin.url}: SHA-256 ${actual} isn't the pinned ${pin.sha256}`)

  await mkdir(jdks, { recursive: true })
  const part = await mkdtemp(join(jdks, 'part-'))
  try {
    await Bun.write(join(part, 'jdk.tar.gz'), archive)
    await $`tar -xzf jdk.tar.gz`.cwd(part).quiet()
    // On a Mac it's a bundle, with the JDK further in.
    const bundled = join(part, pin.folder, 'Contents', 'Home')
    await rename((await exists(bundled)) ? bundled : join(part, pin.folder), home)
  } finally {
    await rm(part, { recursive: true, force: true })
  }
  return home
}
