// Works out what a build needs. No game access of its own, so it can be tested with made-up recipes.
import type { Input, Output, Recipe } from "./api.ts";

/** What the planner asks about items. */
export type Book = {
  /** Every recipe that makes an item. */
  make(item: string): Promise<Recipe[]>;
  name(item: string): string;
  /** Ore dictionary names. */
  ores(item: string): readonly string[];
};

export type Target = { item: string; count: number };
export type Request = {
  targets: Target[];
  /** By item: a recipe's ID, a recipe map such as `crafting`, or `raw` to stop there. */
  choose?: Record<string, string>;
  /** Items to make even though planning stops at them by default, such as an ingot. */
  expand?: string[];
  /** What's owned. */
  stock?: ReadonlyMap<string, number>;
};

export type Step = {
  item: string;
  recipe: Recipe;
  times: number;
  /** How many of `item` that makes. */
  makes: number;
  /** What each input was filled with, for the whole step. */
  uses: { item: string; count: number }[];
  others: number;
};
export type Need = { item: string; need: number; have: number };
export type Raw = Need & { why: string; suggestion?: Recipe };
export type Plan = {
  /** In the order to make them. */
  steps: Step[];
  raw: Raw[];
  /** Everything needed at any level, made or not. */
  all: Need[];
  /** Needed, and not used up. */
  tools: Need[];
  /** Empty buckets and the like. */
  back: Target[];
  /** Parts that come back, so that fewer than `uses` of them do. */
  reused: { item: string; uses: number; need: number }[];
  /** Made and not needed: rounding and byproducts. */
  extra: Target[];
};

/** Recipe maps that take things apart, or that only fill containers. Not how anyone makes an item on purpose. */
const ODD_MAPS = /arcfurnace|fluidextractor|disassembler|unpackager|packager|replicator|scrapbox|eyeofharmony|massfab|canner|recycl|implosion/i;
const STORAGE = /^(block|nugget|dustSmall|dustTiny|crate)/;
/** Where planning stops: materials you mine, smelt or grind in bulk rather than craft for one build. */
/** Metal, not the fired clay that also goes by `ingot`. */
const INGOT = /^ingot(?!.*([Bb]rick|[Cc]lay))/;
const MATERIAL = /^(ingot(?!.*([Bb]rick|[Cc]lay))|gem|dust|ore|rawOre|crushed|log|sand|cobblestone|stone|nugget|crop|itemClay|itemFlint)([A-Z0-9]|$)/;
/** Filled in the world, not crafted. */
const FILLED = /^(bucketWater|bucketLava|bucketMilk|listAllwater)$/;
const ORE_LIKE = /^(ore|rawOre|dust|crushed|cluster|itemClay)/;

const usable = (recipe: Recipe) => !recipe.flags?.length;
const expected = (part: Input | Output) => (part.count * (part.chance ?? 10000)) / 10000;
/** GregTech's voltage tier: 0 is ULV, 1 is LV. */
export const tierOf = (eut: number) => Math.max(0, Math.ceil(Math.log(Math.abs(eut) / 8) / Math.log(4)));

export const shortMap = (map: string) => map.replace(/^gregtech:(gt\.recipe\.|gtpp\.recipe\.|bw\.recipe\.)?/, "");

const ODD = 300;

