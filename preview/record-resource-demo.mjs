// One-command README recording for Resource Monitor: start Vite, record the
// ?demo=resource scene with Playwright, then encode the 13 fps WebP. The scene
// lives in preview/resource-demo.tsx; nothing here drives production code.
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const screens = path.join(here, ".screens", "rm-demo");
const videoPath = path.join(screens, "resource-monitor.webm");
const timingPath = path.join(screens, "timing.json");
const webpPath = path.join(repo, "docs", "images", "resource-monitor.webp");
// The scene draws a 600×520 surface with 20 px around it.
const VIEWPORT = { width: 640, height: 560 };
const PORT = 5211;

const args = process.argv.slice(2);
const snapshotFlag = args.indexOf("--snapshot");
const snapshotPath = snapshotFlag === -1 ? undefined : args[snapshotFlag + 1];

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

/** A snapshot from the collector; without one the scene's synthetic window is used. */
async function fixture() {
  if (snapshotPath === undefined) return undefined;
  const text = await readFile(path.resolve(snapshotPath), "utf8");
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.history) || parsed.history.length === 0) {
    throw new Error(`${snapshotPath} has no history.`);
  }
  return parsed;
}

await rm(screens, { recursive: true, force: true });
await mkdir(screens, { recursive: true });
await mkdir(path.dirname(webpPath), { recursive: true });

const snapshot = await fixture();
const server = await createServer({
  configFile: path.join(here, "vite.config.ts"),
  root: here,
  server: { port: PORT, strictPort: true },
  logLevel: "warn",
});
await server.listen();

let browser;
const failures = [];
let startedAt = 0;
let pageCreatedAt = 0;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "dark",
    reducedMotion: "no-preference",
    recordVideo: { dir: screens, size: VIEWPORT },
  });
  if (snapshot !== undefined) {
    await context.addInitScript((value) => {
      globalThis.__RM_SNAPSHOT__ = value;
    }, snapshot);
  }
  const page = await context.newPage();
  pageCreatedAt = Date.now();
  page.on("pageerror", (error) => {
    failures.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(`console: ${message.text()}`);
  });

  await page.goto(`http://localhost:${PORT}/?demo=resource`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__bastionRmDemo?.ready === true, undefined, {
    timeout: 15_000,
  });
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return { inter: document.fonts.check("440 12px Inter") };
  });
  if (!fonts.inter) throw new Error("Inter did not load for the demo.");

  const readout = page.locator(".bn-rm__button");
  await readout.waitFor({ state: "visible" });
  await page.locator(".pv-rm-demo").waitFor({ state: "visible" });
  // The video starts at page creation, before the first paint. Two frames and a
  // short settle put the trim point on a rendered scene instead of white.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.waitForTimeout(250);

  startedAt = Date.now();
  await page.evaluate(() => window.__bastionRmDemo?.start());

  await page.waitForTimeout(600);
  await readout.hover();
  const popover = page.locator(".bn-rm__popover");
  await popover.waitFor({ state: "visible" });
  await page.waitForTimeout(1_800);
  await page.screenshot({ path: path.join(screens, "still-1-popover.png") });

  const opencode = page.locator(".bn-rm__group", { hasText: "OpenCode" });
  await opencode.click();
  await page.waitForFunction(() => document.querySelectorAll(".bn-rm__row").length > 0);
  await page.waitForTimeout(1_800);
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".bn-rm__row .bn-rm__row-label")].map(
      (element) => element.textContent ?? "",
    ),
  );
  const labels = rows.slice(0, 8);
  const roleNamed = labels.filter((label) => / · pid \d+$/u.test(label)).length;
  if (roleNamed < 3) throw new Error(`Too few role-named rows: ${JSON.stringify(labels)}`);
  await page.screenshot({ path: path.join(screens, "still-2-opencode.png") });

  await page.locator(".bn-rm__row-detail").first().hover();
  const bubble = page.locator(".pv-tip-bubble");
  await bubble.waitFor({ state: "visible" });
  const tooltip = await bubble.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      text: element.textContent ?? "",
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  });
  if (
    !tooltip.text.includes("oh-my-opencode-slim") ||
    !tooltip.text.includes("opencode-quota-gui")
  ) {
    throw new Error(`The plugin tooltip is truncated: ${JSON.stringify(tooltip.text)}`);
  }
  if (
    tooltip.left < 0 ||
    tooltip.top < 0 ||
    tooltip.right > VIEWPORT.width ||
    tooltip.bottom > VIEWPORT.height
  ) {
    throw new Error(`The plugin tooltip is clipped: ${JSON.stringify(tooltip)}`);
  }
  await page.waitForTimeout(1_800);
  await page.screenshot({ path: path.join(screens, "still-3-tooltip.png") });

  await page.locator(".bn-rm__charts").hover();
  const expand = page.locator(".bn-rm__icon-button");
  await expand.click();
  await page.waitForFunction(
    () =>
      document.querySelector(".bn-rm__icon-button")?.getAttribute("aria-label") ===
      "Collapse all groups",
  );
  const expanded = await page.evaluate(() => ({
    groups: [...document.querySelectorAll(".bn-rm__group")].filter(
      (element) => element.getAttribute("aria-expanded") === "true",
    ).length,
    rows: document.querySelectorAll(".bn-rm__row").length,
  }));
  if (expanded.groups < 3 || expanded.rows < 10) {
    throw new Error(`Expand-all showed too little: ${JSON.stringify(expanded)}`);
  }
  await page.locator(".bn-rm__charts").hover();
  await page.waitForTimeout(2_400);
  const box = await page.evaluate(() => {
    const element = document.querySelector(".bn-rm__popover");
    const surface = document.querySelector(".pv-rm-demo");
    if (!(element instanceof Element) || !(surface instanceof Element)) return null;
    const rect = element.getBoundingClientRect();
    const frame = surface.getBoundingClientRect();
    return {
      top: Math.round(rect.top),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
      left: Math.round(rect.left),
      surface: {
        top: Math.round(frame.top),
        right: Math.round(frame.right),
        bottom: Math.round(frame.bottom),
        left: Math.round(frame.left),
      },
    };
  });
  if (box === null) throw new Error("The popover disappeared before the end.");
  if (
    box.top < box.surface.top ||
    box.left < box.surface.left ||
    box.bottom > box.surface.bottom ||
    box.right > box.surface.right
  ) {
    throw new Error(`The popover leaves the surface: ${JSON.stringify(box)}`);
  }
  await page.mouse.move(20, 20);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(screens, "still-4-expanded.png") });
  console.log(`layout ${JSON.stringify({ labels, expanded, box })}`);

  if (failures.length > 0) throw new Error(failures.join("\n"));

  await writeFile(
    timingPath,
    JSON.stringify({ pageCreatedAt, startedAt, finishedAt: Date.now() }, null, 2),
  );
  const video = page.video();
  await page.close();
  await video.saveAs(videoPath);
} catch (error) {
  if (failures.length > 0) console.error(failures.join("\n"));
  throw error;
} finally {
  if (browser !== undefined) await browser.close();
  await server.close();
}

