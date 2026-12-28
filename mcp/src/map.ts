// Maps, from the tiles JourneyMap has already drawn. Only ground the player has seen is on them.
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Canvas, createCanvas, type Image, loadImage } from "@napi-rs/canvas";
import { COLOR, fit, font, sheet } from "./pictures.ts";

/** A tile is this many blocks and pixels wide. */
const TILE = 512;
const EDGE = 1400;
/** The folders JourneyMap has for a dimension. The numbers are slices of 16 blocks. */
const LAYER = /^(day|night|topo|\d+)$/;
/** The width of the list beside a map. */
const LIST = 270;

export type Mark = { x: number; z: number; label?: string; color: string; icon?: Image; /** Puts the icon on a plate, so it stands out. For places, where a machine's icon stands for its block. */ plate?: boolean; faded?: boolean; radius?: number; /** Only the label, right on the spot. It's left out when another is there. */ plain?: boolean };
export type Area = { x: number; z: number; width: number; height: number };

const entries = (dir: string) => readdir(dir).catch(() => [] as string[]);

/** JourneyMap's folder for the server's world. It's named after the ID that JourneyMapServer gives the world. */
export async function mapFolder(clientDir: string, serverDir: string, world: string): Promise<string> {
  const all = join(clientDir, "journeymap", "data", "mp");
  const folders = await entries(all);
  if (!folders.length) throw new Error(`JourneyMap has no maps in ${all}`);
  const id = ((await Bun.file(join(serverDir, "config/JourneyMapServer", `${basename(world)}.cfg`)).json().catch(() => ({}))) as { WorldID?: string }).WorldID;
  const ours = id && folders.find((name) => name.endsWith(`_${id.replaceAll("-", "~")}`));
  if (ours) return join(all, ours);
  if (id) throw new Error(`JourneyMap has no map of this world yet (ID ${id}) in ${all}`);
  // Without an ID, the map drawn to last is the best guess.
  const dated = await Promise.all(folders.map(async (name) => ({ name, at: (await stat(join(all, name))).mtimeMs })));
  return join(all, dated.sort((a, b) => b.at - a.at)[0]!.name);
}

/** The tiles there are for a dimension, as `x,z`. */
export async function tiles(folder: string, dimension: number, layer: string): Promise<Set<string>> {
  const files = await entries(join(folder, `DIM${dimension}`, layer));
  return new Set(files.flatMap((name) => name.match(/^(-?\d+,-?\d+)\.png$/)?.[1] ?? []));
}

/** The chunks the player's map has something of, on any layer. By tile, with a 1 for each chunk in rows from the north. */
export async function mappedChunks(folder: string, dimension: number): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const layers = (await entries(join(folder, `DIM${dimension}`))).filter((name) => LAYER.test(name));
  // What's mapped from above is nearly all of it, so the caves often have nothing to add.
  for (const layer of layers.sort((a, b) => Number(/^\d/.test(a)) - Number(/^\d/.test(b)))) {
    for (const tile of await tiles(folder, dimension, layer)) {
      const chunks = out.get(tile) ?? new Uint8Array(32 * 32);
      out.set(tile, chunks);
      if (!chunks.includes(0)) continue;
      const draw = createCanvas(TILE, TILE).getContext("2d");
      draw.drawImage(await loadImage(join(folder, `DIM${dimension}`, layer, `${tile}.png`)), 0, 0);
      const { data } = draw.getImageData(0, 0, TILE, TILE);
      for (let z = 1; z < TILE; z += 3) for (let x = 1; x < TILE; x += 3) if (data[(z * TILE + x) * 4 + 3]) chunks[(z >> 4) * 32 + (x >> 4)] = 1;
    }
  }
  return out;
}

/** The area around some points, with room for labels. */
export function around(points: { x: number; z: number; radius?: number }[], margin = 96, least = 256): Area {
  const span = (axis: "x" | "z"): [number, number] => {
    const low = Math.min(...points.map((point) => point[axis] - (point.radius ?? 0))) - margin;
    const high = Math.max(...points.map((point) => point[axis] + (point.radius ?? 0))) + margin;
    const short = Math.max(0, least - (high - low)) / 2;
    return [Math.floor(low - short), Math.ceil(high + short)];
  };
  const [[x, right], [z, bottom]] = [span("x"), span("z")];
  return { x, z, width: right - x, height: bottom - z };
}

