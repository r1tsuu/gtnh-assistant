// Lists that only change with the pack, kept on disk so they're still there with the game closed.
import { join } from 'node:path'
import { type Half, Offline, Refused } from './api.js'
import { root } from './config.js'

/** The server's own answer, or the last one it gave when it's off. One file for each server folder. */
export async function remembered<T>(
  server: Half,
  serverDir: string,
  route: string,
  folder = join(root, '.local', 'remembered'),
): Promise<{ data: T; old: boolean }> {
  const file = join(
    folder,
    `${route.replaceAll('/', '-')}-${Bun.hash(serverDir).toString(16)}.json`,
  )
  try {
    const data = await server.call<T>(route)
    await Bun.write(file, JSON.stringify(data))
    return { data, old: false }
  } catch (error) {
    // An older mod doesn't have the route, and a server that's starting isn't there yet.
    if (!(
      error instanceof Offline ||
      (error instanceof Refused && [404, 503].includes(error.status))
    ))
      throw error
    const data = (await Bun.file(file)
      .json()
      .catch(() => undefined)) as T | undefined
    if (!data)
      throw new Error(
        `${error.message}. It's needed once for this, and after that it works with the game closed too`,
      )
    return { data, old: true }
  }
}
