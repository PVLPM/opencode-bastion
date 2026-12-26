// One-command TUI recording: an isolated OpenCode 2.6.x with a local mock model,
// the worktree's built plugin, a seeded session family, a ConPTY-driven TUI and
// a rendered WebP. Run with `bun preview/record-tui-demo.mjs` (`pnpm demo:record:tui`).
// The frames come from the real TUI's screen, not from a mock layout.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (typeof Bun === "undefined") {
  console.error("Run this recorder with Bun: bun preview/record-tui-demo.mjs");
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const modeIndex = process.argv.indexOf("--mode");
const MODE = modeIndex === -1 ? "fleet" : (process.argv[modeIndex + 1] ?? "fleet");
if (MODE !== "fleet" && MODE !== "rm") {
  console.error(`Unknown mode ${MODE}; use --mode rm or no flag.`);
  process.exit(1);
}
const outIndex = process.argv.indexOf("--out");
const assetDir = outIndex === -1 ? "docs/images" : (process.argv[outIndex + 1] ?? "docs/images");
const screens = path.join(here, ".screens", MODE === "rm" ? "rm-tui-demo" : "tui-demo");
// A short temp root keeps Windows snapshot paths under the host's limit.
const work = path.join(os.tmpdir(), "btui");
const project = path.join(work, "pricing");
const cfgHome = path.join(work, "cfg");
const dataHome = path.join(work, "data");
const stateHome = path.join(work, "state");
const cacheHome = path.join(work, "cache");
const configFile = path.join(cfgHome, "opencode", "opencode.json");

const COLS = 120;
const ROWS = 36;
const FPS = 10;
const FRAME_MS = 1_000 / FPS;
const FINAL_HOLD_MS = 3_500;
const WIDTH = 1_000;
const FONT_PX = 15;
const LINE_PX = 19;
const DEFAULT_FG = "#d4d4d8";
const DEFAULT_BG = "#101014";

