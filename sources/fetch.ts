// Fetches what sources.toml pins into `.sources/`: checkouts in `git/`, decompiled Java in `decompiled/`.
//
//   bun run sources:fetch                       fetch and decompile what's missing
//   bun run sources:fetch --from <mods folder>  also look there for jars the official packs don't have
//   bun run sources:fetch --decompile IC2       decompile that one again
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { $ } from "bun";
import { decompileAll } from "./decompile.ts";
import { exists, type Pin, readPins, sourcesDir } from "./pins.ts";

const head = async (dir: string) =>
  (await exists(join(dir, ".git"))) ? (await $`git -C ${dir} rev-parse HEAD`.quiet().nothrow()).stdout.toString().trim() : "";

async function fetchGit(pin: Pin): Promise<"kept" | "downloaded"> {
  const dir = join(sourcesDir, "git", pin.folder!);
  if ((await head(dir)) === pin.commit) return "kept";
  const part = `${dir}.part`;
  await rm(part, { recursive: true, force: true });
  await $`git init -q ${part}`.quiet();
  await $`git -C ${part} remote add origin ${pin.repo}`.quiet();
  await $`git -C ${part} fetch -q --depth 1 origin ${pin.commit}`.env({ ...process.env, GIT_TERMINAL_PROMPT: "0" }).quiet();
  await $`git -C ${part} checkout -q FETCH_HEAD`.quiet();
  await rm(dir, { recursive: true, force: true });
  await rename(part, dir);
  return "downloaded";
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      from: { type: "string", multiple: true, default: [] },
      decompile: { type: "string", multiple: true, default: [] },
    },
  });
  const pins = await readPins();
  await mkdir(join(sourcesDir, "git"), { recursive: true });
  // Two jars can come from one checkout.
  const queue = [...new Map(pins.jars.filter((pin) => pin.kind === "git").map((pin) => [pin.folder!, pin])).values()];
  const counts = { kept: 0, downloaded: 0 };
  const failed: string[] = [];
  const work = async () => {
    for (let pin = queue.shift(); pin; pin = queue.shift()) {
      try {
        counts[await fetchGit(pin)]++;
      } catch (error) {
        failed.push(`${pin.jar}: ${error instanceof $.ShellError ? error.stderr.toString().trim() : String(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  console.log(`Checkouts: ${counts.downloaded} downloaded, ${counts.kept} already here`);
  failed.push(...(await decompileAll(pins.jars, { from: values.from, only: values.decompile })));
  if (failed.length) {
    console.error(`${failed.length} failed:\n  ${failed.join("\n  ")}`);
    process.exit(1);
  }
}