/** How odd a way to make `item` this is. The lowest wins, and from ODD up it's no recipe to pick unasked. */
export function rank(recipe: Recipe, item: string, book: Book, stock: ReadonlyMap<string, number>): number {
  let score = 0;
  if (recipe.map === "smelting") {
    score += 1;
    // Smelting a spring into an ingot is recycling. Smelting its dust or ore isn't.
    if (book.ores(item).some((ore) => INGOT.test(ore))) {
      const from = recipe.inputs[0]?.options.flatMap((option) => book.ores(option)) ?? [];
      if (!from.some((ore) => ORE_LIKE.test(ore))) score += ODD;
    }
  } else if (recipe.map !== "crafting") {
    score += 10 + 6 * tierOf(recipe.eut ?? 0);
  }
  if (ODD_MAPS.test(recipe.map)) score += ODD;
  if (/macerator|hammer$/.test(recipe.map) && !recipe.inputs.some((input) => input.options.some((option) => book.ores(option).some((ore) => ORE_LIKE.test(ore))))) score += ODD;
  const used = recipe.inputs.filter((input) => !input.kept);
  if (used.length === 1 && used[0]!.options.some((option) => book.ores(option).some((ore) => STORAGE.test(ore)))) score += ODD;
  if (used.length === 0) score += ODD;
  if (used.some((input) => input.leaves)) score += 5;
  if (recipe.outputs[0]?.item !== item) score += 30;
  if ((recipe.outputs.find((output) => output.item === item)?.chance ?? 10000) < 10000) score += 30;
  // Parts to mine or already owned beat parts that need crafting themselves.
  score += 2 * used.filter((input) => !input.options.some((option) => stock.get(option) || option.startsWith("fluid:") || book.ores(option).some((ore) => MATERIAL.test(ore)))).length;
  const owned = used.filter((input) => input.options.some((option) => (stock.get(option) ?? 0) > 0)).length;
  return score + used.length * 0.1 - (used.length ? (3 * owned) / used.length : 0);
}

export const matchesChoice = (recipe: Recipe, choice: string) => recipe.id === choice || recipe.map === choice || shortMap(recipe.map) === choice;

/** The recipes for `item`, the best first, without the ones that can't be used. */
export async function ranked(item: string, book: Book, stock: ReadonlyMap<string, number>): Promise<{ recipe: Recipe; score: number }[]> {
  const all = (await book.make(item)).filter((recipe) => usable(recipe) && !recipe.inputs.some((input) => !input.kept && input.options.includes(item)));
  return all.map((recipe) => ({ recipe, score: rank(recipe, item, book, stock) })).sort((a, b) => a.score - b.score);
}

export const MOST_ITEMS = 500;
/** How many of something that comes back to plan for: a stack of buckets. */
const BATCH = 16;

