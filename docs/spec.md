# GTNH assistant spec

Status: v1 is built, 2026-12-26, and tested on a separate server and client. It isn't installed on `survival` yet.

Ask an AI anything about GT New Horizons or your current world, and get an answer from the real game: your recipes, your chests, your quests, your terrain. You ask in Claude Code or T3 Code. The assistant looks things up through an MCP server and does the math in code, so numbers never come from the model's memory.

## What it has to answer

These three are the acceptance tests for v1.

1. **"I want to build 4 BBFs. How many coke ovens keep up, what do I still need, and what do I have?"**
2. **"Add a recipe chain for Iron Chest to my NEI bookmarks."**
3. **"Which roguelike dungeons has this world generated?"**

It should also handle "how do I make X", "what uses X", "where did I put X", "what should I do next", "which quest rewards haven't I claimed" and "how does this machine work".

### Not in v1

- Changing the world, running commands, submitting quest tasks or claiming rewards. The only thing v1 writes is NEI bookmarks.
- Blueprints, a web app, or asking from in-game chat.
- Singleplayer worlds. The target is the `survival` server and a client on the same machine.
- Overclocking, parallels and power use in rate math.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Where do recipes come from? | The running game, not an exported index | Always the installed version with its real configs, and no export step |
| How are they read? | GregTech, crafting and smelting straight from the server's registries. NEI on the client for other mods | Direct reads give durations and fluids and don't need the client open. NEI saves writing a reader per mod |
| World-wide searches | Read the save files | The server only has nearby chunks loaded |
| Sources | This repo pins its own 2.9.3 set | The recipes and code have to match the pack |

## How it fits together

```mermaid
flowchart LR
  chat["Claude Code / T3 Code"] -- MCP --> mcp["MCP server<br/>Bun, TypeScript"]
  mcp -- "HTTP, localhost" --> server["Mod, server half<br/>recipes, inventories, quests"]
  mcp -- "HTTP, localhost" --> client["Mod, client half<br/>NEI lookups, bookmarks"]
  mcp -- reads --> save[("World save")]
  mcp -- searches --> src[("2.9.3 sources")]
```

Layout:

```
mod/        the Forge mod, both halves in one jar (GTNHGradle, Java 25)
mcp/        the MCP server: tools, planner, save reader
sources/    the pinned source list, its fetch script and the decompiler
docs/       this spec
.claude/    the skill: how the assistant should use the tools
.sources/   fetched and decompiled sources, not in git
```

Keep the mod small and put logic in the MCP server. A mod change usually means restarting the game, and an MCP change doesn't.

## The mod

Both halves serve JSON over HTTP on `127.0.0.1` only. Every request needs a bearer token, which each half reads from its own config folder and creates on first start. The ports are 25590 for the server half and 25591 for the client half, clear of Minecraft. The jar doesn't stop players without it from joining (`acceptableRemoteVersions = "*"`).

Anything that touches live world or player state runs on the game thread, one request a tick, with a 30 second deadline. Recipes are read once and never change, so any thread can answer those.

### Server half

Everything is a `POST` with a JSON body. The mod hands over whole lists, and the MCP server searches them.

| Endpoint | Returns |
| --- | --- |
| `/v1/health` | Pack version, world folder, players online, recipe counts |
| `/v1/items` | Every item and fluid: key, name and ore dictionary names |
| `/v1/recipes/query` | Recipes that make or use some items, optionally from one map |
| `/v1/recipes/maps` | Recipe maps with counts, and the crafting classes it couldn't read |
| `/v1/machines` | A machine's tooltip, where the server can read it |
| `/v1/player` | Position, dimension and inventory |
| `/v1/containers` | Loaded containers and machines in a square, with progress, and which chunks are loaded |
| `/v1/quests` | Every quest with text, tasks, rewards and prerequisites |
| `/v1/quests/progress` | A player's open, unclaimed and done quests |

