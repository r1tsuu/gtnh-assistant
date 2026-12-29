// Pictures as files: where they go, the look they share, and item icons from the game.
import {
  type Canvas,
  createCanvas,
  type Image,
  loadImage,
  type SKRSContext2D,
} from '@napi-rs/canvas'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { type Half, Offline, Refused } from './api.js'
import { root } from './config.js'

export type Picture = { path: string; png: Buffer }

export const COLOR = {
  back: '#16181d',
  card: '#22252d',
  slot: '#2f333d',
  line: '#3d424e',
  text: '#eceef2',
  dim: '#a3a9b6',
  good: '#6fcf7c',
  bad: '#ff8a75',
  accent: '#ffcf5c',
}
const FONT = "'Noto Sans', 'Adwaita Sans', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif"

export const font = (size: number, weight: 400 | 600 = 400) => `${weight} ${size}px ${FONT}`

/** A canvas filled with the background. */
export function sheet(width: number, height: number): { canvas: Canvas; draw: SKRSContext2D } {
  const canvas = createCanvas(Math.ceil(width), Math.ceil(height))
  const draw = canvas.getContext('2d')
  draw.fillStyle = COLOR.back
  draw.fillRect(0, 0, canvas.width, canvas.height)
  draw.textBaseline = 'middle'
  return { canvas, draw }
}

/** The text cut to fit, with an ellipsis. */
export function fit(draw: SKRSContext2D, text: string, width: number): string {
  if (draw.measureText(text).width <= width) return text
  let end = text.length
  while (end > 1 && draw.measureText(`${text.slice(0, end)}…`).width > width) end--
  return `${text.slice(0, end).trimEnd()}…`
}

/** Pictures have the game's textures in them, so they stay in a folder git ignores. */
export async function save(canvas: Canvas, name: string): Promise<Picture> {
  const dir = join(root, '.local', 'images')
  await mkdir(dir, { recursive: true })
  const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
  const unique = crypto.randomUUID().slice(0, 4)
  const path = join(dir, `${time}-${slug}-${unique}.png`)
  const png = await canvas.encode('png')
  await Bun.write(path, png)
  return { path, png }
}

/** A picture from elsewhere, made into a PNG no larger than anyone needs. */
export async function saveCopy(bytes: Buffer, name: string, most = 1800): Promise<Picture> {
  const image = await loadImage(bytes).catch(() => undefined)
  if (!image?.width || !image.height) throw new Error("That picture can't be read")
  const scale = Math.min(1, most / Math.max(image.width, image.height))
  const { canvas, draw } = sheet(image.width * scale, image.height * scale)
  draw.imageSmoothingQuality = 'high'
  draw.drawImage(image, 0, 0, canvas.width, canvas.height)
  return save(canvas, name)
}

/** For the assistant to look at: no larger than it can see. */
export async function preview(png: Buffer, most = 1400): Promise<string> {
  const image = await loadImage(png)
  const scale = most / Math.max(image.width, image.height)
  if (scale >= 1) return png.toString('base64')
  const small = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
  const draw = small.getContext('2d')
  draw.imageSmoothingQuality = 'high'
  draw.drawImage(image, 0, 0, small.width, small.height)
  return (await small.encode('png')).toString('base64')
}

const SIZE = 64

export type Icons = { images: Map<string, Image>; note?: string }

/** Icons for items, from the game the first time and from disk after that. */
export async function icons(
  keys: Iterable<string>,
  client: Half | undefined,
  dir: string,
): Promise<Icons> {
  const folder = join(root, '.local', 'icons', Bun.hash(dir).toString(36))
  const file = (key: string) => join(folder, `${encodeURIComponent(key)}.png`)
  const images = new Map<string, Image>()
  const missing: string[] = []
  await Promise.all(
    [...new Set(keys)].map(async (key) => {
      const saved = Bun.file(file(key))
      if (await saved.exists())
        images.set(key, await loadImage(Buffer.from(await saved.arrayBuffer())))
      else missing.push(key)
    }),
  )
  if (!missing.length) return { images }
  if (!client)
    return {
      images,
      note: `${missing.length} items have no icon: no client folder is set in config.json.`,
    }
  try {
    await mkdir(folder, { recursive: true })
    for (let from = 0; from < missing.length; from += 200) {
      const { icons: drawn } = await client.call<{ icons: Record<string, string> }>('icons', {
        items: missing.slice(from, from + 200),
        size: SIZE,
      })
      for (const [key, png] of Object.entries(drawn)) {
        const bytes = Buffer.from(png, 'base64')
        images.set(key, await loadImage(bytes))
        await Bun.write(file(key), bytes)
      }
    }
  } catch (error) {
    if (!(error instanceof Offline || error instanceof Refused)) throw error
    return { images, note: `${missing.length} items have no icon: ${error.message}.` }
  }
  return { images }
}

export type MobIcon = {
  image?: Image
  /** The mob that it really shows, when this one has none. */ of?: string
}

/** JourneyMap's icons for some mobs, in the same order. Which one a mob has, only the running client knows. */
export async function mobIcons(
  mobs: { type: string; id?: number }[],
  client: Half | undefined,
  dir: string,
): Promise<{ icons: MobIcon[]; note?: string }> {
  if (!mobs.length) return { icons: [] }
  const none = (why: string) => ({
    icons: mobs.map(() => ({})),
    note: `The mobs have no icons: ${why}.`,
  })
  if (!client) return none('no client folder is set in config.json')
  try {
    const { folder, icons: found } = await client.call<{
      folder: string
      icons: { file?: string; of?: string }[]
    }>('map/mobs', { mobs })
    const files = [...new Set(found.flatMap(({ file }) => file ?? []))]
    const images = new Map(
      await Promise.all(
        files.map(
          async (file) =>
            [file, await loadImage(join(dir, folder, file)).catch(() => undefined)] as const,
        ),
      ),
    )
    return {
      icons: found.map(({ file, of }) => {
        const image = file && images.get(file)
        return image ? { image, ...(of && { of }) } : {}
      }),
    }
  } catch (error) {
    if (!(error instanceof Offline || error instanceof Refused)) throw error
    return none(error.message)
  }
}

/** An item in its slot, or the first letters of its name when there's no icon. */
/** Power has no item to show. */
export function bolt(): Canvas {
  const canvas = createCanvas(64, 64)
  const draw = canvas.getContext('2d')
  draw.fillStyle = COLOR.accent
  draw.beginPath()
  for (const [x, y] of [
    [37, 4],
    [14, 36],
    [30, 36],
    [25, 60],
    [50, 26],
    [34, 26],
  ] as const)
    draw.lineTo(x, y)
  draw.fill()
  return canvas
}

export function slot(
  draw: SKRSContext2D,
  x: number,
  y: number,
  size: number,
  name: string,
  icon: Canvas | Image | undefined,
) {
  draw.fillStyle = COLOR.slot
  draw.beginPath()
  draw.roundRect(x, y, size, size, 5)
  draw.fill()
  if (icon) {
    draw.imageSmoothingEnabled = true
    const edge = size * 0.08
    draw.drawImage(icon, x + edge, y + edge, size - edge * 2, size - edge * 2)
    return
  }
  draw.fillStyle = COLOR.dim
  draw.font = font(size * 0.36, 600)
  draw.textAlign = 'center'
  draw.fillText(
    name
      .replace(/[^\p{L}\p{N} ]/gu, '')
      .split(' ')
      .slice(0, 2)
      .map((word) => word[0] ?? '')
      .join('')
      .toUpperCase() || '?',
    x + size / 2,
    y + size / 2,
  )
  draw.textAlign = 'left'
}
