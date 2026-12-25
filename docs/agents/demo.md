# README demos

Four recorded assets show Agent Fleet and Resource Monitor. The two TUI assets
are current: the scripts below drive the real TUI. The two Desktop WebPs were
recorded from the 0.2.2 Solid preview, which has been removed with the Solid
GUI: no script on this branch regenerates them, and a Psychoscript-based
Desktop demo is still needed. Nothing in `src/` is demo-specific.

| Asset                                   | Surface                                      | Recorder                                             |
| --------------------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| `docs/images/agent-fleet.webp`          | Desktop panel (0.2.2 Solid GUI)              | none current; the 0.2.2 gallery is on `legacy-0.2.x` |
| `docs/images/agent-fleet-tui.webp`      | TUI session panel                            | `preview/record-tui-demo.mjs`                        |
| `docs/images/resource-monitor.webp`     | Desktop header and popover (0.2.2 Solid GUI) | none current; the 0.2.2 gallery is on `legacy-0.2.x` |
| `docs/images/resource-monitor-tui.webp` | TUI footer and details                       | `preview/record-tui-demo.mjs --mode rm`              |

The TUI recordings run an isolated OpenCode against a local mock model and the
built plugin from this worktree; the Resource Monitor window replays a real
collector snapshot, so its rows and charts are real recorded data, not live.

## Desktop recording

> **Legacy.** The Desktop scenes existed only in the Solid preview gallery,
> which is gone. This section describes the 0.2.2 pipeline kept on `legacy-0.2.x`
> (tag `v0.2.2`); a Psychoscript-based demo has to be designed before the two
> Desktop WebPs can be re-recorded. Do not treat these commands as current.

Prerequisites:

- Node `>=22.18.0` and pnpm `10.33.0`, as declared in `package.json`.
- `pnpm install`.
- `pnpm exec playwright install chromium`, once per machine.
- `ffmpeg` (with libwebp) and `ffprobe` on `PATH`.
- `preview/fonts/Inter.ttf` and `Inter-Italic.ttf` (OFL, gitignored). The
  recorder stops if Inter is missing because the WebP is captured with the
  real preview font; the preview page itself falls back to the system sans
  stack, but that is not the committed capture.

```sh
pnpm demo:record
```

The script starts Vite on `localhost:5199`, records `/?demo=1` with Playwright,
and encodes the WebP with ffmpeg. Raw video and timing files go to
`preview/.screens/demo/` and stay uncommitted. It exits non-zero on a page
error, missing Inter, a non-done final state, a detail panel that does not fit,
or an encoder failure.

### Storyboard

| Approx.     | State                                       |
| ----------- | ------------------------------------------- |
| 0 s         | Orchestrator alone, planning                |
| 2.3 s       | Explorer appears; delegation beam           |
| 3.7 s       | Designer appears                            |
| 5.0 s       | Fixer appears                               |
| 6.3 s       | Oracle appears                              |
| 7.6 s       | Validator appears; five parallel children   |
| 8.7 s       | Explorer returns                            |
| 9–12 s      | Designer enters Needs you (permission)      |
| 11–13 s     | Oracle fails with `provider error`          |
| 13–15 s     | Designer resumes; Oracle retries            |
| 18.9 s      | Fixer receives a follow-up execution        |
| 20.5–22.4 s | Validator and the Fixer follow-up return    |
| 26.9 s      | Final verification ends; every card is Done |
| 27.4–29.6 s | Orchestrator details expand, then collapse  |
| ~31 s       | Final state, then loop                      |

The panel opens in Detail, as it does for a user. At 8.6 s, once all five
children exist, the recording picks Fit; the whole session then maps onto the
visible width, so every block keeps a readable label for the rest of the story.

Delegation beams are emitted at roughly 2.3, 3.7, 5.0, 6.3, 7.6 and 18.9 s;
return beams at roughly 8.7, 10.7, 15.9, 17.1, 20.5 and 22.4 s. The model is
deterministic; frame timing may vary by a frame.

### Tuning

- `preview/demo/scenario.ts` owns the story: sessions, messages, permissions,
  diff counters and prices. Keep every state reachable from real host data and
  never add a Bastion control for resolving, retrying or approving.
- `preview/preview.css` owns the recording frame: `.pv-demo__surface` is
  `600 × 770`.
- `preview/record-demo.mjs` owns the capture: `800 × 830` viewport and video,
  Orchestrator details, hold timings, the 8.6 s switch to Fit, and the
  `640 × 800` crop, 13 fps, q72 with libwebp's `text` preset. If the frame height
  changes, update all four places (surface, viewport, `recordVideo.size`,
  `CROP`) and re-check that the six cards plus the Lanes still fit.