export async function planBuild(request: Request, book: Book): Promise<Plan> {
  const { targets, choose = {}, expand = [], stock: owned = new Map() } = request;
  const wanted = new Set(targets.map((target) => target.item));

  // First pick a recipe for every item, so that each is worked out after everything that uses it.
  type Node = { recipe?: Recipe; picks: string[]; others: number; why: string; suggestion?: Recipe };
  const nodes = new Map<string, Node>();
  const order: string[] = [];
  const path = new Set<string>();

  /** Which of an input's options to go for: a chosen one, then the one there's most of. */
  const pick = (input: Input): string => {
    const chosen = input.options.find((option) => choose[option] || expand.includes(option));
    if (chosen) return chosen;
    let best = input.options[0]!;
    if (input.kept) best = input.options.find((option) => !/^Single Use/.test(book.name(option))) ?? best;
    for (const option of input.options) if ((owned.get(option) ?? 0) > (owned.get(best) ?? 0)) best = option;
    return best;
  };

  const isGettable = async (recipe: Recipe): Promise<boolean> => {
    for (const input of recipe.inputs) {
      if (input.kept) continue;
      const item = pick(input);
      if (item.startsWith("fluid:") || owned.get(item) || choose[item] || book.ores(item).some((ore) => MATERIAL.test(ore))) continue;
      if (!(await book.make(item)).some(usable)) return false;
    }
    return true;
  };

  const visit = async (item: string): Promise<void> => {
    if (nodes.has(item)) return;
    const node: Node = { picks: [], others: 0, why: "" };
    const choice = choose[item];
    if (nodes.size >= MOST_ITEMS) node.why = `the plan stops at ${MOST_ITEMS} items`;
    else if (choice === "raw") node.why = "you said so";
    else {
      path.add(item);
      const options = await ranked(item, book, owned);
      const picked = choice === undefined ? options : options.filter(({ recipe }) => matchesChoice(recipe, choice));
      if (choice !== undefined && !picked.length) throw new Error(`${book.name(item)} (${item}) has no usable recipe ${choice}`);
      const asked = choice !== undefined || wanted.has(item) || expand.includes(item);
      const best = picked[0];
      if (!best) node.why = "nothing readable makes it";
      else if (!asked && item.startsWith("fluid:")) node.why = "a fluid";
      else if (!asked && book.ores(item).some((ore) => MATERIAL.test(ore))) node.why = "a basic material";
      else if (!asked && book.ores(item).some((ore) => FILLED.test(ore))) node.why = "filled in the world, so you need the container";
      else if (!asked && best.score >= ODD) node.why = "only made by recycling, filling or unpacking";
      else {
        // One that needs something this is for would go round in circles.
        const straights = picked.filter(({ recipe }) => !recipe.inputs.some((input) => !input.kept && path.has(pick(input))));
        // Nor is one much use when nothing makes what it needs. That's fine for a pearl or a hide, if there's no other way.
        let straight = straights[0];
        for (const each of straights.slice(0, 10)) {
          if (each.score >= ODD && straight!.score < ODD) break;
          if (await isGettable(each.recipe)) {
            straight = each;
            break;
          }
        }
        if (straight && (asked || straight.score < ODD)) {
          node.recipe = straight.recipe;
          node.others = options.length - 1;
          node.picks = straight.recipe.inputs.map(pick);
          for (const [i, input] of straight.recipe.inputs.entries()) if (!input.kept) await visit(node.picks[i]!);
        } else node.why = "its recipes need something it's used for";
      }
      if (!node.recipe && best) {
        node.suggestion = best.recipe;
        node.others = options.length - 1;
      }
      path.delete(item);
    }
    nodes.set(item, node);
    order.push(item);
  };
  for (const { item } of targets) await visit(item);

  // Then go from the targets down. Everything that uses an item comes before it.
  const left = new Map(owned);
  const needs = new Map<string, Need>();
  const tools = new Map<string, Need>();
  const todo = new Map<string, number>();
  const back = new Map<string, number>();
  const spare = new Map<string, number>();
  const bump = (map: Map<string, number>, item: string, count: number) => map.set(item, (map.get(item) ?? 0) + count);
  for (const { item, count } of targets) bump(todo, item, count);

  const take = (options: string[], first: string, count: number): number => {
    let taken = 0;
    for (const option of [first, ...options]) {
      const some = Math.min(count - taken, left.get(option) ?? 0);
      if (some > 0) {
        left.set(option, left.get(option)! - some);
        taken += some;
      }
    }
    return taken;
  };

  const steps: Step[] = [];
  const raw: Raw[] = [];
  const reused: Plan["reused"] = [];
  for (const item of order.toReversed()) {
    const node = nodes.get(item)!;
    let missing = todo.get(item) ?? 0;
    // What the later steps hand back does for the next craft.
    const returned = back.get(item) ?? 0;
    if (returned > 0 && missing > BATCH && !wanted.has(item)) {
      const enough = Math.max(BATCH, missing - returned);
      reused.push({ item, uses: missing, need: enough });
      const need = needs.get(item);
      if (need) needs.set(item, { ...need, need: need.need - (missing - enough) });
      missing = enough;
    }
    // A byproduct of an earlier step counts too.
    const byproduct = Math.min(missing, spare.get(item) ?? 0);
    if (byproduct > 0) {
      missing -= byproduct;
      bump(spare, item, -byproduct);
    }
    if (!node.recipe) {
      const need = needs.get(item);
      if (need || missing > 0) raw.push({ ...(need ?? { item, need: missing, have: 0 }), why: node.why, suggestion: node.suggestion });
      continue;
    }
    if (missing <= 0) continue;
    const { recipe } = node;
    const each = recipe.outputs.filter((output) => output.item === item).reduce((sum, output) => sum + expected(output), 0);
    const times = Math.ceil(missing / each - 1e-9);
    const uses: Step["uses"] = [];
    for (const [i, input] of recipe.inputs.entries()) {
      const first = node.picks[i];
      if (first === undefined) continue;
      if (input.kept) {
        const have = input.options.reduce((sum, option) => sum + (owned.get(option) ?? 0), 0);
        const before = tools.get(first)?.need ?? 0;
        tools.set(first, { item: first, need: Math.max(before, input.count), have });
        continue;
      }
      const count = Math.ceil(expected(input) * times - 1e-9);
      uses.push({ item: first, count });
      const have = take(input.options, first, count);
      const need = needs.get(first) ?? { item: first, need: 0, have: 0 };
      needs.set(first, { item: first, need: need.need + count, have: need.have + have });
      bump(todo, first, count - have);
      if (input.leaves) bump(back, input.leaves, count);
    }
    for (const output of recipe.outputs) if (output.item !== item) bump(spare, output.item, Math.floor(expected(output) * times));
    bump(spare, item, Math.floor(each * times - missing + 1e-9));
    steps.push({ item, recipe, times, makes: Math.floor(each * times + 1e-9), uses, others: node.others });
  }
  const listed = (map: Map<string, number>) => [...map].filter(([, count]) => count > 0).map(([item, count]) => ({ item, count }));
  return { steps: steps.reverse(), raw, all: [...needs.values()], tools: [...tools.values()], back: listed(back), reused, extra: listed(spare) };
}

