# README demos

Four recorded assets show Agent Fleet and Resource Monitor. Each is made by a
script that drives the real host with the built plugin from this worktree, a
local mock model and synthetic names. Nothing in `src/` or `gui/` is
demo-specific.

| Asset                                   | Surface                     | Command                   |
| --------------------------------------- | --------------------------- | ------------------------- |
| `docs/images/agent-fleet.webp`          | Desktop panel               | `pnpm demo:record`        |
| `docs/images/resource-monitor.webp`     | Desktop header and popover  | `pnpm demo:record:rm`     |
| `docs/images/agent-fleet-tui.webp`      | TUI session panel           | `pnpm demo:record:tui`    |
| `docs/images/resource-monitor-tui.webp` | TUI footer and details      | `pnpm demo:record:rm:tui` |

Run `pnpm build` first. All four take `--out <dir>`, so a take can be reviewed
before it replaces an asset.

## Desktop recording

Windows only. Prerequisites: `bun`, `git` and `ffmpeg` (with libwebp) on `PATH`,
and OpenCode Desktop 2.6.x in its default folder (`--app <dir>` otherwise).

`preview/record-desktop-demo.mjs` starts an isolated server and Desktop under
`%TEMP%\bdesk` (`--root <dir>`, removed at the next run), with its own XDG and
`RUNE_DIRS_ROOT` folders and a mock OpenAI-compatible model on `127.0.0.1`.
`preview/desktop-window.mjs` opens the window on a separate Win32 desktop and
drives it through the app's inspect socket: it never shows on a screen, takes
focus or moves the real pointer.

Every frame is the real view in the real host at real speed. Two things differ
from a user's setup, both in throwaway copies:

- `gui/init.js` gets one added call that opens the demo session's tab.
- `dist/server.js` takes only the recording's own window as the Desktop, by
  pid. The collector otherwise finds it by image name and would list the one
  you have open. The patch fails loudly if the built code moves.

The recording is a series of `snap` screenshots played back on the times they
were taken. The app's `record.start` writes a fixed 30 fps, so under load its
video plays faster than the window did.

The capture rate depends on the machine: at 100% display scaling about 13 fps
for Agent Fleet and 17 for Resource Monitor, about 8 fps at 150%, and about
3.5 fps at 100% in a stretch when the PC was locked. Record unlocked and check
the `captured N frames` line.

### Agent Fleet storyboard (`640 × 800`, about 32 s)

| Approx.   | State                                                          |
| --------- | -------------------------------------------------------------- |
| 0 s       | Orchestrator alone                                             |
| 2–8 s     | Five agents slide in with wires                                |
| 7–13 s    | Designer needs you (card, header, Lanes), approved after 5 s   |
| 9 s       | Fit, then the lanes are dragged taller for all six             |
| 11 s      | Oracle fails with `provider error`, then retries               |
| 9–23 s    | Agents finish and move to Finished; Fixer takes a follow-up    |
| 25–29 s   | Orchestrator details open, then close                          |
| 29–32 s   | Held final state                                               |

Check every frame of a take. A panel that blanks to `No session.`, or a waiting
agent that reads as running, is a plugin bug: report it instead of recording
until a take comes out clean.

### Resource Monitor storyboard (`640 × 560`, about 11 s)

Header readout, hover preview, click opens the popover, OpenCode expands, the
plugin names show in a tooltip, then expand-all. The script first waits a minute
so both charts are full.

Its processes are all the recording's own: the server, the window, three
harness processes (copies of `bun` named `claude.exe`), stub MCP servers and a
local service, plus invented plugin names. The `System` line is the whole PC's
CPU and memory. Check every group in every frame before publishing.

## TUI recording

Prerequisites:

- Node `>=22.18.0` and pnpm `10.33.0`, `pnpm install`, plus `pnpm build` so `dist/tui.js` exists.
- `bun` on `PATH`: the recorder needs a real terminal pty, which `Bun.Terminal`
  provides.
- `opencode` `2.6.x` on `PATH`; the recorder refuses other versions.
- `git` and `ffmpeg`/`ffprobe` on `PATH`, and
  `pnpm exec playwright install chromium` once per machine.

```sh
pnpm build
pnpm demo:record:tui
pnpm demo:record:rm:tui
```

The recorder creates a short isolated root at `%TEMP%\btui`: XDG config, data,
state and cache, plus a `pricing` project with a seed commit. It writes an
OpenCode config that loads the plugin by absolute path, defines three synthetic
subagent roles and points the `mock` provider at a local OpenAI-compatible
server. Nothing reads the user's OpenCode config, credentials or running
Desktop, and the model traffic never leaves `127.0.0.1`.

It seeds a routed root (`Ship the pricing page`) and three direct children
(Explorer, Designer, Fixer), each with one completed turn and a real `write`
tool edit. It then starts the real TUI in a `120 × 36` ConPTY, opens the Agent
Fleet panel through the palette (`open Agent` → `Bastion: open Agent Fleet`),
prompts the three children again with holds of 5.5, 7.5 and 3 s, and captures
the screen at 10 fps into `preview/.screens/tui-demo/frames.json`. The TUI runs
for about 15 s.

