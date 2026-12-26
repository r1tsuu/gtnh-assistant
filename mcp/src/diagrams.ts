// Diagrams of plans and multiblocks. Every number here comes from the planner or the game.
import { type Canvas, createCanvas, type Image, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import { COLOR, fit, font, sheet, slot } from "./pictures.ts";
import type { Need, Plan, Rate } from "./planner.ts";
import { duration, rounded } from "./text.ts";

type Look = { name: (item: string) => string; icons: ReadonlyMap<string, Image> };
type Cell = { item: string; amount: string; from?: number };
export type Row = { badge: string; inputs: Cell[]; middle: string[]; outputs: Cell[] };

const PAD = 28;
const GAP = 10;
const CELL = 100;
const SLOT = 48;
const CELL_HEIGHT = 104;
const MIDDLE = 150;

const count = (value: number, item: string) => `${Number(rounded(value)).toLocaleString("en-US")}${item.startsWith("fluid:") ? " L" : ""}`;

/** The rows of a build plan: one for each step, with the step an input comes from. */
export function buildRows(plan: Plan, mapName: (map: string) => string): Row[] {
  const madeIn = new Map<string, number>();
  return plan.steps.map((step, i) => {
    const row: Row = {
      badge: String(i + 1),
      inputs: step.uses.map((use) => ({ item: use.item, amount: count(use.count, use.item), ...(madeIn.has(use.item) && { from: madeIn.get(use.item)! }) })),
      middle: [mapName(step.recipe.map), `${step.times}x`, ...(step.recipe.ticks && step.recipe.map !== "crafting" ? [duration((step.recipe.ticks * step.times) / 20)] : [])],
      outputs: [{ item: step.item, amount: count(step.makes, step.item) }],
    };
    madeIn.set(step.item, i + 1);
    return row;
  });
}

/** The rows of a rate plan, with the feeding machines before what they feed. */
export function rateRows(rates: Rate[], mapName: (map: string) => string): Row[] {
  const order = rates.toReversed();
  const madeIn = new Map(order.map((rate, i) => [rate.item, i + 1]));
  return order.map((rate, i) => {
    const whole = Math.ceil(rate.machines - 1e-9);
    return {
      badge: String(i + 1),
      inputs: rate.uses.map((use) => ({ item: use.item, amount: `${count(use.perHour, use.item)}/h`, ...((madeIn.get(use.item) ?? i + 1) < i + 1 && { from: madeIn.get(use.item)! }) })),
      middle: [`${whole} machine${whole === 1 ? "" : "s"}`, mapName(rate.recipe.map), `busy ${whole ? Math.round((rate.machines / whole) * 100) : 0}%`],
      outputs: [{ item: rate.item, amount: `${count(rate.perHour, rate.item)}/h` }, ...rate.byproducts.map((each) => ({ item: each.item, amount: `${count(each.perHour, each.item)}/h` }))],
    };
  });
}

/** A name on up to two lines. */
function wrapped(draw: SKRSContext2D, text: string, width: number): string[] {
  const words = text.split(" ");
  let first = words.shift() ?? "";
  while (words.length && draw.measureText(`${first} ${words[0]}`).width <= width) first += ` ${words.shift()}`;
  return [fit(draw, first, width), ...(words.length ? [fit(draw, words.join(" "), width)] : [])];
}

function drawCell(draw: SKRSContext2D, x: number, y: number, cell: Cell, look: Look) {
  const name = look.name(cell.item);
  const middle = x + CELL / 2;
  slot(draw, middle - SLOT / 2, y, SLOT, name, look.icons.get(cell.item));
  if (cell.from) {
    draw.fillStyle = COLOR.accent;
    draw.beginPath();
    draw.arc(middle - SLOT / 2, y + 4, 10, 0, Math.PI * 2);
    draw.fill();
    draw.fillStyle = COLOR.back;
    draw.font = font(12, 600);
    draw.textAlign = "center";
    draw.fillText(String(cell.from), middle - SLOT / 2, y + 4.5);
  }
  draw.textAlign = "center";
  draw.fillStyle = COLOR.text;
  draw.font = font(14, 600);
  draw.fillText(fit(draw, cell.amount, CELL - 4), middle, y + SLOT + 12);
  draw.fillStyle = COLOR.dim;
  draw.font = font(12);
  wrapped(draw, name, CELL - 6).forEach((line, i) => draw.fillText(line, middle, y + SLOT + 29 + i * 15));
  draw.textAlign = "left";
}

const rowHeight = (row: Row, across: number, outputs: number) => Math.max(Math.ceil(row.inputs.length / across), Math.ceil(row.outputs.length / outputs), 1) * CELL_HEIGHT + 14;

function drawRow(draw: SKRSContext2D, x: number, y: number, width: number, row: Row, across: number, outputs: number, look: Look) {
  const between = width - 44 - 8 - (across + outputs) * CELL;
  const height = rowHeight(row, across, outputs);
  draw.fillStyle = COLOR.card;
  draw.beginPath();
  draw.roundRect(x, y, width, height, 8);
  draw.fill();
  draw.fillStyle = COLOR.accent;
  draw.font = font(18, 600);
  draw.textAlign = "center";
  draw.fillText(row.badge, x + 22, y + 10 + SLOT / 2);
  draw.textAlign = "left";
  const start = x + 44;
  row.inputs.forEach((cell, i) => drawCell(draw, start + (i % across) * CELL, y + 12 + Math.floor(i / across) * CELL_HEIGHT, cell, look));
  const left = start + across * CELL;
  const line = y + 12 + SLOT / 2;
  draw.strokeStyle = COLOR.dim;
  draw.lineWidth = 2;
  draw.beginPath();
  draw.moveTo(left + 12, line);
  draw.lineTo(left + between - 12, line);
  draw.moveTo(left + between - 20, line - 6);
  draw.lineTo(left + between - 12, line);
  draw.lineTo(left + between - 20, line + 6);
  draw.stroke();
  draw.textAlign = "center";
  row.middle.forEach((text, i) => {
    draw.fillStyle = i ? COLOR.dim : COLOR.text;
    draw.font = font(13, i ? 400 : 600);
    draw.fillText(fit(draw, text, between - 12), left + between / 2, i ? line + i * 17 : line - 14);
  });
  draw.textAlign = "left";
  row.outputs.forEach((cell, i) => drawCell(draw, left + between + (i % outputs) * CELL, y + 12 + Math.floor(i / outputs) * CELL_HEIGHT, cell, look));
}

const CARD = 62;

function drawNeed(draw: SKRSContext2D, x: number, y: number, width: number, { item, need, have }: Need, counted: boolean, look: Look) {
  const missing = Math.max(0, need - have);
  draw.fillStyle = COLOR.card;
  draw.beginPath();
  draw.roundRect(x, y, width, CARD - 8, 8);
  draw.fill();
  slot(draw, x + 7, y + 7, 40, look.name(item), look.icons.get(item));
  draw.fillStyle = COLOR.text;
  draw.font = font(15, 600);
  draw.fillText(fit(draw, `${count(need, item)} ${look.name(item)}`, width - 64), x + 56, y + (counted ? 18 : 27.5));
  draw.font = font(13);
  if (!counted) return;
  draw.fillStyle = missing ? COLOR.bad : COLOR.good;
  draw.fillText(missing ? `missing ${count(missing, item)}, have ${count(have, item)}` : `have ${count(have, item)}, enough`, x + 56, y + 38);
}

export type Section = { title: string; needs: Need[] };

/** `counted` is false when what's owned isn't known, so nothing gets called missing. */
export function drawPlan(title: string, sections: Section[], rows: Row[], steps: string, foot: string, counted: boolean, look: Look): Canvas {
  const columns = rows.length > 7 ? 2 : 1;
  const across = Math.min(columns === 1 ? 8 : 4, Math.max(1, ...rows.map((row) => row.inputs.length)));
  const outputs = Math.min(3, Math.max(1, ...rows.map((row) => row.outputs.length)));
  const width = Math.max(PAD * 2 + (44 + (across + outputs) * CELL + MIDDLE + 8) * columns + GAP * (columns - 1), 720);
  const rowWidth = (width - PAD * 2 - GAP * (columns - 1)) / columns;
  const cards = Math.max(2, Math.floor((width - PAD * 2) / 300));
  const cardWidth = (width - PAD * 2 - GAP * (cards - 1)) / cards;
  const shown = sections.filter((section) => section.needs.length);

  // Down the first column, then the second, split where they come out most even.
  const heights = rows.map((row) => rowHeight(row, across, outputs) + GAP);
  const total = heights.reduce((sum, each) => sum + each, 0);
  let split = rows.length;
  if (columns === 2) for (let i = 0, sum = 0; i < rows.length; i++) if ((sum += heights[i]!) >= total / 2) { split = i + 1; break; }
  const tall = Math.max(...[heights.slice(0, split), heights.slice(split)].map((part) => part.reduce((sum, each) => sum + each, 0)));
  const height = 70 + shown.reduce((sum, section) => sum + 34 + Math.ceil(section.needs.length / cards) * CARD + 14, 0) + (rows.length ? 34 + tall : 0) + 40;

  const { canvas, draw } = sheet(width, height);
  draw.fillStyle = COLOR.text;
  draw.font = font(24, 600);
  draw.fillText(fit(draw, title, width - PAD * 2), PAD, 38);
  let y = 70;
  const heading = (text: string) => {
    draw.fillStyle = COLOR.dim;
    draw.font = font(15, 600);
    draw.fillText(text, PAD, y + 12);
    y += 34;
  };
  for (const section of shown) {
    heading(section.title);
    section.needs.forEach((need, i) => drawNeed(draw, PAD + (i % cards) * (cardWidth + GAP), y + Math.floor(i / cards) * CARD, cardWidth, need, counted, look));
    y += Math.ceil(section.needs.length / cards) * CARD + 14;
  }
  if (rows.length) {
    heading(steps);
    const place = [y, y];
    rows.forEach((row, i) => {
      const column = i < split ? 0 : 1;
      drawRow(draw, PAD + column * (rowWidth + GAP), place[column]!, rowWidth, row, across, outputs, look);
      place[column]! += heights[i]!;
    });
  }
  draw.fillStyle = COLOR.dim;
  draw.font = font(12);
  draw.fillText(fit(draw, foot, width - PAD * 2), PAD, height - 20);
  return canvas;
}

/** The picture without its empty border, or a dot when the blocks in it are invisible. */
function trimmed(whole: Canvas): Canvas {
  const { data } = whole.getContext("2d").getImageData(0, 0, whole.width, whole.height);
  let [left, top, right, bottom] = [whole.width, whole.height, -1, -1];
  for (let y = 0; y < whole.height; y++) {
    for (let x = 0; x < whole.width; x++) {
      if (!data[(y * whole.width + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) return createCanvas(1, 1);
  const out = createCanvas(right - left + 1, bottom - top + 1);
  out.getContext("2d").drawImage(whole, -left, -top);
  return out;
}

export type Structure = {
  /** The whole, named `all`, then any layers from above, named by height from 0. */
  images: { name: string; png: string }[];
  size: [number, number, number];
  /** How wide a block is, from above. */
  pixels: number;
  /** Controllers, hatches and buses, from the lowest corner. */
  machines: { item: string; x: number; y: number; z: number }[];
};
type Tile = { label: string; canvas: Canvas };

async function pictures({ images, size, pixels, machines }: Structure, look: Look): Promise<{ whole: Canvas; layers: Tile[] }> {
  let whole: Canvas | undefined;
  const layers: Tile[] = [];
  let before: { from: number; bytes: Buffer } | undefined;
  for (const { name, png } of images) {
    const image = await loadImage(Buffer.from(png, "base64"));
    const canvas = createCanvas(image.width, image.height);
    const draw = canvas.getContext("2d");
    draw.drawImage(image, 0, 0);
    if (name === "all") {
      whole = trimmed(canvas);
      if (whole.width === 1) throw new Error("The game drew an empty picture. Try again in a moment");
      continue;
    }
    // Their faces are on the side, so their icons stand in for them.
    const [left, top] = [(image.width - size[0] * pixels) / 2, (image.height - size[2] * pixels) / 2];
    for (const machine of machines.filter((each) => each.y === Number(name))) slot(draw, left + machine.x * pixels + pixels * 0.1, top + machine.z * pixels + pixels * 0.1, pixels * 0.8, look.name(machine.item), look.icons.get(machine.item));
    const cut = trimmed(canvas);
    const layer = Number(name) + 1;
    const bytes = cut.toBuffer("image/png");
    if (before?.bytes.equals(bytes)) {
      layers.at(-1)!.label = `Layers ${before.from} to ${layer}`;
      continue;
    }
    before = { from: layer, bytes };
    layers.push({ label: `Layer ${layer}`, canvas: cut });
  }
  if (!whole) throw new Error("The game sent no picture of the whole");
  if (layers[0]) layers[0].label += " (bottom)";
  return { whole, layers };
}

/** The whole, its layers from above, and a list of the blocks. Neighboring layers that look the same are shown once. */
export async function drawMultiblock(title: string, structure: Structure, blocks: [string, number][], foot: string, look: Look): Promise<Canvas> {
  const { whole, layers } = await pictures(structure, look);
  const wide = Math.max(130, ...layers.map((tile) => tile.canvas.width)) + 24;
  const high = Math.max(0, ...layers.map((tile) => tile.canvas.height));
  // About as wide as it's high.
  const across = Math.min(layers.length, Math.max(3, Math.round(Math.sqrt((layers.length * (high + 40)) / wide) * 1.2)));
  const scale = Math.min(1, 1500 / Math.max(across * wide, whole.width));
  const cell = { wide: wide * scale, high: high * scale + 44 };
  const width = Math.max(PAD * 2 + Math.max(across * cell.wide, whole.width * scale), 760);
  const cards = Math.max(2, Math.floor((width - PAD * 2) / 300));
  const cardWidth = (width - PAD * 2 - GAP * (cards - 1)) / cards;
  const wholeHigh = whole.height * scale + 24;
  const layersHigh = layers.length ? 34 + Math.ceil(layers.length / across) * cell.high : 0;
  const { canvas, draw } = sheet(width, 70 + wholeHigh + layersHigh + 34 + Math.ceil(blocks.length / cards) * CARD + 44);
  draw.imageSmoothingEnabled = true;
  draw.imageSmoothingQuality = "high";
  draw.fillStyle = COLOR.text;
  draw.font = font(24, 600);
  draw.fillText(fit(draw, title, width - PAD * 2), PAD, 38);
  const heading = (text: string, y: number) => {
    draw.fillStyle = COLOR.dim;
    draw.font = font(15, 600);
    draw.fillText(text, PAD, y + 12);
  };
  draw.drawImage(whole, (width - whole.width * scale) / 2, 70, whole.width * scale, whole.height * scale);
  let y = 70 + wholeHigh;
  if (layers.length) {
    heading("Layers from above, north up", y);
    const left = (width - across * cell.wide) / 2;
    layers.forEach((tile, i) => {
      const x = left + (i % across) * cell.wide;
      const top = y + 34 + Math.floor(i / across) * cell.high;
      const [w, h] = [tile.canvas.width * scale, tile.canvas.height * scale];
      draw.drawImage(tile.canvas, x + (cell.wide - w) / 2, top + (high * scale - h) / 2, w, h);
      draw.fillStyle = COLOR.text;
      draw.font = font(15, 600);
      draw.textAlign = "center";
      draw.fillText(tile.label, x + cell.wide / 2, top + high * scale + 18);
      draw.textAlign = "left";
    });
    y += layersHigh;
  }
  heading("Blocks", y);
  y += 34;
  blocks.forEach(([item, number], i) => drawNeed(draw, PAD + (i % cards) * (cardWidth + GAP), y + Math.floor(i / cards) * CARD, cardWidth, { item, need: number, have: 0 }, false, look));
  draw.fillStyle = COLOR.dim;
  draw.font = font(12);
  draw.fillText(fit(draw, foot, width - PAD * 2), PAD, canvas.height - 18);
  return canvas;
}