// The mock answers these exact prompts; keep every line synthetic and clean,
// because the session transcript is visible beside the panel.
const TURNS = new Map([
  [
    "Ship the pricing page.",
    {
      write: {
        path: "app/page.ts",
        content: "export const price = 12;\nexport const tier = 'pro';\n",
      },
      reply: "Drafted the pricing page.",
    },
  ],
  [
    "Survey the pricing components.",
    {
      write: { path: "app/survey.md", content: "hero\nprice table\ncheckout summary\n" },
      reply: "Survey saved.",
    },
  ],
  [
    "Sketch the pricing toggle.",
    {
      write: {
        path: "app/toggle.css",
        content: ".toggle {\n  display: inline-flex;\n  gap: 8px;\n}\n",
      },
      reply: "Toggle saved.",
    },
  ],
  [
    "Fix the checkout rounding.",
    {
      write: { path: "app/total.ts", content: "export const total = (n) => n * 1.2;\n" },
      reply: "Rounding fixed.",
    },
  ],
  [
    "Recheck the component survey.",
    {
      write: {
        path: "app/survey.md",
        content: "hero v2\nprice table\ncheckout summary\nhandoff\n",
      },
      hold: 5_500,
      reply: "Survey rechecked.",
    },
  ],
  [
    "Tighten the toggle spacing.",
    {
      write: {
        path: "app/toggle.css",
        content: ".toggle {\n  display: inline-flex;\n  gap: 4px;\n  align-items: center;\n}\n",
      },
      hold: 7_500,
      reply: "Spacing tightened.",
    },
  ],
  [
    "Confirm the rounding fix.",
    {
      write: {
        path: "app/total.ts",
        content: "export const total = (n) => Math.round(n * 1.2 * 100) / 100;\n",
      },
      hold: 3_000,
      reply: "Rounding confirmed.",
    },
  ],
]);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${String(result.status)}`);
  }
}

function fail(message) {
  throw new Error(message);
}

/** OpenCode spawns its real process below the CLI wrapper; kill the tree. */
function killTree(proc) {
  if (proc === undefined || proc.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
    return;
  }
  try {
    proc.kill();
  } catch {
    // already gone
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// An earlier killed run can hold the Windows temp directory for a moment.
async function removeDir(dir) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 19) throw error;
      await wait(250);
    }
  }
}

async function freePort() {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = server.port;
  server.stop(true);
  return port;
}

const ANSI = [
  "#1e1e24",
  "#e06c75",
  "#98c379",
  "#e5c07b",
  "#61afef",
  "#c678dd",
  "#56b6c2",
  "#d8d8dc",
];
const ANSI_BRIGHT = [
  "#5c6370",
  "#ff7b86",
  "#b5e890",
  "#ffd68a",
  "#7cc4ff",
  "#e29bff",
  "#72d6e2",
  "#ffffff",
];

function blankCell(ch = " ") {
  return {
    ch,
    fg: DEFAULT_FG,
    bg: DEFAULT_BG,
    bold: false,
    italic: false,
    underline: false,
    inverse: false,
  };
}

/** A small terminal screen: character cells plus the SGR colours the TUI uses. */
class Screen {
  constructor(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => blankCell()));
    this.row = 0;
    this.col = 0;
    this.pending = "";
    this.top = 0;
    this.bottom = rows - 1;
    this.style = blankCell(" ");
    this.saved = null;
    this.decoder = new TextDecoder();
  }

  blank(row, col) {
    const cell = blankCell();
    cell.fg = this.style.fg;
    cell.bg = this.style.bg;
    this.grid[row][col] = cell;
  }

  clearAll() {
    for (let r = 0; r < this.rows; r += 1) {
      for (let c = 0; c < this.cols; c += 1) this.blank(r, c);
    }
  }

  blankLine() {
    const line = Array.from({ length: this.cols }, () => blankCell());
    for (const cell of line) {
      cell.fg = this.style.fg;
      cell.bg = this.style.bg;
    }
    return line;
  }

  scrollUp(count) {
    for (let n = 0; n < count; n += 1) {
      this.grid.splice(this.top, 1);
      this.grid.splice(this.bottom, 0, this.blankLine());
    }
  }

  scrollDown(count) {
    for (let n = 0; n < count; n += 1) {
      this.grid.splice(this.bottom, 1);
      this.grid.splice(this.top, 0, this.blankLine());
    }
  }

  put(ch) {
    if (this.col >= this.cols) {
      this.col = 0;
      this.row += 1;
      if (this.row > this.bottom) {
        this.row = this.bottom;
        this.scrollUp(1);
      }
    }
    const cell = this.grid[this.row][this.col];
    cell.ch = ch;
    cell.fg = this.style.fg;
    cell.bg = this.style.bg;
    cell.bold = this.style.bold;
    cell.italic = this.style.italic;
    cell.underline = this.style.underline;
    cell.inverse = this.style.inverse;
    this.col += 1;
  }

  write(data) {
    const text = this.decoder.decode(data, { stream: true });
    for (const ch of text) {
      if (this.pending !== "") {
        this.pending += ch;
        if (this.pending === "\x1b[") continue;
        if (this.pending.startsWith("\x1b[")) {
          const code = ch.charCodeAt(0);
          if (code >= 0x40 && code <= 0x7e) {
            this.csi(this.pending.slice(2, -1), ch);
            this.pending = "";
          }
        } else if (this.pending.startsWith("\x1b]")) {
          if (ch === "\x07" || this.pending.endsWith("\x1b\\")) this.pending = "";
        } else if (this.pending.length > 32) {
          this.pending = "";
        }
        continue;
      }
      if (ch === "\x1b") {
        this.pending = "\x1b";
        continue;
      }
      if (ch === "\r") {
        this.col = 0;
        continue;
      }
      if (ch === "\n") {
        this.row += 1;
        if (this.row > this.bottom) {
          this.row = this.bottom;
          this.scrollUp(1);
        }
        continue;
      }
      if (ch === "\b") {
        this.col = Math.max(0, this.col - 1);
        continue;
      }
      if (ch === "\x07") continue;
      if (ch.charCodeAt(0) < 0x20) continue;
      this.put(ch);
    }
  }

  csi(params, final) {
    const privateMode = params.startsWith("?") || params.startsWith(">") || params.startsWith("!");
    const raw = params.replace(/^[?>!]/, "").split(";");
    const nums = raw.map((part) => (part === "" ? Number.NaN : Number(part)));
    const num = (index, fallback) => (Number.isFinite(nums[index]) ? nums[index] : fallback);

    switch (final) {
      case "H":
      case "f":
        this.row = Math.min(this.bottom, Math.max(this.top, num(0, 1) - 1));
        this.col = Math.min(this.cols - 1, Math.max(0, num(1, 1) - 1));
        break;
      case "A":
        this.row = Math.max(this.top, this.row - num(0, 1));
        break;
      case "B":
        this.row = Math.min(this.bottom, this.row + num(0, 1));
        break;
      case "C":
        this.col = Math.min(this.cols - 1, this.col + num(0, 1));
        break;
      case "D":
        this.col = Math.max(0, this.col - num(0, 1));
        break;
      case "G":
        this.col = Math.min(this.cols - 1, Math.max(0, num(0, 1) - 1));
        break;
      case "d":
        this.row = Math.min(this.bottom, Math.max(this.top, num(0, 1) - 1));
        break;
      case "J": {
        const mode = num(0, 0);
        if (mode === 2 || mode === 3) {
          this.clearAll();
        } else if (mode === 0) {
          for (let c = this.col; c < this.cols; c += 1) this.blank(this.row, c);
          for (let r = this.row + 1; r < this.rows; r += 1) {
            for (let c = 0; c < this.cols; c += 1) this.blank(r, c);
          }
        }
        break;
      }
      case "K": {
        const mode = num(0, 0);
        if (mode === 0) {
          for (let c = this.col; c < this.cols; c += 1) this.blank(this.row, c);
        } else if (mode === 1) {
          for (let c = 0; c <= this.col; c += 1) this.blank(this.row, c);
        } else {
          for (let c = 0; c < this.cols; c += 1) this.blank(this.row, c);
        }
        break;
      }
      case "X":
        for (let c = this.col; c < Math.min(this.cols, this.col + num(0, 1)); c += 1) {
          this.blank(this.row, c);
        }
        break;
      case "P": {
        const line = this.grid[this.row];
        line.splice(this.col, num(0, 1));
        while (line.length < this.cols) line.push(blankCell());
        break;
      }
      case "S":
        this.scrollUp(num(0, 1));
        break;
      case "T":
        this.scrollDown(num(0, 1));
        break;
      case "L":
        for (let n = 0; n < num(0, 1); n += 1) {
          this.grid.splice(this.bottom, 1);
          this.grid.splice(this.row, 0, this.blankLine());
        }
        break;
      case "M":
        for (let n = 0; n < num(0, 1); n += 1) {
          this.grid.splice(this.row, 1);
          this.grid.splice(this.bottom, 0, this.blankLine());
        }
        break;
      case "r":
        this.top = Math.max(0, num(0, 1) - 1);
        this.bottom = Math.min(this.rows - 1, num(1, this.rows) - 1);
        this.row = this.top;
        this.col = 0;
        break;
      case "m":
        // `>4;2m` is modifyOtherKeys, not an SGR underline; private finals are
        // not text style at all.
        if (!privateMode) this.sgr(raw);
        break;
      case "s":
        this.saved = { row: this.row, col: this.col };
        break;
      case "u":
        if (this.saved !== null) {
          this.row = this.saved.row;
          this.col = this.saved.col;
        }
        break;
      default:
        if (!privateMode) return;
    }
  }

  sgr(raw) {
    const nums = raw.map((part) => (part === "" ? 0 : Number(part)));
    for (let index = 0; index < nums.length; index += 1) {
      const n = nums[index];
      if (n === 0) {
        this.style = blankCell(" ");
      } else if (n === 1) {
        this.style.bold = true;
      } else if (n === 2) {
        this.style.bold = false;
      } else if (n === 3) {
        this.style.italic = true;
      } else if (n === 22) {
        this.style.bold = false;
      } else if (n === 23) {
        this.style.italic = false;
      } else if (n === 4) {
        this.style.underline = true;
      } else if (n === 24) {
        this.style.underline = false;
      } else if (n === 7) {
        this.style.inverse = true;
      } else if (n === 27) {
        this.style.inverse = false;
      } else if (n >= 30 && n <= 37) {
        this.style.fg = ANSI[n - 30];
      } else if (n === 39) {
        this.style.fg = DEFAULT_FG;
      } else if (n >= 40 && n <= 47) {
        this.style.bg = ANSI[n - 40];
      } else if (n === 49) {
        this.style.bg = DEFAULT_BG;
      } else if (n >= 90 && n <= 97) {
        this.style.fg = ANSI_BRIGHT[n - 90];
      } else if (n >= 100 && n <= 107) {
        this.style.bg = ANSI_BRIGHT[n - 100];
      } else if (n === 38 || n === 48) {
        const kind = nums[index + 1];
        if (kind === 5) {
          const value = colorToHex(16 + (nums[index + 2] ?? 0));
          if (n === 38) this.style.fg = value;
          else this.style.bg = value;
          index += 2;
        } else if (kind === 2) {
          const value = rgbToHex(nums[index + 2] ?? 0, nums[index + 3] ?? 0, nums[index + 4] ?? 0);
          if (n === 38) this.style.fg = value;
          else this.style.bg = value;
          index += 4;
        }
      }
    }
  }

  text() {
    return this.grid
      .map((line) =>
        line
          .map((cell) => cell.ch)
          .join("")
          .replace(/\s+$/, ""),
      )
      .join("\n");
  }

  frame() {
    return this.grid.map((line) => {
      const runs = [];
      let current;
      for (const cell of line) {
        const fg = cell.inverse ? cell.bg : cell.fg;
        const bg = cell.inverse ? cell.fg : cell.bg;
        if (
          current !== undefined &&
          current.fg === fg &&
          current.bg === bg &&
          current.bold === cell.bold &&
          current.italic === cell.italic &&
          current.underline === cell.underline
        ) {
          current.t += cell.ch;
        } else {
          current = {
            t: cell.ch,
            fg,
            bg,
            bold: cell.bold,
            italic: cell.italic,
            underline: cell.underline,
          };
          runs.push(current);
        }
      }
      return runs;
    });
  }
}

function clamp255(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("")}`;
}

