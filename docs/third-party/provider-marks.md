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

`gui/lib/fleet/radar.js` draws OpenCode's "Soft Radar" AI activity mark, the
5×5 dot grid `packages/ui` generates in `spinner-radar.ts`: a lit head sweeps
clockwise around each square ring with a fading trail, resting at 0.2 and
lighting to 1, and the centre dot stays steady at 0.64. The layout and opacity
envelope are that reference's; the phase is the wall clock modulo its 1.8 s
turn, so the sweep is independent of the host's animation clock. The plugin SDK
does not expose the reference component, so the mark is drawn as 25
rounded-square canvas operations (`radarOps`) rather than vendored SVG. The
artwork and geometry are OpenCode's, under `OPENCODE-MIT.txt`;
`THIRD_PARTY_NOTICES.md` carries the same attribution for the shipped package.
