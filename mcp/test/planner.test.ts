import { expect, test } from "bun:test";
import type { Recipe } from "../src/api.ts";
import { type Book, planBuild, planRate } from "../src/planner.ts";

let next = 0;
type Part = [item: string | string[], count: number, extra?: object];
const recipe = (map: string, inputs: Part[], outputs: [string, number, number?][], extra: Partial<Recipe> = {}): Recipe => ({
  id: `r${next++}`,
  map,
  inputs: inputs.map(([options, count, more]) => ({ options: [options].flat(), count, ...more })),
  outputs: outputs.map(([item, count, chance]) => ({ item, count, ...(chance && { chance }) })),
  ...extra,
});
const book = (recipes: Recipe[], ores: Record<string, string[]> = {}): Book => ({
  make: async (item) => recipes.filter((each) => each.outputs.some((output) => output.item === item)),
  name: (item) => item,
  ores: (item) => ores[item] ?? [],
});
const row = (rows: { item: string }[], item: string) => rows.find((each) => each.item === item);

test("needs from two places are added up before rounding", async () => {
  const plan = await planBuild(
    { targets: [{ item: "machine", count: 1 }] },
    book([
      recipe("crafting", [["frame", 1], ["screw", 3]], [["machine", 1]]),
      recipe("crafting", [["screw", 3], ["plate", 2]], [["frame", 1]]),
      recipe("crafting", [["rod", 1]], [["screw", 4]]),
    ]),
  );
  expect(plan.steps.map((step) => [step.item, step.times])).toEqual([["screw", 2], ["frame", 1], ["machine", 1]]);
  expect(row(plan.raw, "rod")).toMatchObject({ need: 2, have: 0 });
  expect(plan.extra).toEqual([{ item: "screw", count: 2 }]);
});

test("each owned stack is used once, whatever asks for it", async () => {
  const plan = await planBuild(
    { targets: [{ item: "box", count: 1 }], stock: new Map([["oak", 3], ["spruce", 2]]) },
    book([recipe("crafting", [[["oak", "spruce"], 4], ["lid", 1]], [["box", 1]]), recipe("crafting", [["spruce", 3]], [["lid", 1]])]),
  );
  expect(row(plan.raw, "oak")).toMatchObject({ need: 4, have: 4 });
  expect(row(plan.raw, "spruce")).toMatchObject({ need: 3, have: 1 });
});

test("a target is made even when one is owned", async () => {
  const plan = await planBuild({ targets: [{ item: "box", count: 1 }], stock: new Map([["box", 1]]) }, book([recipe("crafting", [["oak", 4]], [["box", 1]])]));
  expect(plan.steps[0]).toMatchObject({ item: "box", times: 1 });
});

test("tools are needed once and buckets come back", async () => {
  const plan = await planBuild(
    { targets: [{ item: "brick", count: 5 }], stock: new Map([["hammer", 1]]) },
    book([recipe("crafting", [["clay", 2], ["hammer", 1, { kept: true }], ["water", 1, { leaves: "bucket" }]], [["brick", 1]])]),
  );
  expect(plan.tools).toEqual([{ item: "hammer", need: 1, have: 1 }]);
  expect(plan.back).toEqual([{ item: "bucket", count: 5 }]);
});

test("a bucket that comes back is made once per batch", async () => {
  const plan = await planBuild(
    { targets: [{ item: "wall", count: 100 }] },
    book([recipe("crafting", [["mud", 1, { leaves: "bucket" }]], [["wall", 1]]), recipe("crafting", [["bucket", 1], ["dirt", 1]], [["mud", 1]]), recipe("crafting", [["iron", 3]], [["bucket", 1]])]),
  );
  expect(plan.reused).toEqual([{ item: "bucket", uses: 100, need: 16 }]);
  expect(row(plan.raw, "iron")).toMatchObject({ need: 48 });
});

test("a recipe whose parts nothing makes comes after one that works", async () => {
  const recipes = [recipe("crafting", [["relic", 1]], [["brick", 4]]), recipe("smelting", [["clay", 1]], [["brick", 1]]), recipe("crafting", [["mud", 1]], [["clay", 1]])];
  const ask = (list: Recipe[], stock?: Map<string, number>) => planBuild({ targets: [{ item: "brick", count: 4 }], ...(stock && { stock }) }, book(list));
  expect((await ask(recipes)).raw).toMatchObject([{ item: "mud", need: 4 }]);
  expect((await ask(recipes, new Map([["relic", 1]]))).raw).toMatchObject([{ item: "relic", need: 1, have: 1 }]);
  expect((await ask(recipes.slice(0, 1))).raw).toMatchObject([{ item: "relic", need: 1 }]);
});

