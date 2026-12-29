# What it can do

| Ask | What you get |
| --- | --- |
| "Why did this machine stop?" | The cause, from what the machine and everything it's connected to are doing |
| "How do I run 4 combustion engines on diesel?" | The whole line as a flowchart: every machine with its hatches and coils, the amounts and the power |
| "How do I build an EBF with 2 HV hatches?" | A 3D model you can turn, and what you still need for it |
| "Where are my circuits?" | The chests they're in. Click one to see it through the walls |
| "Sort my chests" | Sorted chests, and a hint when something should be in a barrel |
| "Where's the most copper left?" | The veins you've found, how much is left in them and how nice they are to mine |
| "Plan a trip to 3 good veins" | A map with the stops, the way between them and what's at each |
| "Anything dangerous around me?" | The mobs near you that are on the surface, how far and which way. Ones in caves only when you ask |
| "Show me the animals around here" | A map with JourneyMap's mob icons |
| "Which planet has tungsten?" | Every planet that has it, how deep and how likely |
| "Do my machines run while I'm away?" | Which ones are outside of your loaded chunks. It can load those for you |
| "What should I change on my pickaxe?" | The best parts and modifiers, from what you own |
| "What should I do next?" | Your open quests, and what you have for them. Click one to open it in the quest book |
| "Clean up my death points" | A tidy JourneyMap. It can add, move, rename and delete waypoints in every dimension |
| "What are the best graphics settings for my PC?" | A card with settings and shader options that fit your hardware. Click Apply to use them, and Undo to go back |
| "Only show FPS and my warp on the HUD" | A card with your new HUD as it'll look, and the same two buttons. Preview shows it over your game first |
| "Put the land around my base on the map" | Land nobody has been to, generated and on your JourneyMap, in seconds |

It also reads the pack's guides, the GTNH wiki and the mods' source code.

![A click on a quest in an answer opens it in the quest book, and Back returns to the chat](../assets/quest.webp)

*Click a quest to open it in the quest book.*

![New land filling in on JourneyMap](../assets/explore.webp)

*"Put the land west of here on my map." It's generated the way walking there would do it.*

![A map of the biomes around the player](../assets/map.webp)

*Maps of biomes, ore veins and your base.*

![The assistant loads the chunks of the player's base](../assets/chunks.webp)

*"Keep my whole base loaded, also when I'm offline."*

## In the chat

- The first time a question needs your base, it asks you which one it is.
- A new chat suggests four questions, and after an answer there's a guess at your next one. Press Tab to take it. Both use a little of your Claude plan, and you can turn them off in the settings.
- The gear at the bottom left has your Claude account, to sign out or switch, and the chat's settings.
- The bars next to it show what the chat used, in tokens and in what those cost on the API, and how much of your plan is left.
- Pick the model and how long it thinks next to Send. The - and + at the top change the text size.
- Drag a 3D model to turn it, or click Expand to see it on the whole screen.
- Click a chest, a machine, an area or an ore vein in an answer to see it outlined through walls. That goes when you right-click it, or after five minutes.
- Click a biome or another place to go, and its name shows you the way until you're there.
- Click an item for its recipes in NEI, or right-click it for its uses.
- Click a quest to open it in the quest book.
- Changes to your waypoints can be undone until you close the game. New land can't: the world keeps it and gets larger. A square of 500 by 500 blocks is about 1000 chunks.
- Video settings and shaders only change when you click Apply. Measure FPS is optional, and compares with how the game ran right before. Stand in your base for it and don't move. It can only use shader packs you have already.
- Ask for a page if you want to keep something. It stays in the sidebar.
- In singleplayer, each world has its own chats, pages and bases. While the game is paused, answers come from the last save, and nothing can be changed. The chat itself doesn't pause it.
- Homes and loaded chunks need ServerUtilities, with `home` and `chunk_claiming` turned on in `serverutilities/serverutilities.cfg`, in the server's folder or your `.minecraft`. The pack ships with both off.
- Stay near your chests while it sorts or moves things. Moves can be undone, sorting can't.
