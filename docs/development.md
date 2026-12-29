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

## Releases

The version is in `mod/build.gradle` and nowhere else. It's [semantic](https://semver.org): `0.1.0-alpha.1`, then `alpha.2` and so on for as long as this is experimental. After `0.1.0`, a fix is `0.1.1`, and a new feature or something that breaks is `0.2.0`.

1. Raise the version, commit and push.
2. Start the build with `gh workflow run mod.yml`, or on the Actions page. It makes the release `v` and the version, with the jar and the commits since the one before. It stops if that version is already out.

GitHub leaves pre-releases out of its link to the latest release, so the alphas aren't marked as one.

## Design

[spec.md](spec.md) has the design, and [how to add your own base](spec.md#what-was-tested).
