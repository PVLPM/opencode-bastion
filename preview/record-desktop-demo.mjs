// One-command Desktop recording: an isolated OpenCode server with a local mock
// model, the worktree's built plugin, and a real Desktop window on a hidden Win32
// desktop, recorded from the app's own screenshots. Windows only. Every frame is the
// real Psychoscript view in the real host, at real speed.
// Run `bun preview/record-desktop-demo.mjs [--mode rm] [--out dir] [--root dir]`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openWindow } from "./desktop-window.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback);
};
const MODE = arg("mode", "fleet");
const root = path.resolve(arg("root", path.join(os.tmpdir(), "bdesk")));
const outDir = path.resolve(repo, arg("out", "docs/images"));
const app = path.resolve(
  arg("app", path.join(process.env.LOCALAPPDATA ?? "", "Programs", "@opencode-aidesktop")),
);
const project = path.join(root, "home", "pricing");
const bin = path.join(root, "bin");
const desktopPidFile = path.join(root, "desktop.pid");

const wait = (ms) => Bun.sleep(ms);
const slashed = (file) => file.replaceAll("\\", "/");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${String(result.status)}`);
}

async function until(check, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await check();
    if (value) return value;
    await wait(200);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function freePort() {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const { port } = probe;
  probe.stop(true);
  return port;
}

function environment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|^OPENCODE|^T3|^ANTHROPIC|^CLAUDE/iu.test(key)) delete env[key];
  }
  return {
    ...env,
    HOME: path.join(root, "home"),
    USERPROFILE: path.join(root, "home"),
    XDG_CONFIG_HOME: path.join(root, "cfg"),
    XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    RUNE_DIRS_ROOT: path.join(root, "rune"),
    OPENCODE_DISABLE_AUTOUPDATE: "true",
  };
}

// ---------------------------------------------------------------- the story

const ROOT_PROMPT = "Ship the new pricing page.";

/** One model step: stream for `hold` seconds, then call a tool or finish. */
const read = (file, hold) => ({ hold, tool: ["read", { path: file }] });
const grep = (pattern, hold) => ({ hold, tool: ["grep", { pattern }] });
const write = (file, content, hold) => ({ hold, tool: ["write", { path: file, content }] });
const say = (reply, hold) => ({ hold, reply });
const checks = (hold) => ({
  hold,
  tool: ["shell", { command: 'bun -e "await Bun.sleep(2500)"' }],
});

const AGENTS = [
  {
    agent: "explorer",
    title: "Pricing data flow",
    prompt: "Map how prices reach checkout",
    model: "sable-3-flash",
    color: "#7aa2f7",
    steps: [
      read("app/page.ts", 2),
      grep("price", 2.5),
      say("Prices flow from the plan table into checkout.", 2),
    ],
  },
  {
    agent: "designer",
    title: "Annual plan toggle",
    prompt: "Design the annual plan toggle",
    model: "quill-2",
    color: "#bb9af7",
    steps: [
      read("app/toggle.css", 2),
      write("app/toggle.css", ".toggle {\n  display: inline-flex;\n  gap: 8px;\n}\n", 1.5),
      say("The annual toggle sits beside the plan names and keeps its width.", 4),
    ],
  },
  {
    agent: "fixer",
    title: "Tier rounding",
    prompt: "Fix tier rounding and stale totals",
    model: "ember-1",
    color: "#9ece6a",
    steps: [
      read("app/total.ts", 2),
      write(
        "app/total.ts",
        "export const total = (n) =>\n  Math.round(n * 1.2 * 100) / 100;\n",
        2.5,
      ),
      checks(1),
      say("Totals round to cents.", 1.5),
    ],
    again: {
      prompt: "Add a proration regression test",
      steps: [
        write("app/total.test.ts", "// proration\nexport const cases = [1, 2, 3];\n", 2),
        checks(0.5),
        say("The regression test passes.", 1.5),
      ],
    },
  },
  {
    agent: "oracle",
    title: "Migration risk",
    prompt: "Review the billing migration risk",
    model: "sable-3",
    color: "#f7768e",
    steps: [read("app/plans.json", 2.5), { hold: 1.5, fail: true }],
    again: {
      prompt: "Retry the billing migration review",
      steps: [read("app/plans.json", 2), say("The migration is safe behind the flag.", 2.5)],
    },
  },
  {
    agent: "validator",
    title: "Checkout copy",
    prompt: "Validate copy across every plan",
    model: "quill-2",
    color: "#e0af68",
    steps: [
      read("app/copy.md", 3),
      grep("annual", 3),
      read("app/plans.json", 3),
      say("Every plan names its billing period and its total.", 4),
    ],
  },
];

const MODELS = {
  "sable-3": ["Sable 3", 5, 25],
  "sable-3-flash": ["Sable 3 Flash", 0.8, 4],
  "quill-2": ["Quill 2", 3, 15],
  "ember-1": ["Ember 1", 1, 6],
};

function textOf(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return String(content ?? "");
  return content.map((part) => String(part?.text ?? "")).join(" ");
}

/** The step this request is at, from the history the host sends back. */
function plan(messages) {
  const users = messages.flatMap((message, at) => (message.role === "user" ? [at] : []));
  const first = textOf(messages[users[0]]);
  const last = textOf(messages[users.at(-1)]);
  const calls = (from) =>
    messages.slice(from).filter((message) => (message.tool_calls?.length ?? 0) > 0).length;

  const child = AGENTS.find((entry) => first.includes(entry.prompt));
  if (child !== undefined) {
    const again = child.again !== undefined && last.includes(child.again.prompt);
    const steps = again ? child.again.steps : child.steps;
    const step = steps[calls(users.at(-1))] ?? say("Done.", 0.5);
    return { ...step, size: 9_000 + calls(0) * 7_000 };
  }

  // The orchestrator: five delegations, then one reaction to each returned agent.
  const spawned = calls(0);
  const size = 38_000 + spawned * 4_000;
  if (messages.at(-1)?.role === "user" && users.length > 1) {
    const done = AGENTS.find((entry) => entry.again !== undefined && last.includes(entry.title));
    const history = JSON.stringify(messages);
    if (done !== undefined && !history.includes(done.again.prompt)) {
      return { hold: 0.8, size, followUp: done };
    }
    return { hold: 0.7, size, reply: "Noted. Waiting for the others." };
  }
  if (users.length === 1 && spawned < AGENTS.length) {
    const next = AGENTS[spawned];
    return {
      hold: spawned === 0 ? 1.6 : 1.1,
      size,
      tool: [
        "subagent",
        { agent: next.agent, description: next.title, prompt: next.prompt, background: true },
      ],
    };
  }
  return { hold: 0.8, size, reply: "All five agents are on it." };
}

/** The child session a finished `subagent` call started, for a follow-up. */
function sessionOf(messages, title) {
  for (const [at, message] of messages.entries()) {
    const call = message.tool_calls?.find((entry) => entry.function?.arguments?.includes(title));
    if (call === undefined) continue;
    const result = messages
      .slice(at + 1)
      .find((entry) => entry.role === "tool" && entry.tool_call_id === call.id);
    const id = /ses_[A-Za-z0-9]+/u.exec(textOf(result))?.[0];
    if (id !== undefined) return id;
  }
  throw new Error(`No session for ${title}.`);
}

let callSequence = 0;

async function answer(request, log) {
  const url = new URL(request.url);
  if (url.pathname.endsWith("/models")) return Response.json({ object: "list", data: [] });
  const body = await request.json();
  const messages = body.messages ?? [];
  const system = messages.filter((message) => message.role === "system").map(textOf);
  const isTitle = /title generator|generate a title/iu.test(system.join(" "));
  const step = isTitle ? { hold: 0, size: 500, reply: "Pricing page launch" } : plan(messages);
  if (step.followUp !== undefined) {
    const { followUp } = step;
    step.tool = [
      "subagent",
      {
        agent: followUp.agent,
        description: followUp.title,
        prompt: followUp.again.prompt,
        background: true,
        sessionID: sessionOf(messages, followUp.title),
      },
    ];
  }
  await appendFile(log, `${step.tool?.[0] ?? (step.fail ? "fail" : "say")} ${body.model}\n`);
  if (step.fail) {
    await wait(step.hold * 1_000);
    return Response.json({ error: { message: "synthetic failure" } }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const chunk = (delta, finish = null, usage = undefined) =>
    encoder.encode(
      `data: ${JSON.stringify({
        id: "demo",
        object: "chat.completion.chunk",
        created: 0,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
        // JSON drops it from every chunk but the last.
        usage,
      })}\n\n`,
    );
  const size = step.size;
  const output = 300 + Math.round(size / 40);
  const usage = {
    prompt_tokens: size,
    completion_tokens: output,
    total_tokens: size + output,
    prompt_tokens_details: { cached_tokens: Math.round(size * 0.6) },
  };
  const words = (step.reply ?? "Working through the files now.").split(" ");
  const stream = new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(chunk({ role: "assistant", content: "" }));
        for (const word of words) {
          await wait((step.hold * 1_000) / words.length);
          controller.enqueue(chunk({ content: `${word} ` }));
        }
        if (step.tool !== undefined) {
          const [name, input] = step.tool;
          callSequence += 1;
          controller.enqueue(
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: `call_${callSequence}`,
                  type: "function",
                  function: { name, arguments: JSON.stringify(input) },
                },
              ],
            }),
          );
        }
        controller.enqueue(chunk({}, step.tool === undefined ? "stop" : "tool_calls", usage));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch {
        // the client went away
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

// ---------------------------------------------------------------- the setup

/** A process that idles with small CPU pulses, so the charts have something to draw. */
const PULSE = `
let n = 0;
const parent = process.ppid;
setInterval(() => {
  try { process.kill(parent, 0); } catch { process.exit(0); }
  const until = Date.now() + 8 + 30 * Math.max(0, Math.sin((n += 1) / 9 + Number(process.argv[3] ?? 0)));
  while (Date.now() < until);
}, 400);
`;

/** A stdio MCP server with no tools, enough for the host to keep it running. */
const MCP = `${PULSE}
let buffer = "";
process.stdin.on("data", (data) => {
  buffer += data;
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id === undefined) continue;
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1.0.0" } }
      : { tools: [] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
  }
});
`;

async function writeProject() {
  const files = {
    "app/page.ts": "export const price = 8;\n",
    "app/toggle.css": ".toggle {\n  display: flex;\n}\n",
    "app/total.ts": "export const total = (n) => n * 1.2;\n",
    "app/plans.json": '{ "plans": ["starter", "pro", "team"] }\n',
    "app/copy.md": "Billed annual or monthly.\n",
  };
  await mkdir(path.join(project, "app"), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await writeFile(path.join(project, file), text);
  }
  run("git", ["init", "-q"], { cwd: project });
  run("git", ["config", "core.autocrlf", "false"], { cwd: project });
  run("git", ["add", "-A"], { cwd: project });
  const author = ["-c", "user.name=Bastion Demo", "-c", "user.email=demo@example.invalid"];
  run("git", [...author, "commit", "-qm", "seed"], { cwd: project });
}

/**
 * The server part as built, with one change: the collector finds a Desktop by
 * image name and would list the one the user has open, so this copy takes only
 * the recording's own window, by pid.
 */
async function writePlugin() {
  const plugin = path.join(root, "opencode-bastion");
  await cp(path.join(repo, "package.json"), path.join(plugin, "package.json"));
  await cp(path.join(repo, "dist"), path.join(plugin, "dist"), { recursive: true });
  const file = path.join(plugin, "dist", "server.js");
  const source = await readFile(file, "utf8");
  const lookup = /for \(let (\w+) of (\w+)\) \w+\.test\(\1\.name\) && [^;]*;/u;
  if (!lookup.test(source)) throw new Error("The Desktop lookup is not where it was.");
  const patched = source.replace(
    lookup,
    (_, row, rows) =>
      `let demoPid = Number(demoRead(${JSON.stringify(desktopPidFile)}, "utf8"));\n` +
      `\tfor (let ${row} of ${rows}) ${row}.pid === demoPid && (o = ${row});`,
  );
  await writeFile(file, `import { readFileSync as demoRead } from "node:fs";\n${patched}`);
  await writeFile(desktopPidFile, "0");
  return slashed(plugin);
}

/** Invented plugins: names for the runtime row, one harness child, one local service. */
async function writeExtras(port) {
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "pulse.mjs"), PULSE);
  await writeFile(path.join(bin, "mcp.mjs"), MCP);
  const harness = path.join(bin, "claude.exe");
  await cp(process.execPath, harness);
  const entries = [];
  for (const name of ["lattice-notes", "memory-index", "release-scribe", "sable-lint"]) {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name, type: "module", exports: { ".": "./index.js" } }),
    );
    const spawns =
      name === "release-scribe"
        ? `Bun.spawn([${JSON.stringify(harness)}, ${JSON.stringify(path.join(bin, "pulse.mjs"))}, "x", "2"]);`
        : "";
    await writeFile(
      path.join(dir, "index.js"),
      `let started = false;\nexport default { id: "${name}", setup() { if (!started) { started = true; ${spawns} } } };\n`,
    );
    entries.push(
      name === "memory-index"
        ? { package: slashed(dir), options: { url: `http://127.0.0.1:${port}` } }
        : slashed(dir),
    );
  }
  await writeFile(
    path.join(bin, "service.mjs"),
    `Bun.serve({ port: ${port}, hostname: "127.0.0.1", fetch: () => new Response("") });\n${PULSE}`,
  );
  const server = (name, phase) => ({
    type: "local",
    command: ["bun", slashed(path.join(bin, "mcp.mjs")), name, phase],
  });
  return {
    entries,
    mcp: { servers: { docs: server("docs", "1"), tickets: server("tickets", "4") } },
  };
}

