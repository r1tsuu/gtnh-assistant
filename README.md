# gtnh-assistant

Ask Claude about GT New Horizons or your own world, and get the answer from the running game.

> [!WARNING]
> This is very experimental. Expect bugs and breaking changes, and back up your world before you let it move items.

[![Questions asked in the game: how the power is made, what happens to the copper ore, why the blast furnace stopped, where the dungeons are, and what to change about the storage](assets/demo.webp)](assets/demo.mp4)

*Real answers, with the waiting sped up. Click for the full video, with sound.*

It looks up recipes, quests, guides, the GTNH wiki, what you own, what your machines are doing, what's left in the ore veins you've found, which planet has which ores and fluids, and where the nearest biome of a kind is. It finds out why something acts oddly, works out the best Tinkers' tools and modifiers for you, plans builds, production lines and power plants with your real machines' speed and power, and draws maps and 3D models. If you ask, it also adds NEI bookmarks, marks veins as depleted, and moves or sorts the items in your chests. It never places blocks, makes items or runs commands.

## Install

You need GTNH 2.9.3 on Java 25, with the server and client on the same Linux machine or Mac, plus `git`, `curl`, `unzip`, [Bun](https://bun.sh) and [Claude Code](https://claude.com/claude-code), signed in.

Stop the server and the game, then run this in the project's folder:

```sh
bun run setup <server folder> <client folder>
```

It asks where your base is, builds the mod, installs it on both sides, and gets the source code of the pack's mods, so the assistant can look up how they really work. The first time that takes a few minutes, a 400 MB download and 1.4 GB on the disk. Start them again and press `H`.

To update, pull and run `bun run setup` again. Your settings in `config.json` stay.

The wiki is the only website the assistant's own tools open, and all it gets is the name of the page. To turn that off, add `"wiki": false` to `config.json`.

## Use

Press `H` in the game, or ask from Claude Code in this folder.

- Pick the model and how long it thinks next to Send. The - and + at the top change the text size.
- Drag a 3D model to turn it, or click Expand to see it on the whole screen.
- Click a chest, machine or ore vein in an answer to see it outlined through walls.
- Click an item for its recipes in NEI, or right-click it for its uses.
- Ask for a page if you want to keep something. It stays in the sidebar.
- Stay near your chests while it sorts or moves things. Moves can be undone, sorting can't.

## Development

```sh
bun run dev         # a GTNH server and client to try it in
bun run playground  # checks the storage, ore vein, biome and Tinkers' tools in there
bun run test
bun run typecheck
```

`bun run dev` needs only Bun. The first time it downloads the pack, textures and shaders (1.5 GB) to `.local/`. Then you're in a small LV base in a real GTNH world, with a dungeon nearby, away from any world you play. Closing the game stops it all.

Save a change to the mod's Java while it runs, and it's in the game a second or two later. Changes to the tools and the skill work from the next question on.

[docs/spec.md](docs/spec.md) has the design, and [how to add your own base](docs/spec.md#what-was-tested).