- `770 px` is the smallest height that keeps all six cards visible with a 10 px
  gap above the Lanes. Do not lower it without measuring the final Explorer card.
- The details target is the Orchestrator because it is the first card and always
  visible; finished children are newest-first, so Explorer is last at the end.
- The WebP is committed as a product asset. `preview/.screens/` is not.

The committed Desktop demo is 13 fps, `640 × 800`, q72 `text` preset: about
32.9 s and 3.30 MB. It was recorded at 24 fps/q90 before v0.2.0 (33.1 s,
7.18 MB); the lower frame rate and quality keep the 12 px UI text legible and
leave room in the size budget for the Fit half of the story.

### Resource Monitor recording

```sh
pnpm demo:record:rm --snapshot snapshot.json
```

`preview/resource-demo.tsx` mounts the production `ResourceHeader` on a session
header at `?demo=resource`; `preview/record-resource-demo.mjs` starts Vite on
`localhost:5211`, records the 640×560 frame and encodes it with the same 13 fps,
q72 `text` settings as the Agent Fleet demo. The scene draws a 600×520 surface
with 20 px around it. The window opens at 44 of the 60 samples and reveals one
more real second each second, so both charts move while the popover is open.

`--snapshot` takes a JSON file with `history` (60 `ResourceSample` objects) and
an optional final `sample`; the collector's own output is that shape, with
`rows` added to at least the final sample. Without the flag the scene replays
the synthetic window in `preview/resource.tsx`. The 0.2.2 asset uses that
synthetic window: its process names, pids and plugin names are synthetic and
carry no paths, usernames or session content.

The story: header readout, hover opens the two charts, the OpenCode group
expands to its role-named rows (`Window`, `GPU`, `Network service`), the plugin
detail shows its full list in a tooltip, then expand-all opens every non-empty
group. The recorder asserts the whole plugin list is visible inside the
viewport, at least three rows carry a role name, expand-all opens four groups,
and the popover stays inside the surface; it exits non-zero otherwise. It also
checks that the first encoded frame is not the blank white document. Raw video
and stills stay in `preview/.screens/rm-demo/`.

The committed WebP is `640 × 560`, about 9.4 s and 0.22 MB.

### Review the encoded WebP

```sh
ffmpeg -i docs/images/agent-fleet.webp \
  -vf "fps=1/2.1,scale=360:-1:flags=lanczos,tile=4x4:padding=4:margin=4" \
  -frames:v 1 preview/.screens/demo/contact.png
```

Inspect the encoded WebP, not only the live page or the webm:

- 1:1 text clarity at the waiting, details and final frames; no clipping or
  unintended scrollbars.
- The Lanes header has the Fit/Detail buttons and the `−`/`+` zoom controls.
- The Now line and the live block sit against the right edge.
- Delegation and return beams at the times above.
- Waiting → resume, failure → retry, and the Fixer follow-up as a second lane
  block with its own handoff.
- Rolling token and cost digits during the parallel phase.
- Finished-group order and the Orchestrator Done check in the final state.
- The completed hold before the loop.

## TUI recording

Prerequisites:

- Node and pnpm from above, plus `pnpm build` so `dist/tui.js` exists.
- `bun` on `PATH`: the recorder needs a real terminal pty, which `Bun.Terminal`
  provides.
- `opencode` `2.5.x` on `PATH`; the recorder refuses other versions.
- `git` on `PATH`, `ffmpeg`/`ffprobe`, and the Playwright Chromium install
  above.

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
`docs/images/resource-monitor-tui.webp`. In this mode the config points at a
temporary package named `opencode-bastion`, so the runtime detail shows a plugin
name rather than the worktree folder.

The recorder exits non-zero if OpenCode is not 2.5.x, `dist/tui.js` is missing,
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

The panel shows the production TUI rows: header, orchestrator, active agents,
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
- The committed TUI demo is `1000 × 690`, 138 captured frames at 10 fps,
  about 13.8 s, encoded at q76. libwebp merges identical consecutive frames, so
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
  token count, not wrapped.
- The details dialog shows the two sparklines, all five groups and the hint
  line; `▾` marks the open group and `▸` the closed ones.
- The OpenCode rows carry ` · pid N` in the muted colour, and the runtime detail
  reads `opencode-bastion`.
- `a` collapses and expands the group; the final frame returns to the session
  with the footer.
