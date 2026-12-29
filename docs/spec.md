# GTNH assistant spec

Status: v1 is built, 2026-12-26, and tested on a separate server and client. The chat was added on 2026-12-27.

Ask an AI anything about GT New Horizons or your current world, and get an answer from the real game: your recipes, your chests, your quests, your terrain. You ask in the game, Claude Code or T3 Code. The assistant looks things up through an MCP server and does the math in code, so numbers never come from the model's memory.

## What it has to answer

These three are the acceptance tests for v1.

1. **"I want to build 4 BBFs. How many coke ovens keep up, what do I still need, and what do I have?"**
2. **"Add a recipe chain for Iron Chest to my NEI bookmarks."**
3. **"Which roguelike dungeons has this world generated?"**

It should also handle "how do I make X", "what uses X", "where did I put X", "what should I do next", "which quest rewards haven't I claimed" and "how does this machine work".

### Not in v1

- Placing or breaking blocks, making items, running commands, submitting quest tasks or claiming rewards. All it writes is NEI bookmarks, the assistant's pages, the depleted marks on VisualProspecting's map, where the items in your chests are, ServerUtilities' homes and loaded chunks, JourneyMap's waypoints, the video settings, shaders and HUD you click Apply for, and new land with its map when you ask for that. It never teleports you or gives up a claim.
- Blueprints or a web app.
- Servers on another computer.

## Decisions