const timing = JSON.parse(await readFile(timingPath, "utf8"));
const started = (timing.startedAt - timing.pageCreatedAt) / 1000;
const finished = (timing.finishedAt - timing.pageCreatedAt) / 1000;
// No lead-in: the pre-paint part of the video is white, and the scene is already
// on screen at `startedAt` thanks to the render settle above.
const trim = Math.max(0, started);
const end = Math.max(trim + 1, finished);
const duration = end - trim;

console.log(
  `video ${await fileSize(videoPath)}; trim ${trim.toFixed(2)}s; encode ${duration.toFixed(2)}s`,
);

// Same 13 fps and q72 text preset as the Agent Fleet demo; the popover is one
// 640 px surface with no crop, so the frame is exactly the gallery surface.
const cut = `fps=13,trim=start=${trim.toFixed(3)}:end=${end.toFixed(3)},setpts=PTS-STARTPTS`;
run("ffmpeg", [
  "-y",
  "-i",
  videoPath,
  "-an",
  "-vf",
  cut,
  "-c:v",
  "libwebp_anim",
  "-quality",
  "72",
  "-preset",
  "text",
  "-compression_level",
  "6",
  "-loop",
  "0",
  webpPath,
]);

const probe = spawnSync(
  "ffprobe",
  [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,avg_frame_rate,nb_frames:format=duration,size",
    "-of",
    "json",
    webpPath,
  ],
  { encoding: "utf8" },
);
if (probe.status !== 0) throw new Error(probe.stderr);
console.log(probe.stdout.trim());

/** A blank document's first frame is white; the scene's is not. */
function firstFrameBrightness(file) {
  const result = spawnSync(
    "ffmpeg",
    [
      "-v",
      "info",
      "-i",
      file,
      "-vf",
      "signalstats,metadata=print",
      "-frames:v",
      "1",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  const match = /lavfi\.signalstats\.YAVG=([\d.]+)/u.exec(`${result.stdout}${result.stderr}`);
  if (result.status !== 0 || match === null) {
    throw new Error("Could not read the encoded WebP's first frame.");
  }
  return Number(match[1]);
}

const brightness = firstFrameBrightness(webpPath);
if (brightness > 250) {
  throw new Error(`The first frame is a blank page (brightness ${brightness}).`);
}
console.log(`first frame brightness ${brightness}`);
console.log(`webp ${await fileSize(webpPath)} at ${webpPath}`);
