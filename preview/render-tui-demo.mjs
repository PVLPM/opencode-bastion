// Renders the TUI recorder's captured screen frames to PNGs and encodes the
// README WebP. Runs under Node: Playwright's CDP client stalls under Bun, so
// preview/record-tui-demo.mjs (Bun, for the pty) shells out to this file.
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback);
}

const screens = path.join(here, ".screens", arg("screens", "tui-demo"));
const framesJson = path.join(screens, "frames.json");
const framesDir = path.join(screens, "frames");
const outPath = path.resolve(repo, arg("out", "docs/images/agent-fleet-tui.webp"));
const width = Number(arg("width", 1000));
const quality = Number(arg("quality", 76));

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${String(result.status)}`);
  }
}

async function fileSize(file) {
  const info = await stat(file);
  return `${(info.size / 1_000_000).toFixed(2)} MB`;
}

async function main() {
  const capture = JSON.parse(await readFile(framesJson, "utf8"));
  const { frames, fps, cols, rows, fontPx, linePx, defaultFg, defaultBg } = capture;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error("No captured frames; run the TUI recorder first.");
  }

  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1_600, height: 1_000 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    await page.setContent(`<!doctype html><style>
      html, body { margin: 0; background: ${defaultBg}; }
      #term {
        width: ${cols}ch; height: ${rows * linePx}px; overflow: hidden;
        font-family: Consolas, "Cascadia Mono", "Courier New", monospace;
        font-size: ${fontPx}px; line-height: ${linePx}px;
        color: ${defaultFg}; background: ${defaultBg};
      }
      #term div { height: ${linePx}px; line-height: ${linePx}px; overflow: hidden; white-space: pre; }
      /* A span's background paints its font box, which is shorter than the
         line box; block boxes fill the row so no seam shows between rows. */
      #term span {
        display: inline-block;
        height: ${linePx}px;
        line-height: ${linePx}px;
        vertical-align: top;
        white-space: pre;
      }
    </style><div id="term"></div>`);

    for (let index = 0; index < frames.length; index += 1) {
      await page.evaluate(
        ([screenRows, background]) => {
          const term = document.getElementById("term");
          if (term === null) return;
          term.replaceChildren(
            ...screenRows.map((runs) => {
              const row = document.createElement("div");
              for (const run of runs) {
                const span = document.createElement("span");
                span.textContent = run.t;
                span.style.color = run.fg;
                if (run.bg !== background) span.style.backgroundColor = run.bg;
                if (run.bold) span.style.fontWeight = "700";
                if (run.italic) span.style.fontStyle = "italic";
                if (run.underline) span.style.textDecoration = "underline";
                row.append(span);
              }
              return row;
            }),
          );
        },
        [frames[index], defaultBg],
      );
      const png = await page.locator("#term").screenshot({ type: "png" });
      await writeFile(path.join(framesDir, `${String(index).padStart(4, "0")}.png`), png);
      if (index % 25 === 0) console.log(`rendered ${index + 1}/${frames.length}`);
    }
  } finally {
    await browser.close();
  }

  const duration = frames.length / fps;
  run("ffmpeg", [
    "-y",
    "-framerate",
    String(fps),
    "-i",
    path.join(framesDir, "%04d.png"),
    "-vf",
    `scale=${width}:-2:flags=lanczos`,
    "-c:v",
    "libwebp_anim",
    "-quality",
    String(quality),
    "-compression_level",
    "6",
    "-loop",
    "0",
    outPath,
  ]);

  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,avg_frame_rate:format=duration,size",
      "-of",
      "json",
      outPath,
    ],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) throw new Error(probe.stderr);
  console.log(probe.stdout.trim());
  console.log(
    `tui demo ${frames.length} frames at ${fps} fps, ${duration.toFixed(2)} s; ${await fileSize(outPath)} at ${outPath}`,
  );
}

await main();