function colorToHex(index) {
  if (index < 16) return ANSI[index] ?? DEFAULT_FG;
  if (index < 232) {
    const value = index - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    return rgbToHex(
      steps[Math.floor(value / 36) % 6],
      steps[Math.floor(value / 6) % 6],
      steps[value % 6],
    );
  }
  const gray = 8 + (index - 232) * 10;
  return rgbToHex(gray, gray, gray);
}

function textOf(message) {
  const content = message?.content;
  if (Array.isArray(content)) {
    return content.map((part) => (part?.text === undefined ? "" : String(part.text))).join(" ");
  }
  return content === undefined || content === null ? "" : String(content);
}

function chunk(delta, finish = null, usage = undefined) {
  const payload = {
    id: "chatcmpl-bastion-demo",
    object: "chat.completion.chunk",
    created: 0,
    model: "sable-3-flash",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  if (usage !== undefined) payload.usage = usage;
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function completion(message, finish, usage) {
  const payload = {
    id: "chatcmpl-bastion-demo",
    object: "chat.completion",
    created: 0,
    model: "sable-3-flash",
    choices: [{ index: 0, message, finish_reason: finish }],
  };
  if (usage !== undefined) payload.usage = usage;
  return Response.json(payload);
}

function turnFor(prompt) {
  const normalized = prompt.trim().replace(/\./gu, "");
  for (const [text, turn] of TURNS) {
    if (normalized.startsWith(text.replace(/\./gu, ""))) return turn;
  }
  return undefined;
}

async function mockReply(parsed, requestLog) {
  const messages = parsed.messages ?? [];
  const systemMessages = messages
    .filter((message) => message.role === "system")
    .map((message) => textOf(message))
    .join(" ");
  const isTitle = /generate a title|title generator/i.test(systemMessages);
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUser = index;
      break;
    }
  }
  const prompt = lastUser === -1 ? "" : textOf(messages[lastUser]).trim();
  const answered =
    lastUser !== -1 && messages.slice(lastUser + 1).some((message) => message.role === "tool");
  const callback = /^<background-result[^>]*description="([^"]*)"/u.exec(prompt);
  const callbackTurn = callback?.[1] === undefined ? undefined : turnFor(callback[1]);
  const direct = isTitle ? undefined : turnFor(prompt);
  const turn = direct ?? callbackTurn;
  requestLog.push(`${answered ? "tool" : "start"} ${JSON.stringify(prompt)}`);

  const write = direct?.write;
  if (write !== undefined && !answered) {
    const toolCall = {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_bastion_demo",
          type: "function",
          function: { name: "write", arguments: JSON.stringify(write) },
        },
      ],
    };
    if (parsed.stream !== true) return completion(toolCall, "tool_calls");
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(chunk({ role: "assistant", content: "" })));
        controller.enqueue(
          encoder.encode(
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: "call_bastion_demo",
                  type: "function",
                  function: { name: "write", arguments: JSON.stringify(write) },
                },
              ],
            }),
          ),
        );
        controller.enqueue(encoder.encode(chunk({}, "tool_calls")));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }

  const reply = isTitle ? "Pricing page" : (turn?.reply ?? "No task.");
  const usage = { prompt_tokens: 1_800, completion_tokens: 90, total_tokens: 1_890 };
  const hold = turn?.hold ?? 0;
  if (parsed.stream !== true) {
    if (hold > 0) await wait(hold);
    return completion({ role: "assistant", content: reply }, "stop", usage);
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(chunk({ role: "assistant", content: "" })));
      // A real reply takes time. Spread the text over the turn's hold, or over
      // 1.2 s when the turn is not held, so the host reports 75 tok/s or less
      // instead of a rate no model reaches.
      const duration = hold > 0 ? hold : 1_200;
      const parts = Math.min(6, Math.max(3, Math.ceil(reply.length / 6)));
      let part = 0;
      const finish = () => {
        try {
          controller.enqueue(encoder.encode(chunk({}, "stop", usage)));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch {
          // the client went away
        }
      };
      const send = () => {
        try {
          const from = Math.floor((part * reply.length) / parts);
          const to = Math.floor(((part + 1) * reply.length) / parts);
          controller.enqueue(encoder.encode(chunk({ content: reply.slice(from, to) })));
        } catch {
          return;
        }
        part += 1;
        if (part >= parts) {
          setTimeout(finish, duration / parts);
          return;
        }
        setTimeout(send, duration / parts);
      };
      send();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

function environment(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|^OPENCODE|^T3|^ANTHROPIC|^CLAUDE/iu.test(key)) delete env[key];
  }
  return {
    ...env,
    // The home directory is the temp root: nothing of the user's is read, and the
    // footer shows the project as `~/pricing`.
    HOME: work,
    USERPROFILE: work,
    XDG_CONFIG_HOME: cfgHome,
    XDG_DATA_HOME: dataHome,
    XDG_STATE_HOME: stateHome,
    XDG_CACHE_HOME: cacheHome,
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    TERM: "xterm-256color",
    ...overrides,
  };
}