/** A round distance between grid lines that leaves 4 to 10 of them. */
export function gridStep(blocks: number): number {
  for (const step of [8, 16, 32, 64, 128, 256, 512, 1024, 2048]) if (blocks / step <= 10) return step;
  return 4096;
}

/** Colors over the map, by tile, and what each of them is. */
export type Cover = { tiles: Map<string, Canvas>; list: { color: string; label: string }[] };

type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export async function drawMap(options: { folder: string; dimension: number; layer: string; area: Area; marks: Mark[]; title: string; cover?: Cover }): Promise<{ canvas: Canvas; mapped: number }> {
  const { folder, dimension, layer, area, marks, title, cover } = options;
  const longest = Math.max(area.width, area.height);
  if (longest > 16384) throw new Error(`That's ${longest} blocks across, and a map can show 16384`);
  const exact = EDGE / longest;
  const scale = exact >= 1 ? Math.floor(exact) : exact;
  const [left, top] = [64, 56];
  const [width, height] = [area.width * scale, area.height * scale];
  const { canvas, draw } = sheet(left + width + 16 + (cover ? LIST : 0), top + height + 36);
  const at = (x: number, z: number): [number, number] => [left + (x - area.x) * scale, top + (z - area.z) * scale];

  draw.fillStyle = COLOR.text;
  draw.font = font(20, 600);
  draw.fillText(title, left, 28);

  draw.save();
  draw.beginPath();
  draw.rect(left, top, width, height);
  draw.clip();
  // Hatching under the tiles shows through where nothing is mapped.
  draw.fillStyle = "#1d2027";
  draw.fillRect(left, top, width, height);
  draw.strokeStyle = "#343945";
  draw.lineWidth = 2;
  draw.beginPath();
  for (let i = -height; i < width; i += 14) {
    draw.moveTo(left + i, top + height);
    draw.lineTo(left + i + height, top);
  }
  draw.stroke();

  const have = await tiles(folder, dimension, layer);
  draw.imageSmoothingEnabled = scale < 1;
  draw.imageSmoothingQuality = "high";
  let mapped = 0;
  for (let tx = Math.floor(area.x / TILE); tx * TILE < area.x + area.width; tx++) {
    for (let tz = Math.floor(area.z / TILE); tz * TILE < area.z + area.height; tz++) {
      const name = `${tx},${tz}`;
      const over = cover?.tiles.get(name);
      if (!have.has(name) && !over) continue;
      const [x, y] = at(tx * TILE, tz * TILE);
      if (have.has(name)) draw.drawImage(await loadImage(join(folder, `DIM${dimension}`, layer, `${name}.png`)), x, y, TILE * scale, TILE * scale);
      if (over) {
        draw.globalAlpha = 0.68;
        draw.drawImage(over, x, y, TILE * scale, TILE * scale);
        draw.globalAlpha = 1;
      }
      mapped++;
    }
  }

  const step = gridStep(longest);
  draw.font = font(13);
  draw.lineWidth = 1;
  draw.strokeStyle = "rgba(255,255,255,0.16)";
  const lines = (from: number, size: number) => Array.from({ length: Math.ceil(size / step) + 1 }, (_, i) => (Math.ceil(from / step) + i) * step).filter((line) => line <= from + size);
  draw.beginPath();
  for (const x of lines(area.x, area.width)) {
    draw.moveTo(Math.round(at(x, 0)[0]) + 0.5, top);
    draw.lineTo(Math.round(at(x, 0)[0]) + 0.5, top + height);
  }
  for (const z of lines(area.z, area.height)) {
    draw.moveTo(left, Math.round(at(0, z)[1]) + 0.5);
    draw.lineTo(left + width, Math.round(at(0, z)[1]) + 0.5);
  }
  draw.stroke();

  const taken: Box[] = [];
  // Ore veins are 48 blocks apart, so these only touch on very wide maps.
  const plate = Math.min(36, Math.max(16, 36 * scale));
  const inside = marks.filter((mark) => mark.x >= area.x && mark.x < area.x + area.width && mark.z >= area.z && mark.z < area.z + area.height);
  for (const mark of inside) {
    const [x, y] = at(mark.x + 0.5, mark.z + 0.5);
    if (mark.plain) continue;
    if (mark.radius) {
      const side = (mark.radius * 2 + 1) * scale;
      draw.strokeStyle = mark.color;
      draw.lineWidth = 2;
      draw.setLineDash([8, 6]);
      draw.strokeRect(x - side / 2, y - side / 2, side, side);
      draw.setLineDash([]);
      continue;
    }
    if (mark.icon) {
      const side = mark.plate ? plate * 0.8 : Math.max(18, scale);
      draw.imageSmoothingEnabled = true;
      draw.globalAlpha = mark.faded ? 0.4 : 1;
      if (mark.plate) {
        draw.fillStyle = "#6b7386";
        draw.strokeStyle = "#101216";
        draw.lineWidth = 3;
        draw.beginPath();
        draw.roundRect(x - plate / 2, y - plate / 2, plate, plate, plate / 6);
        draw.stroke();
        draw.fill();
      }
      draw.drawImage(mark.icon, x - side / 2, y - side / 2, side, side);
      draw.globalAlpha = 1;
      continue;
    }
    draw.fillStyle = mark.color;
    draw.strokeStyle = "#101216";
    draw.lineWidth = 3;
    draw.beginPath();
    draw.arc(x, y, mark.label ? 8 : 4, 0, Math.PI * 2);
    draw.stroke();
    draw.fill();
    taken.push({ x: x - 9, y: y - 9, width: 18, height: 18 });
  }
  draw.font = font(15, 600);
  for (const mark of inside) {
    if (!mark.label) continue;
    const [x, y] = at(mark.x + 0.5, mark.z + 0.5);
    const box = { width: draw.measureText(mark.label).width + 14, height: 24 };
    const off = mark.radius ? mark.radius * scale + 16 : (mark.plate ? plate / 2 : 8) + 6;
    const spots = (mark.plain ? [{ x: x - box.width / 2, y: y - 12 }] : [
      ...(mark.radius ? [] : [{ x: x + off, y: y - 12 }, { x: x - off - box.width, y: y - 12 }]),
      { x: x - box.width / 2, y: y - off - 24 },
      { x: x - box.width / 2, y: y + off },
      ...[1, 2, 3, 4, 5].flatMap((row) => [{ x: x + off, y: y - 12 + row * 26 }, { x: x + off, y: y - 12 - row * 26 }]),
    ]).map((spot) => ({ ...box, x: Math.min(Math.max(spot.x, left + 4), left + width - box.width - 4), y: Math.min(Math.max(spot.y, top + 4), top + height - 28) }));
    const free = spots.find((each) => !taken.some((other) => overlap(each, other)));
    if (mark.plain && !free) continue;
    const spot = free ?? spots[0]!;
    taken.push(spot);
    draw.fillStyle = "rgba(16,18,22,0.86)";
    draw.beginPath();
    draw.roundRect(spot.x, spot.y, spot.width, spot.height, 5);
    draw.fill();
    draw.fillStyle = mark.color;
    draw.fillText(mark.label, spot.x + 7, spot.y + 12.5);
  }
  draw.restore();

  draw.fillStyle = COLOR.dim;
  draw.font = font(13);
  draw.textAlign = "center";
  let last = -Infinity;
  for (const x of lines(area.x, area.width)) {
    const place = at(x, 0)[0];
    if (place - last < 56) continue;
    last = place;
    draw.fillText(String(x), Math.max(place, left + 10), top + height + 16);
  }
  draw.textAlign = "right";
  for (const z of lines(area.z, area.height)) draw.fillText(String(z), left - 8, at(0, z)[1]);
  draw.fillText("x across, z down, north is up", left + width, 28);
  draw.textAlign = "left";
  const rows = Math.max(1, Math.floor(height / 24));
  const list = cover?.list ?? [];
  // The last row says how many didn't fit.
  const fitting = list.length > rows ? list.slice(0, rows - 1) : list;
  [...fitting, ...(list.length > rows ? [{ color: "", label: `and ${list.length - fitting.length} more` }] : [])].forEach(({ color, label }, i) => {
    const [x, y] = [left + width + 20, top + i * 24 + 12];
    if (color) {
      draw.fillStyle = color;
      draw.beginPath();
      draw.roundRect(x, y - 8, 16, 16, 3);
      draw.fill();
    }
    draw.fillStyle = color ? COLOR.text : COLOR.dim;
    draw.font = font(14);
    draw.fillText(fit(draw, label, LIST - 50), x + 26, y);
  });
  return { canvas, mapped };
}