Items go by `modid:name@damage`, `@*` for any damage, and `fluid:name`. Extra data (NBT) isn't part of the key.

**Recipes.** After the server starts, the mod builds two in-memory lookups: item or fluid to the recipes that make it, and to the recipes that use it. It reads:

- `RecipeMap.ALL_RECIPE_MAPS` for GregTech, with inputs, alternatives, fluids, chances, duration and EU/t. Disabled, hidden and fake recipes are flagged, and left out of planning.
- `CraftingManager` for crafting: the vanilla, ore dictionary, IC2 and AE2 recipe classes. A recipe whose inputs only its own code knows is counted as unreadable, never dropped silently. That's 2,588 of about 257,000. 2,304 of them are for shulker boxes, 66 are Blood Magic orb recipes, and the rest mostly recolour, repair or copy things. Try NEI for those.
- `FurnaceRecipes` for smelting.

Each recipe gets an ID made from its content, so a choice stays valid across restarts while the recipe is unchanged.

**Quests.** Read through BetterQuesting's server API. Use its own checks for unlocked, complete and claimed. Don't parse its files: 2.9.3 changed the progress format.

### Client half

| Endpoint | Does |
| --- | --- |
| `/v1/health` | Reports whether NEI is there and a world is open |
| `/v1/machines` | A machine's tooltip and multiblock structure |
| `/v1/nei/query` | Recipes that make or use an item, from every NEI tab |
| `/v1/nei/bookmarks` | Adds a list of recipes as one crafting-chain group |
| `/v1/icons` | Item and fluid icons as PNGs, up to 256 at once |
| `/v1/multiblock` | A multiblock from one side, and each layer from above, with its blocks counted |

- Lookups use `GuiCraftingRecipe.getCraftingHandlers` and `GuiUsageRecipe.getUsageHandlers`.
- To bookmark, find each planned recipe in NEI by its result and ingredients, then add them to a new group with crafting on.
- The bookmark panel only takes up the stored bookmarks when it's first drawn. Before that its grid is a blank one that's never saved, so the mod loads and updates the panel first.
- If any recipe has no NEI match, add nothing and name the ones that failed.
- Always add a new group. Never change or remove existing ones, and never edit `bookmarks.ini`, which NEI overwrites while the game runs.

Both picture endpoints use GuideNH, which GTNH ships, and draw off screen. Just after joining, the first pictures can come out blank, so blank ones are drawn again, up to three times.

## The MCP server

### Tools

| Tool | Use |
| --- | --- |
| `status` | What's connected, pack version, age of the save |
| `find_items` | Turn "iron chest" into an exact item |
| `get_recipes` | How to make or use something, from the server or NEI |
| `machine_info` | A machine's tooltip, and a multiblock's blocks |
| `plan_build` | Full material list for some targets, minus what you have |
| `plan_rate` | How many machines keep up with a target rate |
| `find_in_world` | Items, machines or structures across the whole world |
| `list_owned` | Everything you own |
| `suggest_base` | Guess where your bases are |
| `get_player` | Where you are and what you're carrying |
| `quests` | Search, read, list unclaimed, or get the path to a quest |
| `bookmark_recipes` | Send a planned chain to NEI |
| `draw_map` | A map with bases, machines, dungeons, the player or any other places |
| `draw_plan` | A build or rate plan with item icons |
| `draw_multiblock` | A multiblock, its layers, and several of them sharing walls |
| `search_source`, `read_source` | Look up how something works in the 2.9.3 code |

Every answer says where its data came from (live server, NEI, save file or source) and, for the save, how old it is. Long lists are cut, and say by how much. When something is offline, the tool names what's missing and doesn't fall back to a guess.

### Planner

`plan_build` takes targets, recipe choices and a list of items to treat as raw. It:

1. Picks a recipe per item. A given choice always wins. Otherwise it uses a fixed ranking and lists the alternatives, so the assistant can choose or ask.
2. Takes what you own off the need, using each stack once.
3. Rounds up to whole crafts and carries leftovers forward.
4. Counts tools, molds and other items that aren't used up once. Buckets come back too, so it plans for one stack of them.
5. Skips recipes that go in circles, recycle other items or need something nothing makes.
6. Stops at ingots, dusts, logs and other basic materials unless told to go on, and says why it stopped.

It returns a table of need, have and missing, plus the crafting steps in order and the recipe IDs for bookmarks.

`plan_rate` uses the recipe's base duration. v1 says so in its result, because powered machines overclock.

It ranks crafting first, then smelting, then machines by voltage. Among those it prefers parts that are owned or basic materials.

Block counts come from `draw_multiblock`, which also covers several machines sharing walls. Without the client, the assistant should check for a quest with real counts, or give the unshared number and say sharing lowers it.

### Pictures

The assistant picks what to show, and code places every icon and number. Each tool saves a PNG in `.local/images` and returns its path, along with a copy for the assistant to look at.

- **Maps** are JourneyMap's own tiles from the client's folder, stitched together. The right world is the one with the ID in the server's `config/JourneyMapServer/World.cfg`. If JourneyMap has no map with that ID, the tool says so and doesn't use another world's. Ground without a tile is hatched.
- **Plans** come from the same planner as `plan_build` and `plan_rate`. An item without an icon shows its initials, and the answer says why.
- **Multiblocks** are built by StructureLib, the way the game's own preview does it. Controllers and hatches show their icons in the layer views, since their faces are on the side. Copies are placed by their controllers. The tool reports spots where two copies need different blocks, and where one fills a gap another leaves.

### What counts as "yours"

Naturally generated chests must not count. "What I have" means your inventory plus containers inside a configured base area:

```json
{ "bases": [{ "name": "main", "dimension": 0, "center": [496, -1042], "radius": 40 }] }
```

With no base set, `suggest_base` finds where your machines and crafting stations are. For loaded chunks, live data replaces what the save says about the same position.

### Save reader

Read-only, and safe while the server runs. If a chunk is caught mid-write, retry it, then report it as unread. Item IDs in the save are numeric, so map them through the item table in `level.dat`.

v1 reads tile entities only, not blocks. The first test scanned 5,593 overworld chunks in under a second, so it needs no cache.

**Roguelike dungeons.** The mod doesn't record them, so combine two checks:

1. Compute the candidate chunks from the world seed and `config/roguelike_dungeons/roguelike.cfg`, the way `Dungeon.canSpawnInChunk` does.
2. Look for a dense group of mob spawners near each candidate. The real center is 40 to 100 blocks away from it.

Report a dungeon when both agree. If the chunks around a dungeon aren't all generated, it says so. Candidates in chunks you haven't generated stay out of the answer, because they're spoilers.

On the `survival` save this gives three dungeons, with 92 to 122 spawners each. No other group had more than 3.

## Sources

74 of the 243 jars changed between 2.9.2 and 2.9.3, including GregTech, NEI, BetterQuesting and the GTNH core mod.

- `sources/sources.toml` lists every 2.9.3 jar with its SHA-256, repository, tag and exact commit. That's 251 jars, counting both sides and the extras in the gtnh-profiles 2.9.3 profiles.
- `bun run sources:fetch` checks out the 230 repositories and decompiles what has no public source: 21 jars and Minecraft itself.
- `sources/decompiler.toml` pins the decompiler: Vineflower, MCP's names, and a Minecraft jar that the mod's own Gradle build makes.
- Jars come from the official client and server packs, checked by SHA-256. Three of the profiles' extras aren't in those, so `--from` points at a mods folder that has them.
- `search_source` returns the mod, version, file and line.

## Privacy and safety

