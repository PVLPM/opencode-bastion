# Provider marks

The SVG files in `gui/icons/` are vendored, unmodified, from
[models.dev](https://github.com/anomalyco/models.dev) (MIT), which is also the
source OpenCode's provider list uses. Only the subset Bastion can render is kept:
amazon-bedrock, anthropic, deepseek, github-copilot, google, groq, meta, mistral,
moonshotai, openai, opencode, openrouter, xai and zai.

- Upstream license: `UPSTREAM-MIT.txt`.
- OpenCode artwork license: `OPENCODE-MIT.txt`.
- The MIT license covers the assets as distributed by models.dev. It grants no
  rights in any provider's name or logo; the marks only identify the provider
  that ran a model, and imply no affiliation.
- Rendering: each mark is inlined as `currentColor`, so it follows the theme's
  text color instead of carrying brand colors.
- A provider without a mark here gets no logo; Bastion never substitutes a
  generic placeholder.
- `claude-agent.svg` is not on models.dev (it serves a generic fallback for that
  id). It is the `claude-agent` symbol from OpenCode Desktop 2.4.1's provider
  icon sprite (`out/renderer/assets/sprite-*.svg`), unchanged apart from the
  `<symbol>` wrapper becoming `<svg>`, so the Claude Agent provider shows the
  same Claude mark the host shows, and the Anthropic API keeps the Anthropic
  mark. The artwork is under `OPENCODE-MIT.txt`.

# Running mark

`gui/icons/radar.svg` and `gui/icons/radar-core.svg` draw OpenCode's "Soft
Radar" AI activity mark, the 5×5 dot grid `packages/ui` generates in
`spinner-radar.ts`: a lit head sweeps clockwise around each square ring with a
fading trail, resting at 0.2 and lighting to 1, and the centre dot stays steady
at 0.64. The sweep is written as SMIL with the reference's 1.8 s loop and each
dot's phase taken from its clockwise angle from 12 o'clock, so a host that
holds the animation under reduced motion draws the first frame with the head at
12 o'clock. The plugin SDK does not expose that component. The host allows at
most sixteen animations per SVG icon, so the 24 moving dots are split over two
overlaid files: `radar.svg` carries the 16-dot outer ring and `radar-core.svg`
the 8-dot inner ring plus the static centre. The artwork is OpenCode's, under
`OPENCODE-MIT.txt`; `THIRD_PARTY_NOTICES.md` carries the same attribution for
the shipped package.
