# Third-party notices

This package ships one folder of third-party artwork: `gui/icons/`, the provider
marks and the running mark. Both upstream projects are MIT-licensed, and their
licences are reproduced in full below. Everything else in the package is this
project's own work, under [`LICENSE`](LICENSE).

The vendoring record is `docs/third-party/provider-marks.md`, which also holds
the two upstream licence texts copied here; that directory is development-only
and is not shipped, so this file is what travels with the marks in `gui/icons/`.
`gui/icons/radar.svg` and `gui/icons/radar-core.svg` are a redrawing of the
host's running mark (see its section). `scripts/check-gui-folder.mjs` fails if
`package.json` `files` stops
naming this notice, and `scripts/verify-package-contents.mjs` fails if the packed
tarball does not contain it.

## models.dev — provider marks

Vendored, unmodified, from [models.dev](https://github.com/anomalyco/models.dev)
(MIT, Copyright (c) 2025 models.dev), the source OpenCode's provider list uses.

- `gui/icons/amazon-bedrock.svg`
- `gui/icons/anthropic.svg`
- `gui/icons/deepseek.svg`
- `gui/icons/github-copilot.svg`
- `gui/icons/google.svg`
- `gui/icons/groq.svg`
- `gui/icons/meta.svg`
- `gui/icons/mistral.svg`
- `gui/icons/moonshotai.svg`
- `gui/icons/openai.svg`
- `gui/icons/opencode.svg`
- `gui/icons/openrouter.svg`
- `gui/icons/xai.svg`
- `gui/icons/zai.svg`

The MIT licence covers the assets as distributed by models.dev. It grants no
rights in any provider's name or logo: a mark only identifies the provider that
ran a model, and implies no affiliation. Each mark is inlined as
`currentColor`, so it follows the theme's text colour instead of carrying brand
colours.

```
MIT License

Copyright (c) 2025 models.dev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## OpenCode — Claude Agent mark and the running mark

- `gui/icons/claude-agent.svg` is the `claude-agent` symbol from OpenCode
  Desktop 2.4.1's provider icon sprite
  (`out/renderer/assets/sprite-*.svg`), unchanged apart from the `<symbol>`
  wrapper becoming `<svg>`. models.dev serves a generic fallback for that
  provider id, so the host's own artwork is what the Claude Agent provider shows.
- `gui/icons/radar.svg` and `gui/icons/radar-core.svg` draw the host's "Soft
  Radar" activity mark, the dot grid `packages/ui` generates in
  `spinner-radar.ts`: `radar.svg` carries the outer ring and `radar-core.svg`
  the inner ring and steady centre, with the sweep written as SMIL so a host
  that holds the animation under reduced motion still draws its first frame.
  The plugin SDK does not expose that mark.

Both are OpenCode's artwork (MIT, Copyright (c) 2025 opencode):

```
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
