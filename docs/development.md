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

The version comes from git, as in GTNH's own mods. It's the last tag, and a build of anything newer says so:

| Version | What it is |
| --- | --- |
| `0.1.0-alpha.1` | The release |
| `0.1.0-alpha.1-main.3+81838df123` | Three commits after it, on `main` |
| `0.1.0-alpha.1-main.3+81838df123-dirty` | That, with changes that aren't committed |

It's at the bottom of the chat's settings, in orange when it isn't a release.

To make a release, write what's new for players in [CHANGELOG.md](../CHANGELOG.md), under a heading with the version. Two to five lines is enough: what's new, what's fixed, and what they have to do. Push that, then:

```sh
gh workflow run mod.yml -f version=0.1.0-alpha.2
```

The Actions page has a button for it too. That builds the jar, and makes the tag and the release, with that text and the commits since the last one. It stops if that version is already out, or isn't in the changelog.

The numbers are [semantic](https://semver.org). It's `alpha.2` and so on for as long as this is experimental. After `0.1.0`, a fix is `0.1.1`, and a new feature or something that breaks is `0.2.0`.

GitHub leaves pre-releases out of its link to the latest release, so the alphas aren't marked as one.

## Design

[spec.md](spec.md) has the design, and [how to add your own base](spec.md#what-was-tested).
