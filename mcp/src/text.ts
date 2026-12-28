// How answers read. Plain lines take fewer tokens than JSON, and every item comes with its key.
import type { Recipe } from "./api.ts";
import { type Need, type Plan, type Raw, type Rate, shortMap, tierOf } from "./planner.ts";
import type { Dungeons } from "./dungeons.ts";

type Name = (item: string) => string;

export const TIERS = ["ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX"];

export const amount = (count: number, item: string) => (item.startsWith("fluid:") ? `${count} L` : `${count}`);
export const rounded = (value: number) => String(Math.round(value * 100) / 100);

export function duration(seconds: number): string {
  if (seconds < 60) return `${rounded(seconds)} s`;
  if (seconds < 3600) return `${rounded(seconds / 60)} min`;
  return `${rounded(seconds / 3600)} h`;
}

const speed = (recipe: Recipe, name: Name) => {
  if (recipe.map === "smelting") return "";
  const { ticks, eut, special, start, fuel } = recipe;
  const parts = [
    ...(fuel ? [`burns for ${fuel.eu} EU ${fuel.fluid ? `per L of ${name(fuel.fluid)} (${fuel.fluid})` : "each"}`] : []),
    ...(ticks ? [duration(ticks / 20)] : []),
    ...(ticks && eut ? [`${eut} EU/t ${TIERS[tierOf(eut)] ?? ""}`] : []),
    ...(start ? [`needs ${start} EU stored to start`] : []),
    ...(special ? [`special ${special}`] : []),
  ];
  return parts.length ? ` (${parts.join(", ")})` : "";
};

const part = (name: Name, item: string, count: number, chance?: number) => `${amount(count, item)} ${name(item)}${chance === undefined ? "" : ` (${chance / 100}%)`}`;

/** One recipe in a line. */
export function recipeLine(recipe: Recipe, name: Name): string {
  const input = (each: Recipe["inputs"][number]) => {
    const [first] = each.options;
    if (!first) return `${each.count} ${each.ore ?? "?"} (nothing provides it)`;
    const more = each.ore ? ` (any ${each.ore})` : each.options.length > 1 ? ` (or ${each.options.length - 1} others)` : "";
    return part(name, first, each.count, each.chance) + more;
  };
  const used = recipe.inputs.filter((each) => !each.kept).map(input);
  const kept = recipe.inputs.filter((each) => each.kept).map(input);
  const made = recipe.outputs.map((output) => part(name, output.item, output.count, output.chance));
  const flags = recipe.flags?.length ? ` [${recipe.flags.join(", ")}]` : "";
  return `[${recipe.id}] ${shortMap(recipe.map)}: ${used.join(" + ") || "nothing"} -> ${made.join(" + ")}${kept.length ? `; needs but keeps ${kept.join(", ")}` : ""}${speed(recipe, name)}${flags}`;
}

const needLine = (name: Name, { item, need, have }: Need) => {
  const missing = Math.max(0, need - have);
  return `${name(item)} | ${amount(need, item)} | ${amount(have, item)} | ${missing ? amount(missing, item) : "0"} | ${item}`;
};
/** `have` counts anything that fits, such as any log for a recipe that takes any log. */
const table = (rows: string[]) => ["item | need | have (anything that fits) | missing | key", ...rows];

export function planText(plan: Plan, name: Name): string {
  const out: string[] = [];
  const missing = (need: Need) => need.need > need.have;
  const raw = plan.raw.toSorted((a, b) => Number(missing(b)) - Number(missing(a)));
  out.push("## Materials to gather", ...(raw.length ? table(raw.map((each) => needLine(name, each))) : ["Nothing."]));
  const made = plan.all.filter((need) => !plan.raw.some((each) => each.item === need.item));
  if (made.length) out.push("", "## Parts to make (missing ones are in the steps)", ...table(made.map((each) => needLine(name, each))));
  if (plan.tools.length) out.push("", "## Tools, molds and circuits (not used up)", ...table(plan.tools.map((each) => needLine(name, each))));
  out.push("", "## Steps, in order");
  plan.steps.forEach((step, i) => {
    const time = step.recipe.ticks && step.recipe.map !== "crafting" ? `, ${duration((step.recipe.ticks * step.times) / 20)} in one machine` : "";
    const uses = step.uses.map((use) => `${amount(use.count, use.item)} ${name(use.item)}`).join(" + ");
    const others = step.others ? `, ${step.others} other recipes` : "";
    out.push(`${i + 1}. ${amount(step.makes, step.item)} ${name(step.item)} from ${uses} (${step.times}x ${shortMap(step.recipe.map)}${time}; item ${step.item}, recipe ${step.recipe.id}${others})`);
  });
  if (plan.back.length) out.push("", `Comes back while crafting: ${plan.back.map((each) => `${each.count} ${name(each.item)}`).join(", ")}.`);
  for (const { item, uses, need } of plan.reused) out.push(`${name(item)} is used ${uses} times but comes back, so the list has ${need} to work in batches.`);
  if (plan.extra.length) out.push("", `Left over: ${plan.extra.map((each) => `${amount(each.count, each.item)} ${name(each.item)}`).join(", ")}`);
  const stopped = raw.filter((each) => missing(each));
  if (stopped.length) out.push("", "## Why it stops there (use expand or choose to go on)", ...stopped.map((each) => stop(each, name)));
  return out.join("\n");
}

const stop = (raw: Raw, name: Name) => `- ${name(raw.item)}: ${raw.why}${raw.suggestion ? `. Could be ${recipeLine(raw.suggestion, name)}` : ""}`;

export function rateText(rates: Rate[], name: Name): string {
  const out: string[] = [];
  for (const rate of rates) {
    const per = (each: { item: string; perHour: number }) => `${amount(Number(rounded(each.perHour)), each.item)} ${name(each.item)}`;
    const whole = Math.ceil(rate.machines - 1e-9);
    const share = whole ? Math.round((rate.machines / whole) * 100) : 0;
    out.push(
      `${name(rate.item)} (${rate.item}): ${whole} x ${shortMap(rate.recipe.map)}, busy ${share}% of the time (${rounded(rate.machines)} exactly)`,
      `  makes ${rounded(rate.perHour)}/h, each machine ${rounded(rate.each)}/h`,
      `  uses per hour: ${rate.uses.map(per).join(", ") || "nothing"}`,
      ...(rate.byproducts.length ? [`  also makes per hour: ${rate.byproducts.map(per).join(", ")}`] : []),
      `  recipe ${recipeLine(rate.recipe, name)}`,
    );
  }
  out.push("Speeds are the recipes' own. Overclocking, parallels and tier bonuses aren't counted.");
  return out.join("\n");
}

export function dungeonText({ found, empty }: Dungeons, dimension: number): string {
  const lines = found.map((each) => `${each.x}, ${each.z}: ${each.spawners} spawners, y ${each.y[0]} to ${each.y[1]}${each.whole ? "" : ", partly in chunks that aren't generated yet"}`);
  return [
    `${found.length} roguelike dungeons in dimension ${dimension}, by center (x, z):`,
    ...lines,
    ...(empty.length ? [`${empty.length} more places where the seed puts one, but without the spawners: ${empty.map((at) => `${at.x}, ${at.z}`).join("; ")}. The dungeon may not have fit there, or its chunks aren't all generated.`] : []),
  ].join("\n");
}
