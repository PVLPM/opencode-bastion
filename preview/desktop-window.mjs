// One OpenCode Desktop window on its own Win32 desktop, driven through the app's
// inspect socket. It never appears on a screen or takes focus: SwitchDesktop is
// never called, and input goes to this window only, never to the real pointer.
import { dlopen, FFIType, ptr } from "bun:ffi";
import net from "node:net";

const wide = (text) => Buffer.from(`${text}\0`, "utf16le");

function launch(exe, args, cwd, env) {
  const user32 = dlopen("user32.dll", {
    CreateDesktopW: {
      args: ["ptr", "ptr", "ptr", "u32", "u32", "ptr"].map((type) => FFIType[type]),
      returns: FFIType.ptr,
    },
    CloseDesktop: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const kernel32 = dlopen("kernel32.dll", {
    CreateProcessW: {
      args: ["ptr", "ptr", "ptr", "ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr"].map(
        (type) => FFIType[type],
      ),
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const name = wide("BastionDemo");
  const desktop = user32.symbols.CreateDesktopW(ptr(name), null, null, 0, 0x000f01ff, null);
  if (!desktop) throw new Error("CreateDesktop failed");

  // STARTUPINFOW (104 bytes) names the desktop; PROCESS_INFORMATION is 24 bytes.
  const startup = Buffer.alloc(104);
  startup.writeUInt32LE(104, 0);
  startup.writeBigUInt64LE(BigInt(ptr(name)), 16);
  const info = Buffer.alloc(24);
  const block = wide(
    `${Object.entries(env)
      .map(([key, value]) => `${key}=${value}`)
      .join("\0")}\0`,
  );
  const application = wide(exe);
  const commandLine = wide([exe, ...args].map((part) => `"${part}"`).join(" "));
  const directory = wide(cwd);
  const unicodeEnvironment = 0x400;
  const created = kernel32.symbols.CreateProcessW(
    ptr(application),
    ptr(commandLine),
    null,
    null,
    0,
    unicodeEnvironment,
    ptr(block),
    ptr(directory),
    ptr(startup),
    ptr(info),
  );
  if (!created) throw new Error("CreateProcess failed");
  for (const at of [0, 8]) kernel32.symbols.CloseHandle(Number(info.readBigUInt64LE(at)));
  return {
    pid: info.readUInt32LE(16),
    close: () => user32.symbols.CloseDesktop(desktop),
  };
}

function connect(pipe) {
  return new Promise((resolve) => {
    const socket = net.connect(pipe);
    socket.once("connect", () => resolve(socket));
    socket.once("error", () => resolve(undefined));
  });
}

/** Starts the window and returns its pid, the JSON-RPC `call` and `close`. */
export async function openWindow({ exe, args, cwd, env }) {
  const pipe = `\\\\.\\pipe\\bastion-demo-${process.pid}`;
  const app = launch(exe, [...args, "--inspect-socket", pipe, "--inspect-background"], cwd, env);
  let socket;
  const close = async () => {
    socket?.end();
    try {
      process.kill(app.pid);
    } catch {
      // already gone
    }
    await Bun.sleep(500);
    app.close();
  };
  for (let attempt = 0; attempt < 60 && socket === undefined; attempt += 1) {
    await Bun.sleep(500);
    socket = await connect(pipe);
  }
  if (socket === undefined) {
    await close();
    throw new Error("The window's inspect pipe never opened.");
  }

  const waiting = new Map();
  let buffer = "";
  socket.on("data", (data) => {
    buffer += data;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let sequence = 0;
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      sequence += 1;
      const id = sequence;
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 15_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        waiting.delete(id);
        if (message.error === undefined) resolve(message.result);
        else reject(new Error(`${method}: ${message.error.message}`));
      });
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return { pid: app.pid, call, close };
}
