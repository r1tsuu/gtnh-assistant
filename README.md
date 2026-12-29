# GTNH Assistant

Press `H` in GT New Horizons and ask Claude about the game or your own world. The answers come from your running game.

> [!WARNING]
> This is very experimental. Expect bugs and breaking changes.

![A click on a question, the steps while it works, the answer, and Tab for the next question](assets/ask.webp)

## Install

You need GTNH 2.9.3 with Java 25, and a paid Claude plan or an API account. It runs on Linux. Macs and Windows should work too, but nobody has tried those yet.

1. Download the jar from the [latest release](https://github.com/r1tsuu/gtnh-assistant/releases/latest), or [build it yourself](docs/install.md#build-it-yourself).
2. Put it in the `mods` folder:
   - **Singleplayer:** your client's.
   - **Your own server:** the server's and your client's. Both have to be on the same computer.
3. Start the game, open your world or join the server, and press `H`.
4. Click "Set up and sign in". It gets [Bun](https://bun.sh) and [Claude Code](https://claude.com/claude-code) if you don't have them (up to 350 MB), and opens Claude's sign-in page in your browser.

![The first time: one button gets what's missing, then Claude's sign-in page opens, and the chat is ready](assets/setup.webp)

To update, delete the old jar and put the new one there. Your settings stay. [More about installing](docs/install.md)

## What you can ask

| Ask | What you get |
| --- | --- |
| "Why did this machine stop?" | The cause, from what the machine and everything it's connected to are doing |
| "How do I run 4 combustion engines on diesel?" | The whole line as a flowchart: every machine with its hatches and coils, the amounts and the power |
| "How do I build an EBF with 2 HV hatches?" | A 3D model you can turn, and what you still need for it |
| "Where are my circuits?" | The chests they're in. Click one to see it through the walls |
| "Where's the most copper left?" | The veins you've found, how much is left in them and how nice they are to mine |
| "What should I do next?" | Your open quests, and what you have for them. Click one to open it in the quest book |

It only changes something when you ask: NEI bookmarks, marks on ore veins, the items in your chests, your ServerUtilities homes and loaded chunks, JourneyMap waypoints, your video settings and shaders, your HUD, and land that you want generated. It never places blocks, makes items, runs commands or teleports you.

![A flowchart for four Large Combustion Engines on diesel, from the oil to the power](assets/flowchart.webp)

*"How do I run 4 Large Combustion Engines on diesel?" The amounts come from the game's recipes, with your machines' real speed.*

![A blast furnace as a 3D model, turned around and taken apart by layer](assets/model.webp)

*"How do I build an EBF with 2 HV energy hatches and HSS-G coils?" Turn it, or go through it layer by layer.*

![A click on "9 Advanced Solar Boilers" in an answer, and they're outlined through the wall](assets/find.webp)

*Click a machine or a chest in an answer to see where it is.*

![A mining trip on a map, with three numbered stops and arrows between them](assets/trip.webp)

*"Plan a mining trip to 3 good veins for LV, on a map." Maps can have item icons, routes, areas and notes on them.*

[More of what it can do, and how the chat works](docs/guide.md)

## Good to know

- AE2 isn't supported yet. What's in your ME system isn't counted, so it can tell you that something's missing when you have it there. It also can't follow machine lines through AE2, or move items in and out of it.
- New land you have it generate is there for good.
- Moving items can be undone, sorting can't.
- Homes and loaded chunks are off in the pack. Turn on `home` and `chunk_claiming` in `serverutilities/serverutilities.cfg` to use them.
- While a singleplayer game is paused, answers come from the last save.

## Development

`bun run dev` starts a game to try changes in. [docs/development.md](docs/development.md) has the rest, and [docs/spec.md](docs/spec.md) the design.

## License

[MIT](LICENSE)
