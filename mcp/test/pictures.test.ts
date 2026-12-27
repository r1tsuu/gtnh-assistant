import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { expect, test } from "bun:test";
import type { Recipe } from "../src/api.ts";
import { buildRows, drawMultiblock, rateRows } from "../src/diagrams.ts";
import { around, drawMap, gridStep, mapFolder } from "../src/map.ts";
import { planBuild, planRate } from "../src/planner.ts";

const recipe = (id: string, output: string, inputs: string[], ticks: number): Recipe => ({ id, map: `gregtech:gt.recipe.${id}`, ticks, inputs: inputs.map((item) => ({ options: [item], count: 2 })), outputs: [{ item: output, count: 1 }] });
const recipes = [recipe("press", "plate", ["bar"], 20), recipe("wrap", "box", ["plate", "bar"], 40)];
const book = { make: async (item: string) => recipes.filter((each) => each.outputs[0]!.item === item), name: (item: string) => item, ores: () => [] };
const mapName = (map: string) => map.split(".").at(-1)!;

test("a build plan's rows point at the step that makes each part", async () => {
  const rows = buildRows(await planBuild({ targets: [{ item: "box", count: 3 }] }, book), mapName);
  expect(rows.map((row) => row.middle)).toEqual([["press", "6x", "6 s"], ["wrap", "3x", "6 s"]]);
  expect(rows[1]!.inputs).toEqual([{ item: "plate", amount: "6", from: 1 }, { item: "bar", amount: "6" }]);
});

test("a rate plan's rows start with the feeding machines", async () => {
  const rows = rateRows(await planRate({ item: "box", machines: 1, make: ["plate"] }, book), mapName);
  expect(rows.map((row) => [row.middle[0], row.outputs[0]!.item])).toEqual([["1 machine", "plate"], ["1 machine", "box"]]);
  expect(rows[1]!.inputs[0]).toEqual({ item: "plate", amount: "3,600/h", from: 1 });
});

test("the area fits its points and the grid stays readable", () => {
  expect(around([{ x: 0, z: 0 }, { x: 1000, z: 10 }], 100)).toEqual({ x: -100, z: -123, width: 1200, height: 256 });
  for (const size of [40, 300, 5000, 16000]) expect(size / gridStep(size)).toBeLessThanOrEqual(10);
});

async function world(id: string) {
  const dir = await mkdtemp(join(tmpdir(), "gtnh-map-"));
  await mkdir(join(dir, "journeymap/data/mp/Other_1111"), { recursive: true });
  const tiles = join(dir, "journeymap/data/mp/Mine_aa~bb/DIM0/day");
  await mkdir(tiles, { recursive: true });
  await Bun.write(join(dir, "config/JourneyMapServer/Skyblock.cfg"), JSON.stringify({ WorldID: id }));
  const canvas = createCanvas(512, 512);
  const draw = canvas.getContext("2d");
  draw.fillStyle = "#ff0000";
  draw.fillRect(0, 0, 512, 512);
  await Bun.write(join(tiles, "-1,0.png"), canvas.toBuffer("image/png"));
  return dir;
}

test("the map comes from the folder with the world's ID, never another world's", async () => {
  const ours = await world("aa-bb");
  expect(await mapFolder(ours, ours, "/server/Skyblock")).toEndWith("Mine_aa~bb");
  const other = await world("cc-dd");
  await expect(mapFolder(other, other, "/server/Skyblock")).rejects.toThrow("no map of this world");
});

test("a tile lands on its own blocks", async () => {
  const dir = await world("aa-bb");
  // Tile -1,0 is x -512 to -1, so ground west of 0 is mapped and the rest isn't.
  const { canvas, mapped } = await drawMap({ folder: await mapFolder(dir, dir, "/server/Skyblock"), dimension: 0, layer: "day", area: { x: -100, z: 100, width: 200, height: 200 }, marks: [], title: "" });
  expect(mapped).toBe(1);
  const red = (x: number) => canvas.getContext("2d").getImageData(64 + (x + 100) * 7 + 3, 56 + 53 * 7, 1, 1).data[0]!;
  expect([red(-3), red(3)].map((value) => value > 200)).toEqual([true, false]);
});

test("equal layers are drawn once", async () => {
  const shot = (name: string, color: string) => {
    const canvas = createCanvas(60, 60);
    const draw = canvas.getContext("2d");
    draw.fillStyle = color;
    draw.fillRect(5, 5, 40, 40);
    return { name, png: canvas.toBuffer("image/png").toString("base64") };
  };
  const look = { name: (item: string) => item, icons: new Map() };
  let machines: { item: string; x: number; y: number; z: number }[] = [];
  const height = async (...colors: string[]) => (await drawMultiblock("", { images: [shot("all", "red"), ...colors.map((color, i) => shot(String(i), color))], size: [1, 60, 1], pixels: 40, machines }, [], "", look)).height;
  expect(await height(...Array(60).fill("blue"))).toBe(await height("blue"));
  expect(await height(...Array.from({ length: 60 }, (_, i) => (i % 2 ? "blue" : "green")))).toBeGreaterThan(await height("blue"));
  // A hatch in the wall sets a layer apart, though from above it looks like the others.
  const plain = await height(...Array(12).fill("blue"));
  machines = [2, 4, 6, 8].map((y) => ({ item: "hatch", x: 0, y, z: 0 }));
  expect(await height(...Array(12).fill("blue"))).toBeGreaterThan(plain);
});