export type RateRequest = {
  item: string;
  /** Machines running, or how many of `item` an hour. */
  machines?: number;
  perHour?: number;
  choose?: Record<string, string>;
  /** Inputs to work out machines for too. */
  make?: string[];
};
export type Rate = {
  item: string;
  recipe: Recipe;
  perHour: number;
  /** How many each machine makes in an hour. */
  each: number;
  /** Before rounding up. */
  machines: number;
  uses: { item: string; perHour: number }[];
  byproducts: { item: string; perHour: number }[];
};

/** How many machines keep up, at the recipe's own speed. */
export async function planRate(request: RateRequest, book: Book): Promise<Rate[]> {
  const { choose = {}, make = [] } = request;
  const out: Rate[] = [];
  const demand = new Map<string, number>();
  const queue = [request.item];
  const pickOption = (input: Input) => input.options.find((option) => make.includes(option) || choose[option]) ?? input.options[0]!;
  while (queue.length) {
    const item = queue.shift()!;
    const options = await ranked(item, book, new Map());
    const choice = choose[item];
    const fitting = options.filter(({ recipe }) => recipe.ticks && (choice === undefined || matchesChoice(recipe, choice))).map(({ recipe }) => recipe);
    // Asking to make coke means the recipe that burns coke.
    const picked = fitting.find((recipe) => recipe.inputs.some((input) => input.options.some((option) => make.includes(option)))) ?? fitting[0];
    if (!picked) throw new Error(`${book.name(item)} (${item}) has no ${choice ? `recipe ${choice}` : "machine recipe"}`);
    const runs = 72000 / picked.ticks!;
    const each = picked.outputs.filter((output) => output.item === item).reduce((sum, output) => sum + expected(output), 0) * runs;
    const perHour = item === request.item ? (request.perHour ?? (request.machines ?? 1) * each) : demand.get(item)!;
    const machines = perHour / each;
    const uses = picked.inputs.filter((input) => !input.kept && input.options.length).map((input) => ({ item: pickOption(input), perHour: expected(input) * runs * machines }));
    const byproducts = picked.outputs.filter((output) => output.item !== item).map((output) => ({ item: output.item, perHour: expected(output) * runs * machines }));
    out.push({ item, recipe: picked, perHour, each, machines, uses, byproducts });
    for (const use of uses) {
      if (!make.includes(use.item)) continue;
      if (out.some((rate) => rate.item === use.item)) throw new Error(`${book.name(use.item)} is used in two places in this chain. Ask for them separately`);
      demand.set(use.item, (demand.get(use.item) ?? 0) + use.perHour);
      if (!queue.includes(use.item)) queue.push(use.item);
    }
  }
  const missed = make.filter((item) => !out.some((rate) => rate.item === item));
  if (missed.length) {
    const used = out.flatMap((rate) => rate.uses).map((use) => `${book.name(use.item)} (${use.item})`);
    throw new Error(`Nothing in the chain uses ${missed.map((item) => `${book.name(item)} (${item})`).join(", ")}. ${out.map((rate) => `${book.name(rate.item)} is made by recipe ${rate.recipe.id}`).join(", ")}, which uses ${[...new Set(used)].join(", ")}. Choose another recipe by its ID, or fix make`);
  }
  return out;
}
