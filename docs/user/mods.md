# Mods

A mod adds a small panel of your own to the T3 Code web and desktop clients: a one-row band above the composer, or a section in the thread details card. A mod is one self-contained HTML page. T3 Code runs it in a sandbox, shows it in the slot it asks for, and feeds it the current thread. The mobile app does not show mods.

Mods are code you put on the environment yourself. T3 Code never installs one, and a repository you open can't bring one along.

## Install a mod

Put the mod in a folder named after its id, inside the `mods` folder of the T3 home (`~/.t3` by default, or the folder you started the server with):

```
<T3 home>/mods/<id>/
  mod.json
  index.html
```

Copy the files; don't link them. The server refuses a mod whose files are links that leave its folder. The client reads the list of mods again when its window regains focus, so a new mod shows up when you switch back to the app. Remove a mod by deleting its folder.

A folder with a broken `mod.json`, or with a name that isn't a valid id, is skipped, so a mistake in one mod never hides the others.

Mods belong to an environment, so a thread on a remote environment shows the mods installed there.

## mod.json

| Field     | Required | Meaning                                                                                                                                        |
| --------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      | yes      | Lowercase letters, digits and dashes, 1 to 40 characters, starting with a letter or digit. Must equal the folder name.                         |
| `name`    | yes      | Shown as the heading in the thread details card.                                                                                               |
| `slots`   | yes      | One or both of `composer-above` and `thread-details-side`.                                                                                     |
| `entry`   | no       | The HTML file, a plain file name in the mod folder. Defaults to `index.html`. At most 512 KiB.                                                 |
| `height`  | no       | Starting height in pixels. Clamped to 40 to 600, default 120. The mod can change it later.                                                     |
| `connect` | no       | Up to 8 origins, written `https://host` or `https://host:port`, that the mod may read from through `t3.fetch`. Without it the mod can't fetch. |

The thread details slot shows the mod below the other cards while the card is fully expanded. The composer slot is hidden on the start screen of a new draft, so the composer stays centered there.

## What a mod can do

A mod talks to T3 Code with `postMessage`; it can't call the network or touch T3 Code itself. T3 Code ignores messages from any other window, and any message it doesn't recognize.

T3 Code sends:

- `{ type: "t3.context", slot, threadId, projectName, cwd, theme }` when the mod is ready and whenever one of them changes. `theme` is `"light"` or `"dark"`, and `cwd` is the project folder.
- `{ type: "t3.thread", entries }` when the thread changes, at most a few times per second while the agent streams. `entries` is the last 200 messages and tool calls, oldest first: `{ role: "user" | "assistant" | "tool", tool?, text, args?, result? }`. For a tool, `text` is its arguments followed by its result, and `args` and `result` hold the two apart. Each entry is cut at 20,000 characters. File tools (read, edit, write, search for files) are left out, and so are an agent's reasoning and file changes. Output that the server withholds from large tool results arrives empty.
- `{ type: "t3.usage", context, models, other, incompleteTurns, fallbackModel, limits }` when the mod is ready and whenever one of them changes. `context` is `{ usedTokens, maxTokens, autoCompactThreshold }` (or `null`). `models` lists the main agent's token use per model id: `{ model, turns, uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens }` (`model` is `"unknown"` when a turn named none or several). `other` is the subagent and compaction work, `{ inputTokens, outputTokens }`, which the provider reports without a cache split. `incompleteTurns` counts turns whose usage is missing or partial, so the totals are then a lower bound. `fallbackModel` is the thread's model. `limits` is `{ windows, notice }` with the provider's limit windows (`{ id, kind, label, usedPercent, resetsAt, windowDurationMins }`, for Claude the 5-hour `session` and 7-day `weekly` windows), or `null`. Prices are not part of it; a mod brings its own.
- `{ type: "t3.fetch.result", requestId, status, text }` or `{ type: "t3.fetch.error", requestId, message }`, the answer to a `t3.fetch`.

A mod sends:

- `{ type: "t3.ready" }` once it listens. T3 Code answers with the context and the thread. Send it again after a second if nothing came back.
- `{ type: "t3.resize", height }` to change its height, clamped to 40 to 600 pixels.
- `{ type: "t3.fetch", requestId, url }` to read a page. T3 Code makes a plain GET from the environment's machine, so it can reach addresses only that machine can. The URL's origin must be in the mod's `connect` list. There are no cookies or credentials, redirects aren't followed (the answer is the redirect itself), the answer is cut off with an error above 1 MiB, and the call gives up after 5 seconds. A reply arrives for non-2xx statuses too.
- `{ type: "t3.open", url }` to open an `https` link in your normal browser. Links of any other kind are ignored.
- `{ type: "t3.openInPane", url }` to open an `https` link in a browser tab of the thread's right panel. It falls back to your normal browser when the thread has no tab to open it in (a draft, or an environment without the preview browser), or when opening the tab fails. Links of any other kind are ignored.

## Security

A mod runs in a sandboxed frame without access to T3 Code's page, storage or cookies, and its page may only use its own inline script, style and `data:` images. It reaches the network only through `t3.fetch`, and only for origins its `mod.json` lists. A mod does receive the text of every thread it is shown on, including tool output, so install only mods you trust. The sandbox keeps a mod out of T3 Code; it is not a guarantee against a hostile mod passing data on, for instance by navigating its own frame to a link.

Anyone who can write to the mods folder can change what runs in your client, but they already own your T3 home. Reading the list and the files needs the same access as reading threads. `t3.fetch` also needs permission to operate threads, so a read-only connection can't make the environment call out.