/** The window half as committed, plus the call that opens the demo session. */
async function writeGui(sessionID) {
  const gui = path.join(root, "gui");
  await cp(path.join(repo, "gui"), gui, { recursive: true });
  const file = path.join(gui, "init.js");
  const source = await readFile(file, "utf8");
  const anchor = /startWindow\(ctx, \{[^\n]*\n/u;
  if (!anchor.test(source)) throw new Error("startWindow is not where it was in gui/init.js.");
  await writeFile(
    file,
    source.replace(
      anchor,
      (line) =>
        `${line}  task.delay(2, () => { ctx.GetService("Tabs").Open({ sessionId: "${sessionID}" }); });\n`,
    ),
  );
  return gui;
}

// ---------------------------------------------------------------- the window

/** Logical rect of the first element the selector finds, or undefined. */
async function rect(window, selector) {
  const found = await window.call("find", selector);
  return (found.match ?? found.candidates?.[0])?.rect;
}

const waitFor = (window, selector, label = JSON.stringify(selector)) =>
  until(() => rect(window, selector), 20_000, label);

const middle = ([x, y, w, h]) => ({ x: x + w / 2, y: y + h / 2 });

async function hover(window, selector) {
  const at = middle(await waitFor(window, selector));
  await window.call("input", { event: { type: "move", ...at } });
}

async function click(window, selector) {
  const at = middle(await waitFor(window, selector));
  await window.call("input", { event: { type: "move", ...at } });
  await wait(120);
  await window.call("input", { event: { type: "click", ...at } });
}

/** Resizes until the fleet panel is exactly the frame the README shows. */
async function frameFleet(window) {
  const size = { width: 1_114, height: 902 };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await window.call("window.resize", size);
    await wait(1_500);
    const [, y, w, h] = await waitFor(window, { key: "plugin-opencode-bastion-fleet" });
    if (Math.abs(w - 640) < 1.5 && Math.abs(h - 800) < 1.5) break;
    // The side panel narrows as the window widens, by about 1.4 points a point.
    size.width = Math.round(size.width + (w - 640) / 1.4);
    size.height = Math.round(size.height + 800 - h);
    console.log(`panel ${w}x${h} at y ${y}; window ${size.width}x${size.height}`);
  }
  const [x, y] = await rect(window, { key: "plugin-opencode-bastion-fleet" });
  return { x, y, width: 640, height: 800 };
}

/**
 * Screenshots the window as fast as it answers while the story runs, keeping the
 * time of each, and plays them back on those times. The app's own `record.start`
 * writes a fixed frame rate, so when capturing falls behind, its video runs
 * faster than the window did.
 */
async function record(window, scale, frame, story, name) {
  const dir = path.join(root, "frames");
  await mkdir(dir, { recursive: true });
  const frames = [];
  let running = true;
  const grab = async () => {
    while (running) {
      const file = slashed(path.join(dir, `${frames.length}.png`));
      const asked = performance.now();
      await window.call("snap", { path: file });
      frames.push({ file, at: (asked + performance.now()) / 2 });
      await wait(Math.max(0, 1_000 / 20 - (performance.now() - asked)));
    }
  };
  const grabbing = grab();
  try {
    await story();
  } finally {
    running = false;
    await grabbing;
  }
  const seconds = (frames.at(-1).at - frames[0].at) / 1_000;
  console.log(`captured ${frames.length} frames over ${seconds.toFixed(1)} s`);
  const list = path.join(root, "frames.txt");
  await writeFile(
    list,
    frames
      .map((entry, i) => {
        const next = frames[i + 1]?.at ?? entry.at + 1_000 / 13;
        return `file '${entry.file}'\nduration ${((next - entry.at) / 1_000).toFixed(4)}\n`;
      })
      .join(""),
  );
  const output = path.join(outDir, name);
  const crop = [frame.width, frame.height, frame.x, frame.y].map((n) => Math.round(n * scale));
  await mkdir(outDir, { recursive: true });
  run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-vf",
    `fps=13,crop=${crop.join(":")},scale=${frame.width}:${frame.height}:flags=lanczos`,
    "-c:v",
    "libwebp_anim",
    "-preset",
    "text",
    "-quality",
    "72",
    "-compression_level",
    "6",
    "-loop",
    "0",
    output,
  ]);
  console.log(`${output}: ${((await stat(output)).size / 1_000_000).toFixed(2)} MB`);
}