Playwright's CDP client stalls under Bun, so the recorder shells out to the
Node renderer, `preview/render-tui-demo.mjs`. It paints each captured screen
with a monospace font and the captured SGR colours, screenshots the terminal at
2×, then encodes the WebP with ffmpeg (1000 px wide, q76). Raw frames and the
request log stay under `preview/.screens/tui-demo/`.

`--mode rm` records the Resource Monitor instead: the same isolated server and
session, but the story waits for the footer, opens
`Bastion: Resource Monitor details` from the palette, expands OpenCode, steps
through the rows, presses `a` to collapse and again to expand every group, then
closes the dialog. It writes `preview/.screens/rm-tui-demo/` and
`docs/images/resource-monitor-tui.webp`.

In both modes the config loads a temporary copy of the build as a package named
`opencode-bastion`, so no worktree name shows, and the copy's collector never
looks for a Desktop, which would list the one you have open. The Agent Fleet run
keeps Resource Monitor on for its footer readout, and the mock model has a price,
so the rows show costs.

The recorder exits non-zero if OpenCode is not 2.6.x, `dist/tui.js` is missing,
the seeded sessions do not finish, the panel never appears (it looks for
`agents`, `Lanes` and `Explorer`), fewer than 20 frames were captured, or the
encoder fails.

### Storyboard

| Approx.   | State                                                              |
| --------- | ------------------------------------------------------------------ |
| 0–0.2 s   | Routed session with the four seeded agents                         |
| 0.2–0.9 s | Palette opens, `open Agent` filters to Bastion                     |
| ~1 s      | Agent Fleet panel opens                                            |
| 1.5–6 s   | Explorer, Designer and Fixer run again; rows show running and `+N` |
| 4–9 s     | Each revision writes a file and finishes; rows move to Finished    |
| 9 s–end   | Final state; Lanes keep the execution blocks                       |

The panel shows the production TUI rows, three lines each: header, orchestrator, active agents,
`Finished (n)`, and the Lanes with each agent's blocks. The header, section
labels, status words and lane bars take their colors from the host terminal
theme, so they read like the session view beside them. Every prompt, title and
file path in the recording is synthetic.

### Tuning

- `preview/record-tui-demo.mjs` owns the mock story: `TURNS` maps a clean
  prompt to the file write, the hold and the reply. Keep the prompts
  user-facing; the session transcript is visible beside the panel.
- Keep the temp root short. Windows snapshot paths fail when the XDG data path
  is deep; the project is a git repository because the panel's `+N −M` comes
  from git snapshots. A missing seed commit leaves the counts at zero.
- `COLS`, `ROWS`, `FPS` and `FINAL_HOLD_MS` at the top of the recorder tune the
  frame; `WIDTH` and the q76 setting live in `preview/render-tui-demo.mjs`,
  which also accepts `--screens`, `--out`, `--width` and `--quality`.
- The mock provider is `Lattice` with the synthetic `Sable 3 Flash` model, and
  each reply is spread over the turn's hold (or 1.2 s) so the host reports a
  plausible rate instead of an absurd one.
- The committed TUI demo is `1000 × 690`, captured at 10 fps,
  about 13.6 s, encoded at q76. libwebp merges identical consecutive frames, so
  the container's average frame rate is lower than the capture rate; playback
  keeps the captured durations.
- `%TEMP%\btui` is disposable. The recorder removes it at the next run.

### Review the encoded WebP

```sh
ffmpeg -i docs/images/agent-fleet-tui.webp \
  -vf "select='eq(n,80)'" -frames:v 1 preview/.screens/tui-demo/check.png
```

Inspect at least:

- The palette frame shows exactly one `Bastion: open Agent Fleet` row.
- The panel is visible within the first two seconds; no row is underlined by a
  private escape sequence.
- The panel header counts four agents and the running/waiting counts.
- Explorer, Designer and Fixer show running rows, then move to Finished in
  end order; the rows carry `+N −M` after the writes.
- The Lanes rows stay inside the panel width and show the revision blocks.
- The session transcript shows only synthetic titles and prompts.

Resource Monitor TUI checks:

```sh
ffmpeg -i docs/images/resource-monitor-tui.webp \
  -vf "select='eq(n,40)'" -frames:v 1 preview/.screens/rm-tui-demo/check.png
```

- The footer's `CPU … · RAM …` is intact on one line, next to the host's
  token count, not wrapped. Every group row is the recording's own.
- The details dialog shows the two sparklines, all five groups and the hint
  line; `▾` marks the open group and `▸` the closed ones.
- The OpenCode rows carry ` · pid N` in the muted colour, and the runtime detail
  reads `opencode-bastion`.
- `a` collapses and expands the group; the final frame returns to the session
  with the footer.
