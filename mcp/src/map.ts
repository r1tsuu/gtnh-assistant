// Maps, from the tiles JourneyMap has already drawn. Only ground the player has seen is on them.
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { type Canvas, type Image, loadImage } from "@napi-rs/canvas";
import { COLOR, font, sheet } from "./pictures.ts";

/** A tile is this many blocks and pixels wide. */
const TILE = 512;
const EDGE = 1400;

export type Mark = { x: number; z: number; label?: string; color: string; icon?: Image; /** Puts the icon on a plate, so it stands out. For places, where a machine's icon stands for its block. */ plate?: boolean; faded?: boolean; radius?: number };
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

type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export async function drawMap(options: { folder: string; dimension: number; layer: string; area: Area; marks: Mark[]; title: string }): Promise<{ canvas: Canvas; mapped: number }> {
  const { folder, dimension, layer, area, marks, title } = options;
  const longest = Math.max(area.width, area.height);
  if (longest > 16384) throw new Error(`That's ${longest} blocks across, and a map can show 16384`);
  const exact = EDGE / longest;
  const scale = exact >= 1 ? Math.floor(exact) : exact;
  const [left, top] = [64, 56];
  const [width, height] = [area.width * scale, area.height * scale];
  const { canvas, draw } = sheet(left + width + 16, top + height + 36);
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
      if (!have.has(`${tx},${tz}`)) continue;
      const tile = await loadImage(join(folder, `DIM${dimension}`, layer, `${tx},${tz}.png`));
      const [x, y] = at(tx * TILE, tz * TILE);
      draw.drawImage(tile, x, y, TILE * scale, TILE * scale);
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
    const spots = [
      ...(mark.radius ? [] : [{ x: x + off, y: y - 12 }, { x: x - off - box.width, y: y - 12 }]),
      { x: x - box.width / 2, y: y - off - 24 },
      { x: x - box.width / 2, y: y + off },
      ...[1, 2, 3, 4, 5].flatMap((row) => [{ x: x + off, y: y - 12 + row * 26 }, { x: x + off, y: y - 12 - row * 26 }]),
    ].map((spot) => ({ ...box, x: Math.min(Math.max(spot.x, left + 4), left + width - box.width - 4), y: Math.min(Math.max(spot.y, top + 4), top + height - 28) }));
    const spot = spots.find((each) => !taken.some((other) => overlap(each, other))) ?? spots[0]!;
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
  return { canvas, mapped };
}
