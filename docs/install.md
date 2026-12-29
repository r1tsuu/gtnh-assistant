# More about installing

The [README](../README.md#install) has the four steps. This is the rest.

## Build it yourself

You need `git` and [Bun](https://bun.sh). The right Java is downloaded for you.

```sh
git clone https://github.com/r1tsuu/gtnh-assistant
cd gtnh-assistant
bun run build
```

It takes a few minutes the first time, and ends with where the jar is. Go on with [step 2](../README.md#install). To update, pull and build again, and delete the old jar first, since the new one has another name.

## Run it from a checkout

This is for changing the assistant, or asking from Claude Code in a terminal too. In the cloned folder, run one of these:

```sh
bun run setup                                  # finds your server and client
bun run setup <server folder> <client folder>  # when it can't find them
bun run setup <client folder>                  # for singleplayer
```

It puts the mod in for you, and has the game use this folder. If the game is running, it waits until you close it. In Prism's Flatpak the game can't see this folder, so there it uses what's in the mod. To update, pull and run it again.

You also need `curl` and `unzip` for this. The source code of the pack's mods downloads in the background, 400 MB and 1.4 GB on the disk, so the assistant can look up how they really work. Without a checkout, it asks before it gets that.

On Windows, building, running from a checkout and looking things up in that source code don't work yet. The mod itself should.

## Where things go

- Everything is in `gtnh-assistant` in the server's folder, or in `.minecraft` for singleplayer. Only Claude Code goes in your home folder, where its own installer puts it.
- Some launchers keep the game in a sandbox that forgets your home folder, such as Prism from Flathub. In singleplayer, Claude Code and its login go in `gtnh-assistant` too then. So you sign in once for the game, and your other logins aren't touched.
- The wiki is the only website the assistant's own tools open, and all it gets is the name of the page. To turn that off, add `"wiki": false` to `gtnh-assistant/config.json`.