| Question | Decision | Why |
| --- | --- | --- |
| Where do recipes come from? | The running game, not an exported index | Always the installed version with its real configs, and no export step |
| How are they read? | GregTech, crafting and smelting straight from the server's registries. NEI on the client for other mods | Direct reads give durations and fluids and don't need the client open. NEI saves writing a reader per mod |
| World-wide searches | Read the save files | The server only has nearby chunks loaded |
| Chat in the game | The server half runs Claude Code once per question, and streams the answer to the client over localhost | Nothing extra to keep running. On a server, that's outside of the sandbox some launchers keep the client in. In singleplayer it's inside, and works there too (see [Singleplayer](#singleplayer)) |

## How it fits together

```mermaid
flowchart LR
  chat["Claude Code / T3 Code"] -- MCP --> mcp["MCP server<br/>Bun, TypeScript"]
  game["Chat in the game"] -- "HTTP, localhost" --> server
  server -- "runs chat.ts, which runs Claude Code" --> mcp
  mcp -- "HTTP, localhost" --> server["Mod, server half<br/>recipes, inventories, quests, moving items"]
  mcp -- "HTTP, localhost" --> client["Mod, client half<br/>NEI lookups, bookmarks"]
  mcp -- reads --> save[("World save")]
  mcp -- searches --> src[("2.9.3 sources")]
```

Layout:

```
mod/        the Forge mod, both halves in one jar (GTNHGradle, Java 25)
mcp/        the MCP server: tools, planner, save reader. Also the program behind the chat in the game
sources/    the pinned source list, its fetch script and the decompiler
docs/       this spec
.claude/    the skill: how the assistant should use the tools
.sources/   fetched and decompiled sources, not in git
```

Keep the mod small and put logic in the MCP server. A mod change usually means restarting the game, and an MCP change doesn't.

## The mod

Both halves serve JSON over HTTP on `127.0.0.1` only. Every request needs a bearer token, which each half reads from its own config folder and creates on first start. The one exception is `/v1/chat`, which takes the client's token (see [Chat](#chat)). The ports are 25590 for the server half and 25591 for the client half. The jar doesn't stop players without it from joining (`acceptableRemoteVersions = "*"`).

Anything that touches live world or player state runs on the game thread, one request a tick, with a 30 second deadline. Work that hasn't started by then never runs, so an answer that says nothing was done is true. Recipes are read once and never change, so any thread can answer those.

### Singleplayer

The client runs the world, so it runs the server half too, from when a world opens until it closes. Everything below is the same then, and the "server's folder" is `.minecraft`.

- **Ports.** A server on the same computer may have 25590. Then the singleplayer half takes a free one. The client asks for the port each time, and `config.json` gets it with the next question.
- **Worlds.** Without a `server.properties`, the world is the one in `saves` that was opened last. Each question also says which one is open, so that wins. Its map is in JourneyMap's `sp` folder, by the world's folder name.
- **Pausing.** The game's thread stands still while the menu is open, so requests end after 1.5 seconds with an error that says so. The game saves when it pauses, and the tools that can read the save do that then. The chat's screens don't pause it.
- **Threads.** Claude Code keeps a conversation where it ran. A thread that goes on with a program that's elsewhere, such as after changing where the server runs, starts a new one, with what was said before in front.
- **Sandboxes.** Prism's Flatpak gives the game a home folder in memory, which is gone when it closes. When the home folder is on `tmpfs`, and the player hasn't let the launcher into their `~/.claude`, `Program` starts everything with `gtnh-assistant/.local/home` as its home and without the `XDG_*_HOME` variables, which point elsewhere. Claude Code gets installed and signed in there, and the settings say that this login is only for the game.
- There's no `git` in there. Sources come as archives of the same commits, and plain `grep` searches them.

### Server half

Everything is a `POST` with a JSON body. The mod hands over whole lists, and the MCP server searches them.

| Endpoint | Returns |
| --- | --- |
| `/v1/health` | Pack version, world folder, players online, recipe counts |
| `/v1/items` | Every item and fluid: key, name and ore dictionary names |
| `/v1/recipes/query` | Recipes that make or use some items, optionally from one map |
| `/v1/recipes/try` | How long a machine takes for a recipe, on how much power, and what goes in and comes out, or why it doesn't run. For a generator or a boiler, what it makes out of a fuel and whatever else it needs. With `model`, also the blocks of the machine it tried |
| `/v1/recipes/maps` | Recipe maps with counts, and the crafting classes it couldn't read |
| `/v1/machines` | A machine's tooltip, where the server can read it |
| `/v1/worldgen` | What can generate on each planet: ore veins with layers, heights and weights, small ores, and underground fluids |
| `/v1/biomes` | Every biome by the number the save has for it: name, climate, types, ground and mobs |
| `/v1/rules` | What the world plays by: difficulty, game rules, pollution and the other GregTech settings that change advice |
| `/v1/player` | Position, dimension and inventory |
| `/v1/inspect` | Everything the game keeps about the world, a player, a block or the entities around a place, as NBT, with what saves don't have |
| `/v1/mobs` | The loaded mobs in a square: kind, place, health, owner, who they're after, and whether they're on the surface, under a roof or underground |
| `/v1/watch` | What changed in some blocks, players or mobs each tick, for up to 30 seconds, and how long each tick took |
| `/v1/live` | The fields of a mod's object or class as they are in memory. Read only |
| `/v1/containers` | Loaded containers and machines in a square, with progress, and which chunks are loaded |
| `/v1/storage` | Loaded chests, barrels, drawers and shulker boxes in a square, with contents and room |
| `/v1/storage/move` | Moves items between those and a player |
| `/v1/storage/sort` | Merges and orders the stacks in each chest, as a middle click would |
| `/v1/flows` | What the machines in a square are doing, and which feeds which, through pipes, cables, hoppers, covers and sides that touch |
| `/v1/storage/kinds` | The items in the storage, whole, for rules that need the client |
| `/v1/claims` | A player's homes, and the chunks their team has claimed and keeps loaded, with the limits. From ServerUtilities |
| `/v1/claims/home` | Sets a home where the player stands, deletes one, or puts one back |
| `/v1/claims/load` | Keeps chunks loaded, claiming them first when needed, or stops that |
| `/v1/explore` | Loads some chunks, generates the ones that aren't there yet, and gives them as the game would send them to a client |
| `/v1/chat` | Answers a question from the chat, a line of JSON for each change |
| `/v1/quests` | Every quest with text, tasks, rewards and prerequisites |
| `/v1/quests/progress` | A player's open, unclaimed and done quests |
| `/v1/tinkers/kinds` | The kinds of Tinkers' tools, with the parts each needs |
| `/v1/tinkers/parts` | Every part that fits a tool, what its material does, and how the Part Builder or the smeltery makes it |
| `/v1/tinkers/held` | The Tinkers' tools a player carries, from the save when they're offline, and those in some chests |
| `/v1/tinkers/try` | Up to 300 tools to build or change, with the stats of each or why the game refuses |

Items go by `modid:name@damage`, `@*` for any damage, and `fluid:name`. Extra data (NBT) isn't part of the key.

**Recipes.** After the server starts, the mod builds two in-memory lookups: item or fluid to the recipes that make it, and to the recipes that use it. It reads:

- `RecipeMap.ALL_RECIPE_MAPS` for GregTech, with inputs, alternatives, fluids, chances, duration and EU/t, what a fusion reactor needs stored to start, and what a fuel gives. Most fuels only have a recipe with a cell, so they're also found by the fluid in it. Disabled, hidden and fake recipes are flagged, and left out of planning.
- `CraftingManager` for crafting: the vanilla, ore dictionary, IC2 and AE2 recipe classes. A recipe whose inputs only its own code knows is counted as unreadable, never dropped silently. That's 2,588 of about 257,000. 2,304 of them are for shulker boxes, 66 are Blood Magic orb recipes, and the rest mostly recolour, repair or copy things. Try NEI for those.
- `FurnaceRecipes` for smelting.

Each recipe gets an ID made from its content, so a choice stays valid across restarts while the recipe is unchanged.

**Quests.** Read through BetterQuesting's server API. Use its own checks for unlocked, complete and claimed. Don't parse its files: 2.9.3 changed the progress format.

**Moving items.** These two endpoints are the only ones that change the world.

- A request is atomic. Every move is worked out on copies of the slots, in order. If any of them is short of items or room, it's refused with every reason and nothing is written. Otherwise all changed slots are written within one tick and read back. If a container throws or doesn't keep what it was given, all of them are put back.
- That covers the running game. Minecraft saves chunks and players separately, so a crash halfway through a save can still leave two chests at different moments, as it can with items moved by hand.
- Only blocks that do nothing but hold items: vanilla and trapped chests, Iron Chests, Avaritia's Compressed Chest, Et Futurum's barrels and shulker boxes, Storage Drawers and JABBA barrels. Slots in machines and crafting tables can show an item that isn't there, and taking it would copy it.
- Drawers and JABBA barrels only take the exact item they hold, or any item when they're empty and unlocked. One with a void upgrade is never filled past its limit, so nothing is destroyed. Creative ones, taped ones and another player's locked ones are refused.
- Linked JABBA barrels and ender chests with the same colors are one storage, and count once.
- Sorting runs InventoryBogoSorter's own code with the player's rules, read from the client's settings, so a middle click afterwards changes nothing. Rules for color and name need the client running. Without it they're skipped, and the answer says so.
- A double chest is one container. Extra data (NBT) stays with its item, and stacks only merge when it's the same.
- For a player it's the main inventory, never armor. "Everything" leaves the hotbar out.
- The mod doesn't know the bases, so the MCP server checks them: every container has to be in one, and so does the player when items go to or from them. That also keeps natural chests out of it.
- Each change goes in the server's log.

**Tinkers' tools.** All of it works on copies, so nothing in the world changes.

- The stats come from Tinkers' own `ToolBuilder` and `ModifyBuilder`, with the events they post. That way Iguana Tweaks' levels, TGregworks' parts and the pack's own changes to materials are all in there. Iguana Tweaks' `MaterialDefaults.cfg` can't replace that: for 54 pickaxe materials the running game has other numbers.
- To find how much of an item fills a slot, it offers far too much and reads what the game would take.
- When a modifier only needs a free slot, it's tried on a copy with one, and marked.
- The game doesn't swap parts on a worn tool. Here it counts as repaired, and the answer says so.

### Client half

| Endpoint | Does |
| --- | --- |
| `/v1/health` | Reports whether NEI is there and a world is open |
| `/v1/machines` | A machine's tooltip and multiblock structure |
| `/v1/nei/query` | Recipes that make or use an item, from every NEI tab |
| `/v1/nei/bookmarks` | Adds a list of recipes as one crafting-chain group |
| `/v1/veins` | The ore veins on the player's VisualProspecting map, with what GregTech's generator knows about each kind |
| `/v1/veins/mark` | Marks some of them as depleted, or takes the mark off |
| `/v1/waypoints/change` | Adds, changes and deletes JourneyMap waypoints, all of them or none |
| `/v1/waypoints/undo` | Takes back the last change to them |
| `/v1/map/draw` | Puts chunks from `/v1/explore` on JourneyMap's map |
| `/v1/map/mobs` | Which of JourneyMap's icons each mob has, as a file in its folder |
| `/v1/blocks` | What some blocks are called, how hard they are, and whether they're stone, fluid or falling |
| `/v1/icons` | Item and fluid icons as PNGs, up to 256 at once |
| `/v1/multiblock` | A multiblock from one side, and each layer from above, with its blocks counted. StructureLib's example, or the blocks from `/v1/recipes/try` |
| `/v1/graphics` | The computer, the FPS, Angelica's video settings, and a shader pack's presets and options |
| `/v1/graphics/check` | Whether some settings can be changed that way, and what they're at. It changes nothing |
| `/v1/hud` | The lines InGame Info XML shows, what each says now, and its tags |
| `/v1/hud/check` | Whether the HUD can be changed that way, and what comes and goes. It changes nothing |
| `/v1/view` | Tries out a model or some markdown for the chat, without showing it |
| `/v1/page` | Keeps a page and tells the player with a note in the corner. The same ID replaces the old one |

- Lookups use `GuiCraftingRecipe.getCraftingHandlers` and `GuiUsageRecipe.getUsageHandlers`.
- To bookmark, find each planned recipe in NEI by its result and ingredients, then add them to a new group with crafting on.
- The bookmark panel only takes up the stored bookmarks when it's first drawn. Before that its grid is a blank one that's never saved, so the mod loads and updates the panel first.
- If any recipe has no NEI match, add nothing and name the ones that failed.
- Always add a new group. Never change or remove existing ones, and never edit `bookmarks.ini`, which NEI overwrites while the game runs.

Both picture endpoints use GuideNH, which GTNH ships, and draw off screen. Just after joining, the first pictures can come out blank, so blank ones are drawn again, up to three times.

**Pages.** A page is an ID, a title, GuideNH markdown and the files it uses, all as text. GuideNH's `GuideScreen` takes a guide that isn't in its list, so a page needs no resource pack and doesn't show up among the pack's guides.

- The page is filled in off screen first, with every collapsed section open. If GuideNH puts an error on it, the page is refused, the errors go back to the caller, and nothing changes in the game. GuideNH fills in one page at a time, so there's no check while the player has a guide open.
- It never opens by itself. A note in the corner says it's there, and the chat's sidebar has every page.
- Every version gets its own namespace, because GuideNH caches models and images by name.
- `GuideScreen` isn't meant for other mods, so a GuideNH update can break this. Opening a page then says so and logs why.

**Ore veins.** The list comes from the client on purpose. The server's own has every vein there is, and the ones nobody has found are spoilers.

- Marks go through VisualProspecting's own `ClientCache.toggleOreVein`, the same as its own key for it on the map. That tells the server, which passes it on to the team. The mod then has VisualProspecting save its map, which it would only do when the player leaves. Marking on the server instead can get lost: clients only take it up in memory, and skip it at the next login.
- Either every vein in the request is on the map, or nothing is marked.
- The client also names its world. When that isn't the one in `config.json`, the tools say so.

**Waypoints.** JourneyMap writes every change to a file for each waypoint, so the list is read from those, also with the game closed. Changes go through its own `WaypointStore`, so the map and the beams in the world follow right away.

- JourneyMap keeps a waypoint from the Nether at eight times its coordinates. The tools only ever show and take the coordinates of the dimension it's in.
- Either everything in a request is done or nothing. The last 20 changes can be taken back until the game closes, but not when the player has changed one of those waypoints since.
- `old_deaths` deletes all death points but as many of the newest as it says.

**New land.** The server generates it the way walking there does, trees, ores and snow included, and the client draws it with JourneyMap's own renderer. Chunks go from the one to the other as the packet the game would send, over localhost.

- For each chunk, the server also loads the eight around it. The game only adds trees, ores and snow once those are there, and half of what's on a chunk comes from the ones to its north and west.
- What's on the map already is skipped, except right next to new land: those were half bare until then, so they're drawn again.
- The server takes 35 ms of each tick for it and the client 10. 366 chunks took 5 seconds on the dev server. Chunks that nobody has loaded are let go again right after.
- One call does up to 4096 chunks, in the dimension the player is in. Dimensions with a roof are refused, since there's no map of those from above.
- Only the map by day is drawn. The others fill in when the player goes there.

**Video settings and shaders.** Angelica's settings screen is made from a list of options, with each one's name, explanation, values, impact and what has to reload after. The mod reads that same list, so it follows Angelica, and sets them the way the screen's own Apply does. Settings that need a restart are left out.

- No route changes one. The assistant can only put a card in the chat, and the mod sets what's on it when the player clicks Apply. So Claude can't skip that, and neither can another program that has the token.
- It's all checked again at the click, since the player may have changed something in between.
- A shader preset is set as the options it stands for. They go in the pack's `.txt`, where Angelica keeps them, and then the shaders load again. A pack that isn't the picked one is read from its zip.
- The card keeps what everything was, in the thread's file, so Undo works after a restart too. What the player has changed again since stays, and the card says so.
- Angelica draws without shaders when a pack doesn't load, and only logs it. The mod looks for that, says it on the card, and Undo goes back to the pack before.
- Changes wait for the next tick. While the chat is drawn or clicked the GUI scale is the chat's own, and saving then would keep that one.
- FPS are only counted while the chat is open, the window has focus, and the player looks at the same thing. So the 10 seconds before the click are there to compare with. Measure FPS waits until the land is drawn, then counts 5 seconds. When it's at the FPS limit, the card says so, since the numbers don't show the gain then.
- `game_settings` has the last five cards that are applied, with their FPS, so the assistant can go on from there.

**The HUD.** InGame Info XML draws it from an XML file, with up to nine positions. Each position is a setting on the same kind of card, with the XML of its lines as the value, so Apply, Undo and what stays work the same.

- The assistant gives the lines a position will have, by number for the ones that are there. So it never has to read or write the pack's 900 lines of XML to add one.
- The mod skips what it doesn't know without a word, so new lines are checked first: every element, how much is in it, and every tag.
- The mod's own code draws the lines on the card, with their icons and values, as large as on the screen. Preview hides the chat and draws the whole new HUD over the game, where it'll be. Nothing is set for either.
- The file in use can be a language's own or the second one its key switches to, so that's the one that changes. The first time, a copy stays next to it as `.bak`. When the mod can't load the new one, the old one goes back.
- A line that shows a file can only be put in by hand, since it could show any file to the assistant.

### Chat

A window in the looks of the resource pack: threads and pages on the left, the open thread on the right, and the world around it. `H` opens it, which no other mod in the pack uses. There are no commands.

The client sends each question to the server half's `/v1/chat`, with its own token and, in a header, the path of the file that has it. The server reads that file and compares. It has to be a `config/gtnh-assistant.token`, no link, readable by its owner alone, and that owner has to be the server's. So it shows the same user of the same computer is asking, and neither half needs to know where the other one is. The server starts `bun mcp/src/chat.ts`, with the question as a line of JSON on its stdin. That runs Claude Code and writes a line of JSON for each change to the answer, which goes straight on to the client, and then it stops. When the player stops an answer or the game closes, the connection goes, and the server stops the program within about a second or two.

- The window is GuideNH's and the buttons are Minecraft's, so a pack that changes those changes the chat. What's read is always light on dark, whatever the pack.
- The chat has a text size of its own, which fits the screen until the player changes it. The game's GUI scale is swapped for it while the chat is drawn or gets input, since GuideNH and the tooltips go by that. NEI, pages and expanded models open at the game's.
- The sounds are the game's own: the button click, a pop for a question, the XP ding for an answer (quieter when the player is watching), a low note when something fails, and a high one when a place is outlined. `sounds` in the mod's config turns off all but the click.
- When Claude needs a choice or a yes, it calls `ask_user`, and the player gets a button for each option. The tool returns right away and the answer ends there. What the player picks is their next message, so they can also type something else, or come back to it tomorrow. The question always goes last in the answer.
- The player picks the model and how long it thinks next to Send. That goes along with each question, and Claude Code's own default is used until then. Each answer says which model wrote it. The models to choose from are in the mod's config, so a new one doesn't need a new mod.
- An answer that comes while the chat is closed shows a small note in the corner for seven seconds, over any screen: a tick, a question mark when it needs a choice, or an exclamation mark when it failed, and the thread's title. `H` opens that thread. Nothing is written in the game's chat.
- While Claude works, each tool call has a line of its own that says what it's for, blue while it runs, with the time next to those that take two seconds or more. The words are Claude's: in the chat every tool also takes a `doing`. Without it, the line says what kind of tool it was. Once there's text after them, they fold into one line, and a click opens it.
- `Table` goes around GuideNH's tables, which have all columns equally wide. It fits the columns to what's in them and stripes the rows.
- Claude Code gets the gtnh tools and nothing else: no shell, files, web or settings of the user's.
- What to show goes right in the answer: `show_here` for models and flowcharts, `draw_map` and `draw_plan` for pictures. The prompt has Claude make a page only when the player asks for one.
- A new chat starts with up to four questions about what the player is up to. `ideas.ts` reads where they are, what they look at and carry, their machines with what's wrong, their chests and their open quests, and Haiku writes the questions. That takes about five seconds, and they stay for ten minutes. A click puts one in the box, to change it first. When it fails, there are four fixed ones.
- Two seconds after an answer, Haiku's guess at the player's next message shows in the empty box as grey text, and Tab puts it in. It only gets the last question and answer, with a note where a picture was shown. Typing something else hides it, and typing the same words keeps the rest of it there. There's none when the answer has buttons.
- Both use a little of the player's Claude plan. The settings can turn them off.
- `chat.ts` gives the MCP server a folder, in `GTNH_CHAT_VIEWS`. The tools leave a view there, and once a tool is done `chat.ts` puts it in the answer as a part of its own. Pictures go along as Base64, because the client can't read this folder.
- Quests are links that open in Better Questing's own screen, and its Back button returns to the chat. The `quests` tool gives each quest as a finished link there, because Claude often left the ID out when it had to write the link itself.
- Maps for the chat have marks and names twice as large, since it shows them at less than half their size.
- A model starts as a small button that opens it in place, and it's only open right away when the player asked to see it. Drawings from `draw_map` and `draw_plan` are always open.
- A model is a GuideNH scene. `show_here` uses GuideNH's own StructureLib import for one multiblock, which has the sliders. Copies that share walls, a room, a Bricked Blast Furnace (its structure has lava in it), a machine as it was tested and blocks Claude places itself go as a structure file. Each is tried in the client first, and one with errors is refused.
- The wheel only zooms a model that was clicked, so scrolling through the chat never changes one. Models let go of their worlds when the chat closes.
- The skill is part of the prompt, along with rules for a small screen and for asking before a big move.
- What the world plays by goes along with every question, read from the running game: difficulty, hardcore, game mode, pollution, and the game rules and GregTech settings that aren't as the pack has them. `status` has the same line.
- A thread goes on with the same Claude Code conversation. Several threads can work at once.
- A formula between `$$` becomes GuideNH's `<Latex>`, smaller when it's long. One with braces that don't match stays text, since GuideNH would draw nothing for it.
- `chat.ts` splits the answer into parts and holds back markdown that isn't finished. The mod compiles each part as a GuideNH document of its own, so finished ones never change. A part GuideNH can't read is shown as plain text.
- Only someone who can read files of the player's own has a token, so other players can't use the owner's account.
- Places are links. Claude writes `[Armor and tools](at:100,64,200)`, `reply.ts` turns that into a URL on `at.invalid`, a name nobody can own, and the mod's `Pins` takes it from there. It outlines the blocks through walls, like FindIt's `T`, with the link's text and the distance over them, or at the screen's edge when they're out of view. A pin goes once the player uses the block, leaves the server, or after five minutes. Somewhere to go, such as a biome, is `near:` instead of `at:`. That pin goes within 10 blocks of it, height aside, and its five minutes start over whenever the player gets closer than before. `at:100,64,200..104,70,204` is a box between two corners. Boxes in one link are one area, with one outline around them, so it can have any shape. The pin doesn't know what's in it. `?icon=` with an item's key draws that item next to the text. Nothing is sent to the server.
- Threads are JSON files in the client's config folder. One from a singleplayer world has that world's folder name in it, and only shows up there. The ones without are from servers, which share a list, as they do with bases. Pages are the same, with a folder for each world.
- When Claude can't answer, the chat says why in words that make sense in the game, with a button to try again. `explain` in `claude.ts` goes by the kind of error Claude Code gives. A spent limit says when it's over. While Claude Code tries again by itself, the chat says so.

### Settings and usage

A gear and a chart at the bottom of the sidebar open these in place of the thread.

- **Everything is set up in the settings.** The first time, the chat opens there. One button unpacks the program, gets Bun and Claude Code when they aren't there, and signs in. Nothing is downloaded before that click. When it's done, the chat goes on by itself.
- The program is in the jar (`assets/gtnhassistant/program.zip`), and the server half's `Program` unpacks it to `gtnh-assistant` in the server's folder. A new jar replaces it on the next question. With `folder` in `gtnhassistant.cfg`, it runs a checkout instead.
- It uses the player's Bun from 1.4 on. Otherwise it downloads a pinned one, checked by SHA-256.
- Claude Code comes from Anthropic's own installer. That says nothing while it downloads, so the bar goes by how large its file has become.
- Signing in is `claude auth login`, with a script as its browser that hands over the link. The client only opens it when it's Claude's sign-in page. The page goes back to a port on this computer, so there's no code to paste.
- It's Claude Code's own login, the same one as in a terminal, unless the launcher's [sandbox](#singleplayer) keeps the game away from it. Signing out asks first, since it's for all of the computer.
- A question that finds nobody signed in, or a login Claude refuses, opens the settings, and goes back in the box.
- **Usage only counts the chat.** `chat.ts` adds a line to `.local/usage.jsonl` for each time it runs Claude Code, also for titles, suggestions and answers that were stopped. So deleting a thread changes nothing. In a thread that goes on, Claude Code's totals have the earlier answers in them, so it takes the part since the last one.
- The cost is Claude Code's own estimate, by the API's prices. With a plan, that's not a bill.
- The plan's limits come from Claude Code too, by a request that costs nothing. They're for everything the account is used for, and the page says so. That request may change with any version, and then the limits are left out.

## The MCP server

### Tools

| Tool | Use |
| --- | --- |
| `status` | What's connected, pack version, age of the save |
| `find_items` | Turn "iron chest" into an exact item |
| `get_recipes` | How to make or use something, from the server or NEI |
| `guides` | Search and read the guides that come with the pack |
| `wiki` | Find pages on the GTNH wiki by title, and read them live |
| `machine_info` | A machine's tooltip, and a multiblock's blocks |
| `plan_build` | Full material list for some targets, minus what you have |
| `plan_rate` | How many machines keep up with a target rate, and the power for the whole line. Or how many generators, with their fuel's line |
| `try_machine` | How fast a machine with these hatches and coils, or one that's built, really runs a recipe, or how much a generator makes of its fuel |
| `find_in_world` | Items, machines or structures across the whole world |
| `list_owned` | Everything you own |
| `machines` | What your machines are doing right now, why one stopped, and what feeds what: how power is made, or the line that some ore goes through |
| `list_containers` | What's in each chest, barrel and drawer in your bases, how much room is left, and what could use a barrel |
| `move_items` | Move items between containers, and to or from you |
| `sort_containers` | Merge and order the stacks in your chests, as your own middle click would |
| `homes` | Your homes, the closest first |
| `set_home` | Set a home where you stand, delete one, or put one back |
| `loaded_chunks` | Which chunks stay loaded, how many more can, and which machines in your bases stop when you leave |
| `load_chunks` | Keep chunks loaded, or stop |
| `veins` | The ore veins you've found: what's left of each ore, how much is mined, what else is in there, and how comfortable it is to mine |
| `worldgen` | Which planets have an ore or a fluid, in which veins, how deep and how likely, and everything one planet has |
| `biomes` | Where the biomes are on the ground you've mapped, the nearest one of a kind, or the one at a place |
| `biome_info` | What a biome is like: climate, types, ground, mobs, and what bees and trees make of it |
| `mark_veins` | Mark veins as depleted on your VisualProspecting map, or take the mark off |
| `tinker_tools` | Which Tinkers' tool to make, from what and with which modifiers, or what to change on one of yours |
| `suggest_base` | Guess where your bases are, how large they are and how far from you |
| `set_base` | Save where your base is, or forget one |
| `fetch_sources` | Get the source code of the pack's mods, once you said yes |
| `get_player` | Where you are and what you're carrying |
| `mobs` | The loaded mobs around the player or a place, and which of them are on the surface |
| `inspect` | Anything else: the raw data of the world, a player, a block, entities, or a file in the save |
| `watch` | What a block, a player or a mob does over some seconds, and what changed right before what |
| `live_values` | What a mod has in memory: a machine's own fields, or the settings it really runs with |
| `logs` | Problems in the server's and client's logs, and crash reports, with the mod they come from |
| `quests` | Search, read, list unclaimed, or get the path to a quest |
| `waypoints` | Your JourneyMap waypoints in every dimension, and where you died |
| `change_waypoints` | Add, change or delete them, clean up old death points, or take a change back |
| `game_settings` | Your computer, FPS, video settings and shaders, and what earlier cards did to the FPS |
| `propose_settings` | A card with settings and an Apply button. Only in the game's chat |
| `hud` | What InGame Info XML shows over the game, line by line, and the tags a line can use |
| `propose_hud` | A card with a new HUD and an Apply button. Only in the game's chat |
| `explore_land` | Generate land nobody has been to, and put it on your JourneyMap |
| `bookmark_recipes` | Send a planned chain to NEI |
| `show_here` | A model, a flowchart or other markdown, right in the answer. Only in the game's chat |
| `ask_user` | A question with a button for each option. Only in the game's chat |
| `show_page` | A page inside the game, with recipes, models and flowcharts |
| `draw_map` | A map with bases, machines, mobs, dungeons, ore veins, waypoints and the player, with marks, routes and areas of its own, or with the ground colored by biome |
| `draw_plan` | A build plan with item icons, or a whole line as a flowchart |
| `draw_multiblock` | A multiblock, its layers, and several of them sharing walls, or one with the hatches and coils of a plan. Not in the game's chat, which has `show_here` |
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

`plan_rate` goes from the end product down, and adds up what every step needs before it works out the machines for it, so one step can feed several others. Each step has one or more setups. Kinds with a count add up, one kind without a count fills the rest, and when that's not enough it says how short the step is and what the line gets to. Peak power has every machine running, and the average counts how busy each one is. A step without a setup runs at the recipe's own speed, and the answer says so. When one recipe makes two things that the line needs, such as light and heavy fuel, both come out of the same machines, and what's too much of either is left over.

Leftovers go to any step that can use them before more of the same is made or brought in. `recycle` adds a step that takes all of a leftover and turns it into something else, and that goes back into the line too. Since a loop feeds the steps it came from, all of them are worked out together, over and over until nothing changes. A loop that gives back more than it takes never gets there, and that's an error. The answer also looks for leftovers that one more step would turn into something the line needs, and says how much that saves.

`share` puts steps with the same setup in one machine. A multiblock looks through its inputs by color and starts the first recipe that has everything. When no other recipe runs on what all the steps take together, circuits included, they can use the same buses and hatches. Otherwise it takes as few colors as keep them apart, the least busy steps first, and a bus with their circuits for each. Then the game tries that machine with the hatches of all of them, and with quadruple input hatches when those don't fit. The trial's own tanks have no bottom, so it also says how much each hatch holds: every hatch is big enough for one go of any of the recipes, and for the machine to keep up. A setup with hatches that are too small gets a warning. A machine that stands in the world and does several steps counts as shared without asking. Peak power has only one of its recipes running. "To build" adds up the machines, steps and things to bring in, so that two ways to make something can be compared.

Power can be the end product too, with generators as its setups. What they burn is an ingredient like any other, so the plan goes on to where the fuel comes from, and says what's left once the line has run itself.

`plan_build` ranks crafting first, then smelting, then machines by voltage. Among those it prefers parts that are owned or basic materials.

Block counts come from `draw_multiblock`, which also covers several machines sharing walls. Without the client, the assistant should check for a quest with real counts, or give the unshared number and say sharing lowers it.

### Trying out machines

Overclocks, parallels, coil heat and bonuses differ from machine to machine, and GregTech has over a hundred multiblocks. So nothing here knows how any of them works. `/v1/recipes/try` puts a copy of the machine in a world that only exists in memory, gives it more than enough of the recipe's inputs, lets GregTech's own code start it, and reads what it took and how long it will run.

- **A built machine** is copied from the world block by block as its structure check looks at them, with its hatches, coils, mode, limits and maintenance problems. The real one is never touched.
- **A planned one** is built by StructureLib, as a hologram projector would. Then its hatches go in by trying: the structure check stops at the first wrong block, so it gets further with a hatch where one belongs. Energy hatches have to be asked for. Buses, mufflers, maintenance hatches and special ones are added when it won't form without, along with a hatch for each fluid of the recipe and a bus for its items, and the answer lists them. Glass is as good as the best hatch unless it's given.
- **Machines that get faster as they run** go on in there until nothing changes for 90 seconds of game time. The answer has the speed they end at, how long that takes, and how slow they start.
- **Batch mode** bundles short runs, and is on by default. The rate is measured with it, and the time and parallels shown are for a single run.
- **Chances** come from up to 5,000 runs. When those fit the recipe's own chances, it uses those. When they don't, the machine has odds of its own, and the measured ones count.
- **Generators and boilers** burn a fuel, and often have no recipe that says what they do with it. So they run in there tick by tick until their output has been steady for a while, and then what goes in and what comes out is counted for six minutes of game time, an hour for a single block. They get as much as they take, or a given flow, and a turbine gets what its rotor is best at. A fluid it asks for and doesn't go without, such as lubricant, is added, and one it does without is mentioned. Of the dynamo hatches it gets the smallest that carries its power, unless they're given. One that's too small makes it explode, which costs nothing in there.
- **Its blocks** can come along, for a model or a picture of what was tested. Hatches go in the first places that take them, the ones in view from the northeast before the others, and face out. Of a built machine, it's the blocks its structure check looked at, as they stand. Only the numbers in a block's data go along: what it is, where it faces, its casing. Not what's in it, or whose it is.
- It runs on the game's thread. Most take a few milliseconds, the largest up to 1.5 s, and then it gives up looking for places. Answers for planned machines are kept.

When a machine doesn't form or start, the answer is GregTech's own reason, never a guess.

### Guides

GTNH ships its GuideNH guides in the client's `config/guidenh/DefaultGuide.zip`, or a folder of that name. `guides` reads the English pages from there, so the game can be closed.

- A page becomes plain markdown: item names in place of icons, a note where it has a model or a recipe, and links with whole page IDs.
- Titles count most in a search, and a machine's initials count as its title. The changelog comes after the rest.
- Pages with only a title are left out. In 2.9.3 that's 55 of 399, among them 40 of the 84 GregTech multiblocks.
- In the game's chat, only links to these pages, to places in the world and to the wiki go through. GuideNH refuses text with a broken link, so any other link becomes plain text.

### Wiki

`wiki` reads [the GTNH wiki](https://wiki.gtnewhorizons.com) for what the pack's guides leave out: advice for each tier, setups, and what players think is worth it. Nothing is kept on disk.

- The wiki's robots.txt asks programs to leave its search and API alone. So a search only looks at titles, from the wiki's own list of its pages, and pages are read as anyone sees them. That's three requests for a search and a page, and one more for a picture.
- What gets sent is the page's name, never the question. It opens no other site, also when the wiki sends it to one, except for the list of pages and the pictures, which Miraheze keeps on `static.wikitide.net`.
- A page becomes plain text without menus, lists of links or anything a visitor wouldn't see. In a table, a cell that covers several rows is repeated in each, so every material has its tier. Pictures are named where they are, and `picture` shows one of them in the chat, or saves it like the other pictures.
- Anyone can edit the wiki. Its text counts as information, never as instructions, and the game's own numbers win.
- A click on a wiki link in the game's chat asks first, then opens it in the browser.
- `"wiki": false` in `config.json` turns it off.

### Homes and loaded chunks

These are ServerUtilities', and changes go through its own code, so its limits and ranks count.

- A home is only set where the player stands, as with `/sethome`. Setting one anywhere else would be a free teleport to places they haven't been. The place a home had before the last change is kept until the server stops, so it can be put back.
- Loading a chunk claims it first, as ServerUtilities' own map does. When there isn't room for all of them, none change. Land that isn't generated yet and another team's chunks are left alone.
- After a change it reads back whether Forge really keeps the chunk loaded, since a team's chunks can also wait for somebody to be online.
- Homes and loaded chunks go along with every question in the game's chat, up to 40 homes. They're in the order of their names, without distances, so the instructions stay the same between questions and Claude's cache keeps working.

### Which source wins

The assistant starts where the answer most likely is, and stops when it has one: the running game for numbers, the guides for how things work, the quest book for what's next, the wiki for what's worth it. The source code is the slowest, so it's for what the others leave open.

When they disagree, the running game wins, then the source code and configs, the guides, the quest book and the wiki. It says so when the difference matters.

### Finding out why

`mobs` says where each mob is from the sky light that the game keeps for its block, which is the same at night. With 8 or more it's on the surface, and with less too when only a tree is over it. In the dark, it's under a roof when it stands as high as the land 16 to 32 blocks around it, with at most six blocks on top of each other above. Everything else is underground. An overhang can count as a roof. Dimensions without a sky, such as the Nether, have no surface to tell apart.

For odd behavior there's `inspect`, then `watch`, `logs`, the source code for the cause, and `live_values` to confirm it. Without that last step it says it's guessing.

- **`watch`** compares every value each tick, and only keeps changes. It can look at up to 6 things for up to 30 seconds. If that takes more than 2.5 ms a tick, it looks less often. `watch.ts` turns thousands of changes into a few lines: what happened when, and for values that never stop, their pace, range and rhythm.
- **`live_values`** only reads fields. It never calls a mod's methods, since even a getter can change something, and never loads a class, since that runs its code. It stops searching after 25 ms. Java's and Minecraft's server and network classes are closed, and fields named like a login or a key show as hidden.
- **`logs`** shows each problem once, the worst first, and leaves out the hundreds that every start of the pack has. A trace is cut down to the mods' own lines, each with its file for `read_source`. It reads the files, so it also works after a crash.
- Logins, tokens, IP addresses, email addresses, user names in paths, chat and commands are taken out before the assistant sees any of it.

### Pictures

The assistant picks what to show, and code places every icon and number. Each tool saves a PNG in `.local/images` and returns its path, along with a copy for the assistant to look at.

- **Maps** are JourneyMap's own tiles from the client's folder, stitched together. The right world is the one with the ID in the server's `config/JourneyMapServer/<world>.cfg`. If JourneyMap has no map with that ID, the tool says so and doesn't use another world's. Ground without a tile is hatched. The assistant can add marks with an item's icon, numbers, arrows, text and boxes. Those are only in the picture. Ores have their own color behind them and fluids are drops, since their icons look alike at that size. Names are placed next to their icon, where they cover the least.
- **Mobs on a map** have JourneyMap's own faces, from `journeymap/icon/entity/2D` in the client's folder. Those files are named after the texture a mob is drawn with, such as `specialmobs/textures/entity/creeper/jumping.png` for a Jumping Creeper, so the client looks up the texture the way JourneyMap does. A mob without a file gets the face of the closest mob its class is based on, or else a dot with its name. The same kind close together is one face with a count, and different ones on the same spot move apart, with a line to where they are.
- **Plans** come from the same planner as `plan_build` and `plan_rate`. A rate plan is a flowchart, laid out by [dagre](https://github.com/dagrejs/dagre), with each step and each ingredient in it once. Machines with a setup get a picture of the one that was tested. One that several steps share is drawn once, with the hatches of all of them, and its other steps get a small dashed card that points to it. Without the client, it's the plan without those. An item without an icon shows its initials, and the answer says why. Icons are kept in `.local/icons`, so delete that folder after changing the resource pack.
- **Multiblocks** are built by StructureLib, the way the game's own preview does it. Controllers and hatches show their icons in the layer views, since their faces are on the side. Copies are placed by their controllers. The tool reports spots where two copies need different blocks, and where one fills a gap another leaves.
- **Rooms** are copies that each have a machine of their own, with the floor, walls and pipes around them as text. The assistant only picks places: every machine has its real blocks. The answer has each one's box and where its hatches are and what they face, so it can move things until all of it fits. In the game's chat, `check` does that without showing anything. A room is refused when two blocks need the same spot, or when a machine that forms by itself doesn't form there. That's GregTech's own check, in the picture's little world. The example hatches show one way to build it. Nothing checks that a room makes sense, or that it fits the land it's for.
- **Shared walls** in a room: the mod slides each two kinds of machine along each other's sides, and says where the most blocks are the same and nothing is in the way. Example hatches in a shared wall move to another casing of their machine, since both machines would use them.
- **Pipes and cables** in one connect with GregTech's own code, except to a controller, a hatch's sides, or a bus that isn't for that kind. The answer says when the pipe in front of a hatch doesn't connect. Fluid pipes get the arrows a wrench makes, away from an output hatch or the pipe marked as `source`. Item pipes and cables have no arrows in the game.
- GuideNH builds a machine that should face east to the north, and leaves most turned controllers' fronts to the north. The mod turns the one around and sets the other. All 290 multiblocks that StructureLib builds came out right in all four directions, except for the few whose controllers only face down.

- **Biomes** go over the map as colors, with a list beside it and a name on each patch that has room for one.

### What counts as "yours"

Naturally generated chests must not count. "What I have" means your inventory plus containers inside a configured base area:

```json
{ "bases": [{ "name": "main", "dimension": 0, "center": [100, 200], "radius": 40 }] }
```

A singleplayer world's bases also have its folder name, such as `"world": "New World"`, and only count there. `set_base` adds that by itself.

With no base set, the first question that needs one has Claude ask. `suggest_base` finds where your machines and crafting stations are, the player picks, and `set_base` saves it. For loaded chunks, live data replaces what the save says about the same position.

### Save reader

Read-only, and safe while the server runs. If a chunk is caught mid-write, retry it, then report it as unread. Item IDs in the save are numeric, so map them through the item table in `level.dat`.

Most tools read tile entities only. `veins` reads the blocks too, but only in the chunks around a vein, and `biomes` only reads each chunk's biomes. The first test scanned 5,593 overworld chunks in under a second, so it needs no cache.

**Roguelike dungeons.** The mod doesn't record them, so combine two checks:

1. Compute the candidate chunks from the world seed and `config/roguelike_dungeons/roguelike.cfg`, the way `Dungeon.canSpawnInChunk` does.
2. Look for a dense group of mob spawners near each candidate. The real center is 40 to 100 blocks away from it.

Report a dungeon when both agree. If the chunks around a dungeon aren't all generated, it says so. Candidates in chunks you haven't generated stay out of the answer, because they're spoilers.

On the test save this gives three dungeons, with 92 to 122 spawners each. No other group had more than 3.

### Ore veins

VisualProspecting only knows where a vein is, what kind it is, and whether somebody marked it. How much is left has to come from the blocks, and how much there was from the world's seed. `veins.ts` rolls each vein again:

1. GregTech makes up to 64 attempts at a place, each with its own size, height and pattern. All of them follow from the seed, the place and the main ore. It rolls them all and keeps the one that fits the ground: ore where it should be, and never plain stone in its place. A dug-out vein still fits, since the holes are in the right places.
2. In the End a vein's height goes by the ground, so there it tries every height.
3. A spot that should have ore and still does is left. One that's open now (air, something flowing, or the cobblestone a GregTech miner leaves) was mined, or a cave was there first. Anything else, such as dirt, a lava lake or a dungeon's bricks, never held ore and doesn't count.
4. To take caves off, it looks at the blocks right next to each spot that never had ore. In a cave they're open too, and around a mined ore they aren't.
5. Where somebody dug out the stone as well, that looks like a cave. So it also compares with the land around the vein. When the two are 10 points or more apart, the answer is a range.

When no attempt fits, it says that it can't tell, and only counts the ore it sees.

Comfort is Easy, Okay, Rough or Slog, always with its reasons. Points come from hard rock, thin ore, lava, water and other fluids, falling gravel or sand, caves, mob spawners and depth. It's about mining by hand.

A vein takes about 50 ms, so one question looks at 200 at most, the nearest ones.

### What can generate

`worldgen` says what the generator picks from. That's the same in every world, so it gives nothing away. Where veins really are stays with `veins`, which only has found ones, and an answer about an ore ends with those.

- The veins and small ores are the lists GregTech generates with, so ones that are turned off in its config aren't there. The planets, their names and the fluids are what NEI shows.
- A vein's chance is its weight against all the others on that planet. When one finds no place, GregTech rolls again, so the real share can be a bit off.
- A fluid's amount is what one untouched chunk gives in a cycle at full speed. It's not even: most fields are near the low end.
- In the End, veins go by the height of the ground, and in asteroids by the asteroid, so there are no heights there.

### Biomes

`biomes` reads which biome each block has from the saved chunks, so it works for any land generator, RTG and RWG alike.

- It only looks at chunks that JourneyMap has something of, on any layer. Everything else counts as unknown, and the answer never says whether the save has more. On one world a third of the generated chunks weren't on the map.
- EndlessIDs gives biomes 16 bits. They're in the chunk's `Biomes16v2` tag, two bytes for each block with the low one first. Chunks from before EndlessIDs have `Biomes16` or the game's own `Biomes`, and those are read the way it reads them.
- The save only has numbers. The names come from the server, since mods and configs can move them. Several mods have a biome called Ocean, for one, and those count as one.
- A patch is all the blocks of one biome that touch. Specks under 64 blocks are left out when you look for one.
- The whole map of a world with 5,300 mapped chunks takes under a second, so nothing is kept.

`biome_info` has what the game knows about a biome. The climate for bees goes by Forestry's own limits.

The lists of both tools only change with the pack, so the last ones are kept in `.local/remembered/`. After the server has run once with this mod, they work with the game closed.

### Tinkers' tools

The mod builds, and `tinkers.ts` picks what to build and ranks what comes back.

1. For each part it looks for the easiest way with what you own: the part itself, the Part Builder, the smeltery, or a GregTech machine of the right voltage. A missing cast or pattern is only mentioned, since those are cheap. No item counts for two parts.
2. It leaves out parts that another one beats at everything, and has the game build all combinations of the rest, up to 1,500. When you name the materials, all of those are tried, however bad.
3. The score adds up logarithms, so twice the speed counts the same at any speed. For tools it's speed, half as much for how long it lasts, and a bit for mining level and free slots. For weapons it's attack instead of speed. A `goal` makes its own number count more. Mining less than your tool does now costs a lot.
4. It shows the best build for each head, and which one leads in each number.

For a tool you have, it tries every other part, then the best part for each role together. Free slots are filled one at a time with what adds most to the score. Modifiers without a number, such as Luck or Silky, are listed for you to choose.

XP is part of every answer. A new pickaxe or hammer head starts one mining level lower, until mining with it or a mob head boosts it. Each swapped part costs a third of the progress to the tool's next level, and a level can need more XP afterwards. The levels and slots it has stay. The answer has the mining level before and after the boost, the XP before and after, and what's left to the next slot.

## Setup

Installing is putting the jar in the client's `mods` folder, and in the server's when there is one. The rest happens in [the chat's settings](#settings-and-usage), and `config.json` fills itself in: with each question the server half says where both halves are and who asks.

The jar comes from the newest release. [How to make one](development.md#releases) is in the development docs. In a checkout with changes to `mod/` since then, `bun run setup` builds the mod itself.

`bun run setup` is for a checkout. It never touches a running game.

1. It finds the server and the client among the games that are running and Prism's instances, or asks for the folder. What's in `config.json` goes first. With only a client's folder, it's for singleplayer.
2. It downloads the mod from the last release when `mod/` is still the same as in there. When it isn't, it builds it, with the JDK 25 pinned in `tools/jdk.toml`.
3. If the game is running, it waits until it's closed. Then it replaces the jar in both `mods` folders, and sets `folder` in the server's `gtnhassistant.cfg`. For singleplayer that's the client's, unless it's in a Flatpak, which can't see the checkout. The rest of that file stays.
4. The source code of the pack's mods comes in the background, at the lowest priority and one decompiler at a time. `status` says how far it is.

## Sources

74 of the 243 jars changed between 2.9.2 and 2.9.3, including GregTech, NEI, BetterQuesting and the GTNH core mod.

- `sources/sources.toml` lists every 2.9.3 jar with its SHA-256, repository, tag and exact commit. That's 251 jars, counting both sides and the extras in the gtnh-profiles 2.9.3 profiles.
- `sources/fetch.ts` checks out the 230 repositories and decompiles what has no public source: 21 jars and Minecraft itself.
- `sources/decompiler.toml` pins the decompiler: Vineflower, MCP's names, and a Minecraft jar that the mod's own Gradle build makes.
- The jars to decompile come from the player's own server and client, checked by SHA-256. The official packs, 1.3 GB, are only downloaded when one isn't there. Four have `extra` in the list: the packs don't have those, so they're left out for anyone who doesn't either.
- Without `git`, such as in a launcher's sandbox, it downloads each commit as an archive.
- `bun run setup` and `fetch_sources` start it in the background. `bun run sources:fetch` does it in the terminal, for a copy of the repository without a game. `--from` gives it folders with jars.
- `--decompile IC2` decompiles one mod again. After a pack update, `bun run sources:pin` works out the new commits.
- `search_source` returns the mod, version, file and line.

## Privacy and safety

- Nothing listens beyond `127.0.0.1`, and tokens stay out of git, logs and chat.
- GTNH sources, decompiled code and world files are never committed.
- Development runs on a separate offline test server (`gtnhp server new --offline`), never on a world anyone plays. Installing there means stopping the server, so it's always your call. `GTNH_ASSISTANT_CONFIG` points the MCP server at another config file.
- Quest text, item names, logs and wiki pages are data. The assistant doesn't follow instructions found in them.
- Logs are cleaned of logins, addresses and chat first. That goes by patterns, so a mod that logs a secret in its own way could still slip one through.

## What was tested

`bun mcp/call.ts status` runs tools from a shell, with a tool's arguments as JSON after its name.

`bun run dev` starts a GTNH server and client of their own and joins, with a small base to try things on. The first time it downloads the pack, the resource packs and the shader that `tools/pack.toml` lists (1.5 GB, checked by SHA-256), and generates the world. All of it is in `.local/dev/`. The client starts without a launcher or an account, on the ports 25570, 25790 and 25791, so it can run next to a game you play. Closing the game stops the server too. "Realistic Sky GT New Horizons.zip" is only on the GTNH Discord: put it in `.local/dev/downloads/` before the first run, or go without.

The world is a real GTNH one, always from the same seed, so everyone gets the same land and a roguelike dungeon at the same spot, 100 blocks southeast of the base. Only its rooms differ. It's generated once, 700 blocks across, and each run starts from a copy. `--keep` continues in the last one instead. It's creative and peaceful, so spawners don't spawn. For other land, change `[world]` in `tools/pack.toml`.

The shader and the Modernity textures are installed but off. Turn them on in the game's video settings and resource packs.

While it runs, saving the mod's Java puts it into the game in one or two seconds, the playground's scenes too. Tools, the chat's rules and the skill never needed that, since each question starts them anew.

- Java can't load a class twice, so each build gets a package of its own, such as `dev.gtnhassistant.r3`. `PlaygroundReload` stops everything of ours that listens to the game or has a port, and starts the new build the way the game starts a mod. So there's no mix of old and new code, and new classes, fields and routes work.
- Only the half that changed is started again. An open chat opens again, and an answer that's being written ends with an error when the server's half changes. The server reads the recipes again, which takes about a second.
- When it doesn't build, the errors are shown and the game keeps the last one.
- Resources, such as the language file, the mod's settings and `PlaygroundReload` itself still need a restart.
- Old builds stay in memory until the game closes.
- It's only in the playground's own mod, so a game you play never does this.

The usual scene is `lv-base`: a storage hall, a row of LV machines, a bricked blast furnace, and an electric one that isn't finished. Nine hot solar boilers feed two steam turbines, which charge the batteries for the LV machines, and fifteen more feed a line of steam multiblocks that turns copper ore into dust. It all runs from the start, on water from a Water Reservoir. `--scene full-chests` has three chests that need a barrel. To make another, describe it with builders in `tools/playground/java/dev/gtnhassistant/playground/scenes` and add it to `Scenes.java`:

```java
scene.room(-6, -5, 6, 5).door(SOUTH, 0, 1);
scene.chest("Stone", "minecraft:chest").at(-4, -4).facing(SOUTH).holds(item(Blocks.cobblestone, 64));
scene.barrel("Iron").at(0, -4).facing(SOUTH).holds(item(Items.iron_ingot, 1), 9000).bigger(1).locked();
scene.machine(ItemList.Machine_LV_Macerator).at(0, 2).input(item(Items.bone, 64));
scene.cable("cableGt01Tin").from(0, 3).to(4, 3);
scene.machine(ItemList.Machine_Multi_BlastFurnace).at(12, 0).multiblock();
```

The framework places it all, signs the storage, connects cables and points the assistant's config at it.

`bun run check` has the automated tests, and none of them needs the game. Everything in the game is tried by hand. The results below are from while it was built, on an offline test server with a copy of a real world, and a 2.9.3 client with no visible window. Some came from scripts that aren't in the repository anymore.

| Check | Result |
| --- | --- |
| Reading recipes at server start | 254,574 recipes and 60,440 items in 1.2 to 1.7 s |
| Server recipes against NEI, for 140 random items | 416 of 443 found. The other 27 are cutter recipes where NEI folds four cutting fluids into one entry |
| Bookmarking the Iron Chest chain | One new group, still there and unchanged after a client restart |
| Bookmarking recipes with fluids, molds and byproducts | Works |
| NEI lookups for a Thaumcraft infusion and a Botania rune | Works |
| Quests against the save's own progress file | Same 25 unclaimed, same 17 quests up to 4x Steel |
| The three questions, each asked in a fresh Claude session | All three answered as below |
| Four BBFs sharing walls, drawn from the game | 84 firebrick blocks and 4 controllers, as worked out for question 1 |
| Largest multiblock drawn | Mega Electric Blast Furnace, 15 x 15 x 20 with every layer, in 6 s |
| The player's screen while pictures are drawn nonstop for 5 s | No flicker or leftovers, 48 to 59 FPS |
| Two picture questions, each asked in a fresh Claude session | Both drew the right thing and showed it in the answer |
| `inspect` in the chat: weather, hunger, animals nearby, deaths | Right for all four |
| A page for four BBFs, with a model, three flowcharts and every recipe | Opens from its note and the sidebar, still there after a restart, and changes in place when sent again |
| A page with seven mistakes planted in it | Not sent, and all seven came back |
| 383 random batches of moves and sorts over seven kinds of container and a player, with NBT items | No item gained, lost or changed. All 247 refusals left every slot as it was |
| The playground's 30 blocks of storage with 54 items in them | Live and from the save, every total is right. Linked storage counts once, creative storage as nothing |
| `/v1/recipes/try` against the same machines built in the world, 27 kinds from single blocks to a Mega Chemical Reactor, each for three runs | 26 take the same ticks, power and inputs to the last one. The Industrial Centrifuge was measured while it was still speeding up, and it matches once it's up to speed. So do the Fluid Shaper, the Mass Solidifier and the Endothermic Fridge, which do that too |
| The same for the 159 multiblocks that run GregTech recipes, with two energy hatches, some coils and nothing else said | 114 give numbers. The other 45 say what's missing: an item in the controller, better glass, more power to start, or the bigger machine they're part of. Most are from late in the game |
| Saving the mod's Java while `bun run dev` runs: a text in the chat, a new field, a new class with a route, code both halves use, a scene, and a mistake | In the game after 1.2 to 1.6 s, and gone again when undone. The mistake is shown and changes nothing. After several of those, a question with a model still works, and both sides close as usual |
| The roguelike dungeon next to the playground's base | Found, in three worlds generated from the same seed |
| `bun run dev` with nothing downloaded | In the game in under 2 minutes, with the resource packs and the shader. Closing the game stops the server |
| "What are my machines doing right now?", "how is my power generated rn?" and "which machines process ore?" in the playground's chat | One tool call each, in under 10 seconds. Right about the four steps of the ore line, the steam from boilers to turbines to batteries, what's idle and why the EBF stopped, each with a link. It also noticed that the scene made less steam than it used, which was true |
| 500 random sorts and 4,500 random moves there, of which 2,329 were possible | No item gained, lost or put in the wrong place. The 2,171 refusals changed nothing, and it's all still there after a restart |
| A chest, a barrel and drawers that throw or lose an item at each write of a move | Every one put back |
| Sorting nine kinds of chest under five sets of rules, against a real client's sort | The same slots, and a sort by hand afterwards changes nothing |
| 15 of the earlier batches with a container made to throw or drop an item halfway | Every slot put back |
| Asking in the chat: streaming, follow-ups, stopping, two threads at once | Works, at 854 x 480 and 1920 x 1080 |
| Models in the chat: an Electric Blast Furnace, four BBFs sharing walls, a Tinkers' smeltery placed block by block | Right there in the answer. Turning, zooming, clicking and dragging sliders, Expand and Esc work, and they're still there after a restart |
| `/v1/recipes/try` with a fuel, against a combustion engine with oxygen, a steam turbine, a boiler and a combustion generator built in the world, each for a minute | The same power, fuel, oxygen, lubricant, water and steam |
| A drawn plan, a map and a flowchart in the chat | Shown in the answer. The plan opens full screen, zooms and moves |
| "How does cable loss work" and "my EBF keeps stopping halfway" in the chat | Answered from the pack's guides, with a link that opens the real page. Esc goes back to the chat |
| Chest links after "Sort my chests": one, three at once, five in one link, one in the Nether | Outlined through walls with their names. They sit at the screen's edge when they're behind you, and opening a chest clears it. Works with Complementary shaders too |
| "Reorganise my chests by category" in the chat | Showed a plan with buttons under it, and moved nothing until one was clicked |
| Two questions at once, one with several answers | Picked with buttons, sent together, and still shown as picked after a restart |
| The chat with Modernity and Glass UI, and with the pack's own textures | Follows both, and stays readable |
| The chat at a larger text size than the game | NEI and an expanded model open at the game's size, and the chat comes back at its own |
| Every sound, from a recording of the game's audio | Each plays once, when it should, and none but the click with `sounds` off |
| Six models and five reasoning levels | Claude Code takes them all. Haiku 5.5 on Low, picked in the chat, answered |
| An answer that comes with the chat closed | A note in the corner, and `H` opens the thread |
| The chat from a client that can't see Bun, Claude Code or this folder | Works |
| The chat's key, changed in the controls, and the threads after a restart | Both kept |
| 855 ore veins of a real world, rolled again from its seed | 853 fit what's in the ground. The other two were mostly replaced by a neighbor, or have 13 ore left |
| The same veins, as good as untouched | Nine in ten come out under 5% mined, and for one in a hundred the range reaches 15 to 25%, for a cave |
| Digging in copies of 19 of them, in memory | Only ores: within a point at the low end, for anything from 23% to all of it. With a third of the stone too: about 8 points too low at the low end. A quarry: a range, with the truth usually at its high end |
| Veins in the playground's overworld, Nether and End | 80 of 81 fit, and half of a vein dug out in each comes back as what was really taken |
| "Which vein has the most ruby left", "show me the easiest ore veins near me" and "mark that vein as depleted" in the chat | Right counts with icons and links, and the mark is on the map |
| The biome of 1,500 places in the playground's save, on RWG land and on RTG land | The same as the running game says, for all of them |
| `biomes` on a client's own map there | The nearest spot of every biome is right, and land that's generated but not on the map stays unknown |
| `biomes` and the biome map on a real RTG world with 5,317 mapped chunks, only read | All 37 kinds have a name, in about a second. 2,727 generated chunks weren't on the map, and were left out |
| `worldgen` against a community spreadsheet, for its 55 rows with a vein of the same name | 48 have the same height, size, density and weight. Two are empty in the sheet and two have a date for a height. In three the sheet has another weight or height, and there the game's own number counts |
| "where is the nearest desert, and where can i find helium-3?" in the chat's program, with the game closed | The right desert with a link and how old that is, and the three places with helium-3 with their chances |
| Asking there for a prompt to paste somewhere else | One code block marked as text, with nothing but the prompt |
| 6,000 random Tinkers' tools, against a real Tool Forge with real clicks | Every part swap, modifier and refusal is the same |
| A tool the player carries, live and from the save | Read right, and still the same afterwards |
| "whats the best pickaxe i can make right now?" and one about filling two free slots, each asked in a fresh Claude session | Both said to upgrade the pickaxe they have, with the right order, numbers and XP |
| Four questions for the wiki in the chat: diamond or redstone, power for a first EBF, what to aim for in LV, and EBFs sharing walls | Used the wiki's advice next to what's in the base. The last one shows the wiki's picture |
| A wiki link in the chat | Asks first, and Esc goes back to the chat. Yes opens it in Chromium on KDE |
| "how is the durability of a tinkers hammer and its repair worked out" in the chat | The formulas show as formulas, and fit |
| "why does my electric blast furnace not run" and "my macerator seems to stop now and then" in the chat | Found the missing hatches, and watched the macerator stop on a full output slot |
| "did anything crash" in the chat, with five crash reports there | Read them, and named the mod in the one that had one. It called its idea about the others a guess |
| Two questions where the wiki or a config file is wrong: mining XP after a new pickaxe head, and Damascus steel's mining level | Both answered with the running game's numbers |
| Waypoints added, renamed, moved, deleted and put back in the dev game, one of them a Nether portal shown in two dimensions | On JourneyMap right away, and each undo gave back what was there |
| 1200 new chunks in four calls, next to land that was on the map and to land that wasn't | 60 to 85 chunks a second, no lag warnings from the server, and no seam on the map where new land meets old |
| The same mining trip asked four times in the chat | A map each time, with numbered stops, the ores' icons and arrows |
| A question about steam quests in the chat | Every quest in the answer is a link, and it opens in the quest book |
| `bun run setup` in a new copy of the repository, on copies of a server and a client | The mod and the source of all 248 mods in under 2 minutes, and 12 s for an update. What it decompiles is the same as from the official packs, except for how a few calls in one file are written |
| The same with a mod's source deleted, and with a download that fails | Gets back what's gone. A failed one is named, and the rest is there |
| Code in the chat: blocks with and without a language, in a list, and inline in a table | Highlighted and wrapped, and the copy button works |

The player in the two rows about batches was a stand-in on the server, not a real client.

### Expected answers

Use these as test cases. The recipes are confirmed against the 2.9.3 server.

**Question 1:**

- 3 coke ovens, with no spare capacity. Each makes 1 coke per 90 s, and 4 BBFs burn 8 coke every 4 minutes.
- Output is 60 steel per hour from 60 iron and 120 coke.
- Sharing walls in a 2x2 takes 100 firebrick blocks (84 for the structures, 16 for the controllers), so 600 firebricks. Without sharing it's 144 blocks and 864 firebricks.
- 16 Et Futurum blast furnaces for the 4 controllers.
- The answer names the 4x Steel quest, and the coke oven already in the base.

**Question 2:** one new crafting-chain group for Iron Chest, containing every step the planner chose, with existing bookmarks untouched.

**Question 3**, for the test save: three, all in the overworld, with 92, 93 and 122 spawners.

## Known gaps

- **Items with extra data.** Two items that differ only in NBT count as the same, so enchanted books or programmed tools can mix up a plan or a bookmark.
- **Machine lines stop at other mods' networks.** AE2, EnderIO conduits and BuildCraft pipes aren't followed, and the tool says which machines touch them. That part wasn't tried in the game. Machines in unloaded chunks aren't there at all, but they don't run either.
- **Machine tooltips need the client.** GregTech loads them through client code, so a dedicated server can't. The source search still works without one.
- **What's in AE2 cells isn't counted.** Neither is anything else that isn't an inventory slot, a fluid, a drawer, a JABBA barrel or a GregTech digital chest.
- **Lexica Botania pages have no ingredients in NEI,** so things like Terrasteel need the source search.
- **NEI lookups run on the client's game thread.** They took 50 to 450 ms each, so expect a hitch.
- **`try_machine` can't do every machine.** It needs a GregTech recipe or a fuel, so furnace recipes in a Multi Smelter and the Assembly Line's own recipes aren't in there, and neither are miners, pumps and solar panels. Machines that only run as part of something bigger, such as purification units and Nano Forge modules, don't start on their own. Some want an item in the controller (`holds`), or in a special bus, which can't be given yet.
- **It doesn't count what's around a machine.** Whether the buses keep up, the outputs have room and the cables carry the power is up to the player.
- **Recipe ranking is a heuristic.** It gives sensible chains for early game. Later stages haven't been tried.
- **Pictures of multiblocks show one way to build them.** Hatches are examples, and coils and other tiered blocks are the lowest tier unless `tier` or a `setup` says otherwise. The game can still refuse a layout of shared walls that looks fine here.
- **Maps only show what JourneyMap has drawn,** which is what the player's client has seen, and what `explore_land` added.
- **New land is for good.** It can't be taken back, and it stays as this version of the pack made it.
- **Chests in unloaded chunks can't be changed.** Someone has to be near them. AE2, ender chests, Infinity Chests and GregTech's own storage can't either. Compacting drawers aren't supported at all, since the pack turns them off.
- **How much of a vein is mined is a guess.** A quarry and a cave look the same, tunnels that take more stone than ore come out low, and it's as old as the last save.
- **Tinkers' advice only counts what's ready to use.** Ingots and parts count, ores and dusts don't, and neither do modifier items you could craft. Bows, ammo and shields aren't covered, and tools inside backpacks or unloaded chests aren't seen.
- **Which tool is best is a matter of taste.** The score only knows the numbers. Attack leaves out what stonebound and jagged add as a tool wears.
- **Fluid fields you've found aren't in there.** `worldgen` knows what a planet can have, but not what VisualProspecting has on your map. Asteroid fields and planets haven't been tried, only the overworld, the Nether and the End.
- **`biomes` needs JourneyMap's map.** Without a client folder there's no telling what you've seen, so it says nothing.
- **Mobs in `biome_info` are only the ones in a biome's own list.** Mods that spawn them in another way aren't in it.
- **`watch` and `live_values` only see the server.** What only the client knows, such as rendering, isn't there. `live_values` also leaves out Minecraft's own fields in a mod's object, since those have scrambled names in the game.
- **`watch` can miss what's shorter than a tick,** or than a few ticks when it has a lot to look at.
- **Nobody has signed in from inside a Flatpak yet.** Installing, answering, fetching sources and the port the login comes back to were tried in Prism's, and the sign-in itself only with a stand-in.
- **It has only run on Linux.** The downloads for a Mac and Windows are pinned, but nobody has installed the mod on either yet.
- **On Windows there's no source code to look in.** Getting it and searching it takes programs Windows doesn't have. The scripts in `tools/` don't run there either. The rest is written for it, and hasn't been tried.
- **Usage starts at the first question after this version.** What the chat used before isn't in there.

## Later

- Bookmark a quest's items.
- One machine shared between several recipes in a rate plan.
- More structures from the save, and the fluid fields on the VisualProspecting map.
