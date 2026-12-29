# Development

```sh
bun run dev         # a GTNH server and client to try it in
bun run playground  # checks the storage, ore vein, biome, home, chunk, new land and Tinkers' tools in there
                    # with --singleplayer, all of that in a singleplayer world
bun run check       # types, tests, formatting and linting, for the TypeScript and the Java
bun run format      # oxfmt, and format:java for the mod
```

`bun run dev` needs only Bun. The first time it downloads the pack, textures and shaders (1.5 GB) to `.local/`. Then you're in a small LV base in a real GTNH world, with a dungeon nearby, away from any world you play. Closing the game stops it all.

Save a change to the mod's Java while it runs, and it's in the game a second or two later. Changes to the tools and the skill work from the next question on.

[spec.md](spec.md) has the design, and [how to add your own base](spec.md#what-was-tested).