/**
 * The collector finds a Desktop by image name, so it would list the one the user
 * has open. The recording's copy of the server part matches no name instead.
 */
async function withoutDesktopLookup(file) {
  const source = await readFile(file, "utf8");
  const lookup = "/^(?:OpenCode|opencode-desktop?(?:\\.exe)?)$/u";
  if (!source.includes(lookup))
    fail("The Desktop name lookup is not where it was in dist/server.js.");
  await writeFile(file, source.replace(lookup, "/(?!)/u"), "utf8");
}

async function waitFor(check, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return true;
    await wait(100);
  }
  console.error(`timed out waiting for ${label}`);
  return false;
}

/**
 * The Resource Monitor story: the footer, the details dialog, one group open,
 * two selection steps, expand-all twice, close. The keys are the dialog's own;
 * the screen text proves each state before the next press.
 */
async function resourceStory(screen, terminal) {
  const footer = await waitFor(() => /RAM [\d.]+/u.test(screen.text()), 20_000, "resource footer");
  if (!footer) fail("The Resource Monitor footer never appeared.");
  await wait(700);

  terminal.write("\x10");
  await wait(250);
  terminal.write("Resource Monitor details");
  await wait(400);
  terminal.write("\r");

  const opened = await waitFor(
    () => screen.text().includes("space expand/collapse"),
    15_000,
    "Resource Monitor details",
  );
  if (!opened) fail("The Resource Monitor details dialog never appeared.");
  await wait(1_200);

  terminal.write(" ");
  await wait(1_500);
  const expanded = () => screen.text().includes("Server + JS plugins (shared runtime)");
  if (!expanded()) fail("Space did not expand the OpenCode group.");

  terminal.write("\x1b[B");
  await wait(450);
  terminal.write("\x1b[B");
  await wait(450);
  terminal.write("\x1b[A");
  await wait(450);

  terminal.write("a");
  await wait(1_300);
  if (expanded()) fail("`a` did not collapse the expanded group.");

  terminal.write("a");
  await wait(1_700);
  if (!expanded()) fail("`a` did not expand the groups again.");

  terminal.write("\x1b");
  await wait(1_300);
  await wait(2_000);
}