test("a loop ends in a raw item", async () => {
  const plan = await planBuild(
    { targets: [{ item: "a", count: 9 }] },
    book([recipe("crafting", [["b", 1]], [["a", 9]]), recipe("crafting", [["a", 9]], [["b", 1]])]),
  );
  expect(plan.raw).toMatchObject([{ item: "b", need: 1 }]);
});

test("planning stops at basic materials unless told to go on", async () => {
  const recipes = book([recipe("crafting", [["iron", 2]], [["gear", 1]]), recipe("smelting", [["ore", 1]], [["iron", 1]])], { iron: ["ingotIron"], ore: ["oreIron"] });
  const stopped = await planBuild({ targets: [{ item: "gear", count: 1 }] }, recipes);
  expect(stopped.raw).toMatchObject([{ item: "iron", need: 2, why: "a basic material" }]);
  const further = await planBuild({ targets: [{ item: "gear", count: 1 }], expand: ["iron"] }, recipes);
  expect(further.raw).toMatchObject([{ item: "ore", need: 2 }]);
});

test("a choice wins, by map or by ID, and a wrong one is an error", async () => {
  const slow = recipe("gregtech:gt.recipe.lathe", [["bolt", 1]], [["screw", 1]], { ticks: 100, eut: 4 });
  const recipes = book([recipe("crafting", [["bolt", 2]], [["screw", 1]]), slow]);
  const ask = (choice?: string) => planBuild({ targets: [{ item: "screw", count: 1 }], ...(choice && { choose: { screw: choice } }) }, recipes);
  expect((await ask()).raw[0]!.need).toBe(2);
  expect((await ask("lathe")).raw[0]!.need).toBe(1);
  expect((await ask(slow.id)).raw[0]!.need).toBe(1);
  expect(ask("mixer")).rejects.toThrow("no usable recipe mixer");
});

test("recipes that can't be used aren't", async () => {
  const plan = await planBuild({ targets: [{ item: "x", count: 1 }] }, book([recipe("crafting", [["y", 1]], [["x", 1]], { flags: ["disabled"] })]));
  expect(plan.raw).toMatchObject([{ item: "x", need: 1, why: "nothing readable makes it" }]);
});

test("chances are averaged, and whole crafts rounded up", async () => {
  const plan = await planBuild({ targets: [{ item: "dust", count: 3 }] }, book([recipe("gregtech:x", [["ore", 1]], [["dust", 1, 5000]], { ticks: 1, eut: 2 })]));
  expect(plan.steps[0]).toMatchObject({ times: 6, makes: 3 });
});

test("three coke ovens keep up with four blast furnaces", async () => {
  const recipes = book([
    recipe("gregtech:gt.recipe.primitiveblastfurnace", [["iron", 1], ["coke", 2]], [["steel", 1], ["ash", 2]], { ticks: 4800, eut: 0 }),
    recipe("gregtech:gt.recipe.cokeoven", [["coal", 1]], [["coke", 1]], { ticks: 1800, eut: 0 }),
  ]);
  const [steel, coke] = await planRate({ item: "steel", machines: 4, make: ["coke"] }, recipes);
  expect(steel).toMatchObject({ perHour: 60, uses: [{ item: "iron", perHour: 60 }, { item: "coke", perHour: 120 }] });
  expect(coke!.machines).toBeCloseTo(3);
  const withCoal = book([recipe("gregtech:bbf", [["iron", 1], ["coal", 4]], [["steel", 1]], { ticks: 7200, eut: 0 }), ...(await recipes.make("steel")), ...(await recipes.make("coke"))]);
  expect((await planRate({ item: "steel", machines: 4, make: ["coke"] }, withCoal)).map((rate) => rate.item)).toEqual(["steel", "coke"]);
  expect(planRate({ item: "steel", machines: 1, make: ["wood"] }, recipes)).rejects.toThrow("Nothing in the chain uses wood");
});
