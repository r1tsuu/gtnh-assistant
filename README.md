# GTNH Assistant

Ask Claude about GT New Horizons or your own world, and get the answer from the running game.

> [!WARNING]
> This is very experimental. Expect bugs and breaking changes.

![A new chat in the game, with questions to start from](assets/start.webp)

Press `H` in the game and ask. It looks at your world, your recipes and your machines, so the numbers are yours.

## Install

You need GTNH 2.9.3 with Java 25, on Linux or a Mac, and a paid Claude plan or an API account.

1. Download [gtnh-assistant.jar](https://github.com/r1tsuu/gtnh-assistant/releases/latest/download/gtnh-assistant.jar), or [build it yourself](#build-it-yourself).
2. Put it in the `mods` folder:
   - **Singleplayer:** your client's.
   - **Your own server:** the server's and your client's. Both have to be on the same computer.
3. Start the game, open your world or join the server, and press `H`.
4. Click "Set up and sign in". It gets [Bun](https://bun.sh) and [Claude Code](https://claude.com/claude-code) if you don't have them (up to 350 MB), and opens Claude's sign-in page in your browser.

![The first time: one button gets what's missing, then Claude's sign-in page opens, and the chat is ready](assets/setup.webp)

The first time a question needs your base, it asks you which one it is.

To update, delete the old jar and put the new one there. Your settings stay.

### Build it yourself

You need `git` and [Bun](https://bun.sh). The right Java is downloaded for you.

```sh
git clone https://github.com/r1tsuu/gtnh-assistant
cd gtnh-assistant
bun run build
```

It takes a few minutes the first time, and ends with where the jar is. Go on with step 2 above.

### Run it from a checkout

This is for changing the assistant, or asking from Claude Code in a terminal too. In the cloned folder, run one of these:

```sh
bun run setup                                  # finds your server and client
bun run setup <server folder> <client folder>  # when it can't find them
bun run setup <client folder>                  # for singleplayer
```

It puts the mod in for you, and has the game use this folder. If the game is running, it waits until you close it. To update, pull and run it again.

You also need `curl` and `unzip` for this. The source code of the pack's mods downloads in the background, 400 MB and 1.4 GB on the disk, so the assistant can look up how they really work. Without a checkout, it asks before it gets that.

### Where things go

- Everything is in `gtnh-assistant` in the server's folder, or in `.minecraft` for singleplayer. Only Claude Code goes in your home folder, where its own installer puts it.
- Some launchers keep the game in a sandbox that forgets your home folder, such as Prism from Flathub. In singleplayer, Claude Code and its login go in `gtnh-assistant` too then. So you sign in once for the game, and your other logins aren't touched.
- The wiki is the only website the assistant's own tools open, and all it gets is the name of the page. To turn that off, add `"wiki": false` to `gtnh-assistant/config.json`.

## What you can ask

| Ask | What you get |
| --- | --- |
| "Why did this machine stop?" | The cause, from what the machine and everything it's connected to are doing |
| "How do I run 4 combustion engines on diesel?" | The whole line as a flowchart: every machine with its hatches and coils, the amounts and the power |
| "How do I build an EBF with 2 HV hatches?" | A 3D model you can turn, and what you still need for it |
| "Where are my circuits?" | The chests they're in. Click one to see it through the walls |
| "Sort my chests" | Sorted chests, and a hint when something should be in a barrel |
| "Where's the most copper left?" | The veins you've found, how much is left in them and how nice they are to mine |
| "Plan a trip to 3 good veins" | A map with the stops, the way between them and what's at each |
| "Which planet has tungsten?" | Every planet that has it, how deep and how likely |
| "Do my machines run while I'm away?" | Which ones are outside of your loaded chunks. It can load those for you |
| "What should I change on my pickaxe?" | The best parts and modifiers, from what you own |
| "What should I do next?" | Your open quests, and what you have for them. Click one to open it in the quest book |
| "Clean up my death points" | A tidy JourneyMap. It can add, move, rename and delete waypoints in every dimension |
| "Put the land around my base on the map" | Land nobody has been to, generated and on your JourneyMap, in seconds |

It also reads the pack's guides, the GTNH wiki and the mods' source code.

It only changes something when you ask: NEI bookmarks, marks on ore veins, the items in your chests, your ServerUtilities homes and loaded chunks, JourneyMap waypoints, and land that you want generated. It never places blocks, makes items, runs commands or teleports you.

## What it looks like

![A click on a question, the steps while it works, the answer, and Tab for the next question](assets/ask.webp)

*It suggests questions from what's going on around you. After an answer it guesses your next one, and Tab puts it in the box. The waiting is sped up here.*

![A flowchart for four Large Combustion Engines on diesel, from the oil to the power](assets/flowchart.webp)

*"How do I run 4 Large Combustion Engines on diesel?" The amounts come from the game's recipes, with your machines' real speed.*

![A blast furnace as a 3D model, turned around and taken apart by layer](assets/model.webp)

*"How do I build an EBF with 2 HV energy hatches and HSS-G coils?" Turn it, or go through it layer by layer.*

![A click on "9 Advanced Solar Boilers" in an answer, and they're outlined through the wall](assets/find.webp)

*Click a machine or a chest in an answer to see where it is.*

![A mining trip on a map, with three numbered stops and arrows between them](assets/trip.webp)

*"Plan a mining trip to 3 good veins for LV, on a map." Maps can have item icons, routes, areas and notes on them.*

![A click on a quest in an answer opens it in the quest book, and Back returns to the chat](assets/quest.webp)

*Click a quest to open it in the quest book.*

![New land filling in on JourneyMap](assets/explore.webp)

*"Put the land west of here on my map." It's generated the way walking there would do it.*

![A map of the biomes around the player](assets/map.webp)

*Maps of biomes, ore veins and your base.*

![The assistant loads the chunks of the player's base](assets/chunks.webp)

*"Keep my whole base loaded, also when I'm offline."*

## Use

Press `H` in the game.

- A new chat suggests four questions, and after an answer there's a guess at your next one. Press Tab to take it. Both use a little of your Claude plan, and you can turn them off in the settings.
- The gear at the bottom left has your Claude account, to sign out or switch, and the chat's settings.
- The bars next to it show what the chat used, in tokens and in what those cost on the API, and how much of your plan is left.
- Pick the model and how long it thinks next to Send. The - and + at the top change the text size.
- Drag a 3D model to turn it, or click Expand to see it on the whole screen.
- Click a chest, machine or ore vein in an answer to see it outlined through walls.
- Click an item for its recipes in NEI, or right-click it for its uses.
- Click a quest to open it in the quest book.
- Changes to your waypoints can be undone until you close the game. New land can't: the world keeps it and gets larger. A square of 500 by 500 blocks is about 1000 chunks.
- Ask for a page if you want to keep something. It stays in the sidebar.
- In singleplayer, each world has its own bases. While the game is paused, answers come from the last save, and nothing can be changed. The chat itself doesn't pause it.
- Homes and loaded chunks need ServerUtilities, with `home` and `chunk_claiming` turned on in `serverutilities/serverutilities.cfg`, in the server's folder or your `.minecraft`. The pack ships with both off.
- Stay near your chests while it sorts or moves things. Moves can be undone, sorting can't.

## Development

```sh
bun run dev         # a GTNH server and client to try it in
bun run playground  # checks the storage, ore vein, biome, home, chunk, new land and Tinkers' tools in there
                    # with --singleplayer, all of that in a singleplayer world
bun run check       # types, tests, formatting and linting, for the TypeScript and the Java
bun run format      # oxfmt, and format:java for the mod
```

`bun run dev` needs only Bun. The first time it downloads the pack, textures and shaders (1.5 GB) to `.local/`. Then you're in a small LV base in a real GTNH world, with a dungeon nearby, away from any world you play. Closing the game stops it all.

Save a change to the mod's Java while it runs, and it's in the game a second or two later. Changes to the tools and the skill work from the next question on.

[docs/spec.md](docs/spec.md) has the design, and [how to add your own base](docs/spec.md#what-was-tested).

## License

[MIT](LICENSE)