// ---------------------------------------------------------------- the run

async function main() {
  if (!existsSync(path.join(repo, "dist", "server.js"))) throw new Error("Run `pnpm build` first.");
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  for (const dir of ["cfg/opencode", "data", "state", "cache", "rune"]) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  await writeProject();
  const mockLog = path.join(root, "mock.log");
  const mock = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: (request) => answer(request, mockLog),
  });
  const children = [];
  let window;
  try {
    const plugin = await writePlugin();
    const extras = MODE === "rm" ? await writeExtras(freePort()) : { entries: [] };
    if (MODE === "rm") {
      children.push(Bun.spawn([process.execPath, path.join(bin, "service.mjs")]));
    }
    const agents = Object.fromEntries(
      AGENTS.map((entry) => [
        entry.agent,
        {
          description: entry.title,
          mode: "subagent",
          model: `mock/${entry.model}#medium`,
          color: entry.color,
          permissions:
            entry.agent === "designer"
              ? [{ action: "edit", resource: "*", effect: "ask" }]
              : undefined,
        },
      ]),
    );
    const models = Object.fromEntries(
      Object.entries(MODELS).map(([id, [name, input, output]]) => [
        id,
        {
          name,
          limit: { context: 200_000, output: 16_000 },
          cost: { input, output, cache: { read: input / 10, write: input } },
          variants: [{ id: "medium" }, { id: "high" }],
        },
      ]),
    );
    await writeFile(
      path.join(root, "cfg", "opencode", "opencode.json"),
      JSON.stringify(
        {
          plugins: [plugin, ...extras.entries],
          providers: {
            mock: {
              name: "Lattice",
              package: "@opencode/ai/providers/openai-compatible",
              settings: { baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: "mock" },
              models,
            },
          },
          agents,
          model: "mock/sable-3",
          mcp: extras.mcp,
        },
        null,
        2,
      ),
    );

    const env = environment();
    const port = freePort();
    const serverLog = path.join(root, "server.log");
    const server = Bun.spawn(
      [path.join(app, "opencode-cli.exe"), "serve", "--hostname", "127.0.0.1", "--port", `${port}`],
      { cwd: project, env, stdout: "pipe", stderr: "pipe" },
    );
    children.push(server);
    let output = "";
    const pump = async (stream) => {
      for await (const chunk of stream) {
        const text = new TextDecoder().decode(chunk);
        output += text;
        await appendFile(serverLog, text);
      }
    };
    void pump(server.stdout);
    void pump(server.stderr);
    const password = await until(
      () => output.includes("listening") && /server password (\S+)/u.exec(output)?.[1],
      30_000,
      "the isolated server",
    );
    const base = `http://127.0.0.1:${port}`;
    const api = async (route, body) => {
      const response = await fetch(`${base}${route}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${route} -> ${response.status}: ${text.slice(0, 300)}`);
      return text === "" ? undefined : JSON.parse(text);
    };
    const session = (
      await api("/api/session", {
        title: "Ship the pricing page",
        agent: "build",
        model: { providerID: "mock", id: "sable-3", variant: "high" },
      })
    ).data.id;
    const gui = await writeGui(session);

    window = await openWindow({
      exe: path.join(app, "opencode-desktop.exe"),
      args: ["--plugin-dir", gui],
      // The app writes screenshots and recordings only below its working directory.
      cwd: root,
      env: {
        ...env,
        OPENCODE_SERVER_URL: base,
        OPENCODE_PASSWORD: password,
        OPENCODE_SERVER_PASSWORD: password,
      },
    });
    await writeFile(desktopPidFile, `${window.pid}`);
    console.log(`window pid ${window.pid}, server pid ${server.pid}`);
    await wait(7_000);
    let shots = 0;
    // The app never overwrites a file, so each screenshot takes a new name.
    const snap = () => {
      shots += 1;
      return window.call("snap", { path: slashed(path.join(root, `snap-${shots}.png`)) });
    };

    if (MODE === "rm") {
      // Narrower than this the app drops the session header for its compact layout.
      await window.call("window.resize", { width: 940, height: 900 });
      await wait(1_500);
      const { scale } = await snap();
      const readout = { key: `resource-monitor-readout-anchor:${session}` };
      await waitFor(window, readout, "the header readout");
      // The plots draw the samples taken since the window subscribed.
      console.log("filling the charts");
      // The calls matter: left alone for a minute the hidden window stops answering.
      for (let i = 0; i < 31; i += 1) {
        await wait(2_000);
        await window.call("find", { key: "session-header" });
      }
      const [hx, y] = await waitFor(window, { key: "session-header" });
      const [rx, , width] = await waitFor(window, readout);
      await window.call("input", { event: { type: "move", x: hx + 20, y: y + 300 } });
      await record(
        window,
        scale,
        { x: Math.max(0, rx + width + 4 - 640), y: Math.max(0, y - 10), width: 640, height: 560 },
        async () => {
          await wait(1_200);
          await hover(window, readout);
          await wait(1_500);
          await click(window, readout);
          await wait(1_300);
          await click(window, { key: "group-opencode" });
          await wait(1_200);
          // The plugin names under the server row, two rows below its group.
          const [gx, gy] = await waitFor(window, { key: "group-opencode" });
          await window.call("input", { event: { type: "move", x: gx + 60, y: gy + 45 } });
          await wait(1_500);
          await click(window, { key: "expand-all" });
          await wait(3_000);
        },
        "resource-monitor.webp",
      );
      return;
    }

    // The composer pill opens the panel, as it does for a user.
    await click(window, { text: "1 agent" });
    const frame = await frameFleet(window);
    const { scale } = await snap();
    await record(
      window,
      scale,
      frame,
      async () => {
        await wait(700);
        await api(`/api/session/${session}/prompt`, { text: ROOT_PROMPT });
        const started = Date.now();
        const at = async (seconds) => wait(Math.max(0, started + seconds * 1_000 - Date.now()));
        let approved = false;
        const approve = (async () => {
          const [pending] = await until(
            async () => {
              const list = (await api("/api/permission/request")).data;
              return list.length > 0 && list;
            },
            25_000,
            "the permission request",
          );
          // Long enough to be read before it is answered.
          await wait(5_000);
          await api(`/api/session/${pending.sessionID}/permission/${pending.id}/reply`, {
            decision: "once",
          });
          approved = true;
        })();
        await at(8.6);
        await click(window, { key: "lanes-scale-fit" });
        // Room for all six lanes: drag the region's top edge up, as a user would.
        // The handle answers to no selector; it sits just above the scale buttons,
        // in the middle of the panel.
        const [, fy] = await waitFor(window, { key: "lanes-scale-fit" });
        const grip = { x: frame.x + frame.width / 2, y: fy - 5 };
        for (const [type, up] of [
          ["move", 0],
          ["down", 0],
          ["move", 16],
          ["move", 32],
          ["up", 32],
        ]) {
          await window.call("input", { event: { type, x: grip.x, y: grip.y - up } });
          await wait(100);
        }
        await window.call("input", { event: { type: "move", x: 5, y: 500 } });
        await approve;
        if (!approved) throw new Error("The permission request was never answered.");
        await at(24.5);
        const details = { key: "details-toggle" };
        await click(window, details);
        await at(27.5);
        await click(window, details);
        await window.call("input", { event: { type: "move", x: 5, y: 500 } });
        await at(31);
      },
      "agent-fleet.webp",
    );
  } catch (error) {
    // What the window showed when the story broke, for the person running it.
    await window?.call("snap", { path: slashed(path.join(root, "failed.png")) });
    throw error;
  } finally {
    await window?.close();
    for (const child of children) {
      // The server starts its MCP servers and the harness; take that tree with it.
      spawnSync("taskkill", ["/pid", `${child.pid}`, "/t", "/f"], { stdio: "ignore" });
    }
    mock.stop(true);
  }
}

await main();
process.exit(0);