async function main() {
  if (!existsSync(path.join(repo, "dist", "tui.js"))) {
    fail("dist/tui.js is missing; run `pnpm build` first.");
  }
  const version = spawnSync("opencode", ["--version"], { encoding: "utf8" });
  if (version.status !== 0) fail("`opencode --version` failed; is OpenCode 2.6.x on PATH?");
  const versionMatch = /(\d+\.\d+\.\d+)/.exec(version.stdout);
  if (versionMatch === null || !versionMatch[1].startsWith("2.6.")) {
    fail(`The TUI demo expects OpenCode 2.6.x, found ${version.stdout.trim()}.`);
  }

  await removeDir(screens);
  await removeDir(work);
  await mkdir(screens, { recursive: true });
  await mkdir(path.join(project, "app"), { recursive: true });
  await mkdir(path.join(cfgHome, "opencode"), { recursive: true });
  await mkdir(dataHome, { recursive: true });
  await mkdir(stateHome, { recursive: true });
  await mkdir(cacheHome, { recursive: true });
  await writeFile(path.join(project, "README.md"), "# Pricing\n", "utf8");
  await writeFile(path.join(project, "app", "page.ts"), "export const price = 8;\n", "utf8");
  // The host counts changed lines from git snapshots; a seed commit makes the
  // write-tool edits visible in the panel.
  run("git", ["init", "-q"], { cwd: project });
  run("git", ["config", "core.autocrlf", "false"], { cwd: project });
  run("git", ["add", "-A"], { cwd: project });
  run(
    "git",
    [
      "-c",
      "user.name=Bastion Demo",
      "-c",
      "user.email=demo@example.invalid",
      "commit",
      "-qm",
      "seed",
    ],
    { cwd: project },
  );

  const mockLog = [];
  const mockLogFile = path.join(screens, "mock.log");
  const mockPort = await freePort();
  const mock = Bun.serve({
    port: mockPort,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/models")) {
        return Response.json({
          object: "list",
          data: [{ id: "sable-3-flash", object: "model", created: 0, owned_by: "sable" }],
        });
      }
      let parsed = {};
      try {
        parsed = JSON.parse(await request.text());
      } catch {
        // keep the defaults
      }
      const response = await mockReply(parsed, mockLog);
      await appendFile(mockLogFile, `${mockLog.at(-1) ?? "request"}\n`);
      return response;
    },
  });

  // The plugin is loaded from a temporary package named `opencode-bastion`: the
  // Resource Monitor detail line then shows that name, not the worktree folder.
  const pluginPath = path.join(work, "opencode-bastion");
  await mkdir(pluginPath, { recursive: true });
  await cp(path.join(repo, "package.json"), path.join(pluginPath, "package.json"));
  await cp(path.join(repo, "dist"), path.join(pluginPath, "dist"), { recursive: true });
  await withoutDesktopLookup(path.join(pluginPath, "dist", "server.js"));
  const config = {
    $schema: "https://opencode.ai/config.json",
    plugins: [pluginPath.replaceAll("\\", "/")],
    providers: {
      mock: {
        name: "Lattice",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: `http://127.0.0.1:${mockPort}/v1`, apiKey: "mock" },
        models: {
          "sable-3-flash": {
            name: "Sable 3 Flash",
            limit: { context: 200_000, output: 16_000 },
            cost: { input: 3, output: 15, cache: { read: 0.3, write: 3 } },
            variants: [{ id: "high" }, { id: "low" }],
          },
        },
      },
    },
    agents: {
      explorer: {
        description: "Reads the pricing code and reports the components.",
        mode: "subagent",
        model: "mock/sable-3-flash",
        color: "#7aa2f7",
      },
      designer: {
        description: "Sketches the pricing toggle and its spacing.",
        mode: "subagent",
        model: "mock/sable-3-flash",
        color: "#bb9af7",
      },
      fixer: {
        description: "Fixes the checkout rounding and verifies it.",
        mode: "subagent",
        model: "mock/sable-3-flash",
        color: "#9ece6a",
      },
    },
    model: "mock/sable-3-flash",
  };
  await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  const env = environment();
  const serverPort = await freePort();
  const serverLog = path.join(screens, "server.log");
  const server = Bun.spawn({
    cmd: ["opencode", "serve", "--hostname", "127.0.0.1", "--port", String(serverPort)],
    cwd: project,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const serverText = { value: "" };
  const pump = async (stream) => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      serverText.value += text;
      await appendFile(serverLog, text);
    }
  };
  void pump(server.stdout).catch(() => undefined);
  void pump(server.stderr).catch(() => undefined);

  let terminal;
  let tui;
  try {
    const found = await waitFor(
      () => /server password (\S+)/.test(serverText.value),
      30_000,
      "server",
    );
    if (!found) fail(`The isolated server did not start:\n${serverText.value}`);
    const match = /server password (\S+)/.exec(serverText.value);
    if (match === null) fail("The isolated server printed no password.");
    const password = match[1];
    const base = `http://127.0.0.1:${serverPort}`;
    const auth = Buffer.from(`opencode:${password}`).toString("base64");
    const api = async (pathname, init = {}) => {
      const response = await fetch(`${base}${pathname}`, {
        ...init,
        headers: {
          authorization: `Basic ${auth}`,
          "content-type": "application/json",
        },
      });
      const text = await response.text();
      if (!response.ok) {
        fail(`${init.method ?? "GET"} ${pathname} -> ${response.status}: ${text.slice(0, 300)}`);
      }
      return text === "" ? undefined : JSON.parse(text);
    };

    const createSession = async (body) =>
      (await api("/api/session", { method: "POST", body: JSON.stringify(body) })).data;
    const prompt = async (sessionID, text) =>
      api(`/api/session/${sessionID}/prompt`, { method: "POST", body: JSON.stringify({ text }) });
    const messages = async (sessionID, query) =>
      (await api(`/api/session/${sessionID}/message?${query}`)).data;
    const waitIdle = async (sessionID, startedAt, label) => {
      const done = await waitFor(
        async () => {
          const data = await messages(sessionID, "limit=20&order=desc");
          const idle = data.find((message) => message.type === "idle");
          return idle !== undefined && idle.time.created >= startedAt;
        },
        60_000,
        label,
      );
      if (!done) fail(`${label} did not finish.`);
      const data = await messages(sessionID, "limit=20&order=desc");
      const idle = data.find(
        (message) => message.type === "idle" && message.time.created >= startedAt,
      );
      if (idle?.outcome !== "succeeded") fail(`${label} ended as ${String(idle?.outcome)}.`);
    };
    const runTurn = async (sessionID, text, label) => {
      const startedAt = Date.now();
      await prompt(sessionID, text);
      await waitIdle(sessionID, startedAt, label);
    };

    const root = await createSession({
      title: "Ship the pricing page",
      agent: "build",
      model: { providerID: "mock", id: "sable-3-flash", variant: "high" },
    });
    await runTurn(root.id, "Ship the pricing page.", "orchestrator seed");
    const children = [];
    const seeds = [
      ["explorer", "Survey the pricing components", "Survey the pricing components."],
      ["designer", "Sketch the pricing toggle", "Sketch the pricing toggle."],
      ["fixer", "Fix the checkout rounding", "Fix the checkout rounding."],
    ];
    for (const [agent, title, text] of seeds) {
      const child = await createSession({
        title,
        parentID: root.id,
        agent,
        model: { providerID: "mock", id: "sable-3-flash", variant: "high" },
      });
      await runTurn(child.id, text, `${title} seed`);
      children.push(child);
    }

    const screen = new Screen(COLS, ROWS);
    terminal = new Bun.Terminal({
      cols: COLS,
      rows: ROWS,
      data(_tty, data) {
        screen.write(data);
      },
    });
    tui = Bun.spawn({
      cmd: [
        "opencode",
        "--server",
        `http://opencode:${password}@127.0.0.1:${serverPort}`,
        "--session",
        root.id,
      ],
      cwd: project,
      env,
      terminal,
    });

    const frames = [];
    let captureTimer;
    try {
      const booted = await waitFor(
        () => screen.text().includes("Ship the pricing page"),
        40_000,
        "session view",
      );
      if (!booted) fail("The TUI did not open the seeded session.");
      if (MODE === "fleet") {
        // The recording starts with the footer readout already sampled.
        if (!(await waitFor(() => /RAM [\d.]+/u.test(screen.text()), 20_000, "resource footer"))) {
          fail("The Resource Monitor footer never appeared.");
        }
      }
      captureTimer = setInterval(() => {
        frames.push(screen.frame());
      }, FRAME_MS);

      if (MODE === "rm") {
        await resourceStory(screen, terminal);
      } else {
        // The panel opens within the first two seconds, so the recording does not
        // spend its opening on a bare session view.
        await wait(200);
        terminal.write("\x10"); // ctrl+p opens the palette
        await wait(250);
        terminal.write("open Agent");
        await wait(350);
        terminal.write("\r");

        const panelSeen = await waitFor(
          () => {
            const text = screen.text();
            return text.includes("agents") && text.includes("Lanes") && text.includes("Explorer");
          },
          15_000,
          "Agent Fleet panel",
        );
        if (!panelSeen) fail("The Agent Fleet panel never appeared.");
        console.log("panel seen");

        await wait(400);
        const revisions = [
          [children[0], "Recheck the component survey.", 0, "explorer"],
          [children[1], "Tighten the toggle spacing.", 150, "designer"],
          [children[2], "Confirm the rounding fix.", 300, "fixer"],
        ];
        const pending = [];
        for (const [child, text, delay, label] of revisions) {
          await wait(delay);
          const startedAt = Date.now();
          await prompt(child.id, text);
          console.log(`prompted ${label}`);
          pending.push(waitIdle(child.id, startedAt, `${label} revision`));
        }
        await Promise.all(pending);
        console.log("revisions finished; final hold");
        await wait(FINAL_HOLD_MS);
      }

      if (frames.length < 20) fail(`Only ${frames.length} frames were captured.`);
      console.log(`captured ${frames.length} frames; rendering`);

      clearInterval(captureTimer);
      captureTimer = undefined;

      await writeFile(
        path.join(screens, "frames.json"),
        JSON.stringify({
          fps: FPS,
          cols: COLS,
          rows: ROWS,
          fontPx: FONT_PX,
          linePx: LINE_PX,
          width: WIDTH,
          defaultFg: DEFAULT_FG,
          defaultBg: DEFAULT_BG,
          frames,
        }),
      );
      // Playwright's CDP client stalls under Bun, so the image pass runs in Node.
      run("node", [
        path.join(here, "render-tui-demo.mjs"),
        "--screens",
        path.basename(screens),
        "--out",
        path.join(assetDir, MODE === "rm" ? "resource-monitor-tui.webp" : "agent-fleet-tui.webp"),
      ]);
      console.log(`mock requests: ${mockLog.length}; isolated state: ${work}`);
    } finally {
      clearInterval(captureTimer);
      try {
        terminal.write("\x03");
        await wait(300);
        terminal.write("\x03");
        await wait(300);
        killTree(tui);
      } catch {
        // already gone
      }
    }
  } finally {
    killTree(server);
    mock.stop(true);
  }
}

try {
  await main();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
