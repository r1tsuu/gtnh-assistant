<img src="assets/icon.svg" width="64" height="64" alt="">

# gtnh-assistant

Ask an AI anything about GT New Horizons or your own world, and get the answer from the running game.

- "I want to build 4 BBFs. How many coke ovens keep up, what do I still need, and what do I have?"
- "Add a recipe chain for Iron Chest to my NEI bookmarks."
- "Which roguelike dungeons has this world generated? Show me on a map."
- "How do I build an Electric Blast Furnace? Draw it layer by layer."

It's a small Forge mod for the server and client, and an MCP server that Claude Code or T3 Code talks to. The mod hands over recipes, quests, containers and NEI. The MCP server searches, plans and reads the save. [docs/spec.md](docs/spec.md) has the design.

Built for GTNH 2.9.3 on Java 25, with the server and client on the same machine as the assistant. Nothing listens beyond `127.0.0.1`. The only thing it ever changes in the game is your NEI bookmarks, and only by adding a group.

## Install

You need [Bun](https://bun.sh) and a JDK 25.

1. Build the mod and install the packages:

   ```sh
   bun install
   (cd mod && ./gradlew build)
   ```

2. Stop the server and the game. Copy `mod/build/libs/gtnh-assistant-0.1.0.jar` into both `mods` folders, then start them again. Players without the mod can still join.
3. Copy `config.example.json` to `config.json` and set the folders, your player name and your UUID. The UUID is in the server's `usercache.json`.
4. Open this folder in Claude Code. It picks up the MCP server from `.mcp.json` and the skill from `.claude/skills`. Ask it to run `suggest_base`, and put the base it finds in `config.json`. Only containers in your bases count as yours.

To use it from other folders, add the same server to that client's MCP settings, with the full path to `mcp/src/main.ts`.

Each half writes a token to its `config/gtnh-assistant.token` on first start. If a port is taken, change it in `config/gtnhassistant.cfg` and in `config.json`.

## Pictures

The assistant can draw maps, plans with item icons, and multiblocks. The game and JourneyMap do the drawing, so nothing in them is made up. Maps work with the game closed. The rest needs the client in a world, though icons are kept after the first time.

Pictures go in `.local/images`, and icons in `.local/icons`. Delete the icons after changing your resource pack. Both have GTNH's textures in them, so git ignores them.

## Sources

`search_source` looks through the code of every mod in the pack. Fetch it once:

```sh
bun run sources:fetch
```

This checks out 230 repositories at the exact commits in `sources/sources.toml`, then decompiles Minecraft and the mods without public source. It needs a JDK 25, `git`, `curl` and `unzip`, about 3 GB of disk, and downloads both GTNH packs unless gtnh-profiles has them cached.

Add `--from <mods folder>` for jars that aren't in the official packs, or `--decompile IC2` to decompile one again. After a pack update, `bun run sources:pin` works out the new commits.

GTNH's code stays in `.sources/`, which git ignores. Don't commit it.

## Development

```sh
bun test mcp sources
bun run typecheck
bun mcp/call.ts status plan_build '{"targets":[{"item":"Iron Chest","count":1}]}'
bun mcp/check-nei.ts 60
```

`call.ts` runs tools from a shell. `check-nei.ts` compares the server's recipes with NEI's for random items, and needs both halves running. Point `GTNH_ASSISTANT_CONFIG` at another config file to use a test server. Never develop against a world you care about.
