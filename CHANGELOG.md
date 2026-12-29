# Changelog

## Unreleased

- Ask for a room of several machines, such as steam multiblocks for ore processing. You get a 3D model of all of it, with the real blocks of each machine, and it checks that nothing is in the way and that each machine forms.
- It knows which machines can share walls, and how many blocks that saves.
- Pipes and cables in models connect the way they do in the game, and fluid pipes have arrows for where the fluid goes.
- Fixed models of machines that face east, and controllers that showed their front on the wrong side.

## 0.1.0-alpha.4

- Change your HUD by asking, such as "only show FPS and my warp". It can add, move and remove lines, give them icons, and change the size.
- The card shows the new lines as they'll look, and Preview shows the whole HUD over your game. Nothing changes until you click Apply, and Undo puts the old one back.
- Places you click in an answer can have an icon, and can be a whole area of any shape.
- A biome or another place to go stays on your screen while you're on your way, and goes once you're there.

## 0.1.0-alpha.3

- Ask what mobs are around you. It knows which ones are on the surface and which are in a cave below you, so it doesn't warn you about those anymore.
- Maps can show the mobs around you, with JourneyMap's icons.
- Labels on crowded maps stay next to their icons.

## 0.1.0-alpha.2

- Ask for the best graphics and shader settings for your PC. You get a card with what it would change and why, and nothing changes until you click Apply. Undo puts it all back, and Measure FPS shows what it did.
- Each singleplayer world has its own chats and pages now. The ones you already have are shown on servers.
- When the sign-in page doesn't open, there's a button to copy its link.

## 0.1.0-alpha.1

**First alpha.** Press `H` in GT New Horizons and ask Claude about the game or your own world.

- Works in singleplayer, and on your own server when it's on the same computer as your client.
- Needs GTNH 2.9.3 with Java 25, and a paid Claude plan or an API account.
- Expect bugs and breaking changes.
- Only tested on Linux. Mac and Windows should work, but nobody has tried them. On Windows it can't look things up in the mods' source code yet.

**To install:** put the jar in your client's `mods` folder, and in the server's if you have one. Then press `H` and click "Set up and sign in".