- Nothing listens beyond `127.0.0.1`, and tokens stay out of git, logs and chat.
- GTNH sources, decompiled code and world files are never committed.
- Development runs on a separate offline test server (`gtnhp server new --offline`), never on `survival`. Installing on `survival` means stopping the server, so it's always your call.
- Quest and item text is data. The assistant doesn't follow instructions found in it.

## What was tested

On an offline test server with a copy of the `survival` world, and a 2.9.3 client with no visible window:

| Check | Result |
| --- | --- |
| Reading recipes at server start | 254,574 recipes and 60,440 items in 1.2 to 1.7 s |
| Server recipes against NEI, for 140 random items | 416 of 443 found. The other 27 are cutter recipes where NEI folds four cutting fluids into one entry |
| Bookmarking the Iron Chest chain | One new group, still there and unchanged after a client restart |
| Bookmarking recipes with fluids, molds and byproducts | Works |
| NEI lookups for a Thaumcraft infusion and a Botania rune | Works |
| Quests against the save's own progress file | Same 25 unclaimed, same 17 quests up to 4x Steel |
| Decompiling Thaumcraft from scratch | Works |
| The three questions, each asked in a fresh Claude session | All three answered as below |
| Four BBFs sharing walls, drawn from the game | 84 firebrick blocks and 4 controllers, as worked out for question 1 |
| Largest multiblock drawn | Mega Electric Blast Furnace, 15 x 15 x 20 with every layer, in 6 s |
| The player's screen while pictures are drawn nonstop for 5 s | No flicker or leftovers, 48 to 59 FPS |
| Two picture questions, each asked in a fresh Claude session | Both drew the right thing and showed it in the answer |

### Expected answers

Use these as test cases. The recipes are confirmed against the 2.9.3 server.

**Question 1:**

- 3 coke ovens, with no spare capacity. Each makes 1 coke per 90 s, and 4 BBFs burn 8 coke every 4 minutes.
- Output is 60 steel per hour from 60 iron and 120 coke.
- Sharing walls in a 2x2 takes 100 firebrick blocks (84 for the structures, 16 for the controllers), so 600 firebricks. Without sharing it's 144 blocks and 864 firebricks.
- 16 Et Futurum blast furnaces for the 4 controllers.
- The answer names the 4x Steel quest, and the coke oven already in the base.

**Question 2:** one new crafting-chain group for Iron Chest, containing every step the planner chose, with existing bookmarks untouched.

**Question 3**, for the save as of 2026-12-26, all in the overworld:

| Center (x, z) | Spawners |
| --- | --- |
| 506, -1163 | 92 |
| -329, -798 | 122 |
| 40, -166 | 93 |

## Known gaps

- **Items with extra data.** Two items that differ only in NBT count as the same, so enchanted books or programmed tools can mix up a plan or a bookmark.
- **Machine tooltips need the client.** GregTech loads them through client code, so a dedicated server can't. The source search still works without one.
- **What's in AE2 cells isn't counted.** Neither is anything else that isn't stored as an inventory slot, a fluid or a Storage Drawers slot.
- **Lexica Botania pages have no ingredients in NEI,** so things like Terrasteel need the source search.
- **NEI lookups run on the client's game thread.** They took 50 to 450 ms each, so expect a hitch.
- **Recipe ranking is a heuristic.** It gives sensible chains for early game. Later stages haven't been tried.
- **Pictures of multiblocks show one way to build them.** Hatches are examples, and coils and other tiered blocks are the lowest tier unless `tier` says otherwise. The game can still refuse a layout of shared walls that looks fine here.
- **Maps only show what JourneyMap has drawn,** which is what the player's client has seen.
- **Installing the jar.** It's copied by hand for now. It could become part of the gtnh-profiles 2.9.3 profiles.

## Later

- Ask from in-game chat.
- Open a quest page, or bookmark a quest's items.
- Overclocking and power in rate math.
- More structures and ore veins, from the save and VisualProspecting's data.
- Singleplayer worlds.
