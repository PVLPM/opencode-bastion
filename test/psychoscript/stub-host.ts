// The window context and its services, stubbed the way the host contract declares them — and the
// difference matters: `App` carries a plain `Platform` value, `Layout.Narrow` is a function, and
// `Server.Connected` and `Disposing` are signals read through `Connect` (api.md:375, 328, 184, 92).
// gui/ is plain CommonJS, so a test drives it with these instead of mocking the host modules.

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export type Settings = Readonly<{ agentFleet: boolean; resourceMonitor: boolean }>;

type Platform = "macos" | "windows" | "linux";

interface Connection {
  readonly Connected: boolean;
}

interface StubSignal<Arg> {
  readonly Connect: (callback: (arg: Arg) => void) => Connection;
  readonly fire: (arg: Arg) => void;
}

function stubSignal<Arg>(): StubSignal<Arg> {
  const callbacks: Array<(arg: Arg) => void> = [];
  return {
    Connect: (callback) => {
      callbacks.push(callback);
      return { Connected: true };
    },
    fire: (arg) => {
      for (const callback of callbacks) callback(arg);
    },
  };
}

/** Resolves after the microtask queue has run the pending answer callbacks. */
export function flush(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface ServerEvent {
  readonly type: string;
  readonly data?: Json;
}

interface RpcAnswer {
  readonly ok: boolean;
  readonly status: number;
  readonly json?: Json;
}

interface ServerService {
  readonly Connected: StubSignal<boolean>;
  readonly OnEvent: (prefix: string) => StubSignal<ServerEvent>;
  readonly RpcAsync: (rpcId: string, method: string, input?: Json) => Promise<RpcAnswer>;
}

interface ConsoleService {
  /** `Console.Warn` is variadic in the contract: a line, and the cause it was given with. */
  readonly Warn: (message: string, cause?: unknown) => void;
  /** What a feature threw: the host's `Console.Error` writes one line and raises nothing. */
  readonly Error: (error: Error) => void;
}

interface LayoutService {
  readonly Narrow: () => boolean;
  readonly OpenPanel: () => void;
}

interface AppService {
  readonly Platform: Platform;
}

type Service = ServerService | ConsoleService | LayoutService | AppService;

interface ScriptSignal {
  readonly Fire: () => void;
  readonly Version: () => number;
}

/** The one field a panel, pill, slot or settings page spec gives the stub. */
interface IdSpec {
  readonly id: string;
}

interface CommandSpec {
  readonly id: string;
  readonly bind: string;
  readonly enabled: () => boolean;
}

interface MenuItemSpec {
  readonly id: string;
  readonly when: () => boolean;
}

type ContributionKind = "command" | "menuItem" | "panel" | "pill" | "settingsPage" | "slot";

type RecordedContribution =
  | Readonly<{ kind: "command"; spec: CommandSpec }>
  | Readonly<{ kind: "menuItem"; spec: MenuItemSpec }>
  | Readonly<{ kind: "panel"; spec: IdSpec }>
  | Readonly<{ kind: "pill"; spec: IdSpec }>
  | Readonly<{ kind: "settingsPage"; spec: IdSpec }>
  | Readonly<{ kind: "slot"; spec: IdSpec }>;

interface StubContext {
  readonly AddCommand: (spec: CommandSpec) => void;
  readonly AddMenuItem: (spec: MenuItemSpec) => void;
  readonly AddPanel: (spec: IdSpec) => void;
  readonly AddComposerPill: (spec: IdSpec) => void;
  readonly AddSettingsPage: (spec: IdSpec) => void;
  readonly AddSlot: (spec: IdSpec) => void;
  readonly CreateSignal: () => ScriptSignal;
  readonly Disposing: StubSignal<string>;
  readonly GetService: (name: string) => Service;
}

export interface StubOptions {
  readonly settings: Settings;
  readonly platform?: Platform;
  readonly narrow?: boolean;
  /** Holds every `settings.get` open until `answerRead`, `failRead` or `releaseReads` settles it. */
  readonly holdReads?: boolean;
  /** Answers every `settings.get` with a 404, as a server part that is not there does. */
  readonly failReads?: boolean;
}

/** A held `settings.get`: it answers when the test says how it ends, and only then. */
interface HeldRead {
  readonly answer: () => void;
  readonly fail: () => void;
}

export interface StubHost {
  readonly ctx: StubContext;
  readonly connected: StubSignal<boolean>;
  /** Fires `settings.changed` with the payload the server part would publish. */
  readonly announce: (settings: Json | undefined) => void;
  readonly dispose: () => void;
  readonly kinds: () => ReadonlyArray<ContributionKind>;
  readonly command: () => CommandSpec | undefined;
  readonly menuItem: () => MenuItemSpec | undefined;
  /** How many `settings.get` calls reached the server. */
  readonly reads: () => number;
  /** The warning lines the plugin wrote, in order. */
  readonly logs: () => ReadonlyArray<string>;
  /** The cause each of those lines was written with, in the same order. */
  readonly causes: () => ReadonlyArray<unknown>;
  /** The error lines the plugin wrote, in order: a feature's `register` that threw, and so on. */
  readonly errors: () => ReadonlyArray<string>;
  readonly failReads: (on: boolean) => void;
  readonly holdReads: (on: boolean) => void;
  /** Answers the held read at `index`, oldest first, with the settings the server stores. */
  readonly answerRead: (index: number) => void;
  /** Rejects the held read at `index`, oldest first: the server stopped before it answered. */
  readonly failRead: (index: number) => void;
  readonly releaseReads: () => void;
}

const SETTINGS_CHANGED = "rpc.opencode-bastion.settings.changed";

export function createStubHost(options: StubOptions): StubHost {
  const platform: Platform = options.platform ?? "linux";
  const narrow = options.narrow ?? false;
  const stored: Settings = options.settings;
  const contributions: RecordedContribution[] = [];
  const logs: string[] = [];
  const causes: unknown[] = [];
  const errors: string[] = [];
  const held: HeldRead[] = [];
  const connected = stubSignal<boolean>();
  const events = stubSignal<ServerEvent>();
  const disposing = stubSignal<string>();
  let failing = options.failReads ?? false;
  let holding = options.holdReads ?? false;
  let reads = 0;

  function read(): Promise<RpcAnswer> {
    reads += 1;
    if (failing) return Promise.resolve({ ok: false, status: 404 });
    if (!holding) return Promise.resolve({ ok: true, status: 200, json: stored });
    return new Promise<RpcAnswer>((resolve, reject) => {
      held.push({
        answer: () => {
          resolve({ ok: true, status: 200, json: stored });
        },
        fail: () => {
          reject(new Error("the server did not answer"));
        },
      });
    });
  }

  /** Takes the held read at `index` out of the queue, so each one is settled once. */
  function takeHeldRead(index: number): HeldRead {
    const entry = held[index];
    if (entry === undefined) throw new Error(`no settings read is pending at index ${index}`);
    held.splice(index, 1);
    return entry;
  }

  function commandSpec(): CommandSpec | undefined {
    for (const contribution of contributions) {
      if (contribution.kind === "command") return contribution.spec;
    }
    return undefined;
  }

  function menuItemSpec(): MenuItemSpec | undefined {
    for (const contribution of contributions) {
      if (contribution.kind === "menuItem") return contribution.spec;
    }
    return undefined;
  }

  const server: ServerService = {
    Connected: connected,
    OnEvent: () => events,
    // The method name is a string on purpose: a rename in gui/lib/rpc.js then answers 404 here
    // instead of matching silently, so drift fails loudly. Only the settings read answers; every
    // other method is one this stub host does not have.
    RpcAsync: async (_rpcId, method) => {
      if (method === "settings.get") return read();
      return { ok: false, status: 404 };
    },
  };

  const ctx: StubContext = {
    AddCommand: (spec) => {
      contributions.push({ kind: "command", spec });
    },
    AddMenuItem: (spec) => {
      contributions.push({ kind: "menuItem", spec });
    },
    AddPanel: (spec) => {
      contributions.push({ kind: "panel", spec });
    },
    AddComposerPill: (spec) => {
      contributions.push({ kind: "pill", spec });
    },
    AddSettingsPage: (spec) => {
      contributions.push({ kind: "settingsPage", spec });
    },
    AddSlot: (spec) => {
      contributions.push({ kind: "slot", spec });
    },
    CreateSignal: () => {
      let version = 0;
      return {
        Fire: () => {
          version += 1;
        },
        Version: () => version,
      };
    },
    Disposing: disposing,
    GetService: (name) => {
      if (name === "Server") return server;
      if (name === "Console") {
        return {
          Warn: (message, cause) => {
            logs.push(message);
            causes.push(cause);
          },
          Error: (error) => {
            errors.push(String(error));
          },
        };
      }
      if (name === "Layout") return { Narrow: () => narrow, OpenPanel: () => undefined };
      if (name === "App") return { Platform: platform };
      throw new Error(`the stub host has no ${name} service`);
    },
  };

  return {
    ctx,
    connected,
    kinds: () => contributions.map((contribution) => contribution.kind),
    command: commandSpec,
    menuItem: menuItemSpec,
    reads: () => reads,
    logs: () => logs,
    causes: () => causes,
    errors: () => errors,
    failReads: (on) => {
      failing = on;
    },
    holdReads: (on) => {
      holding = on;
    },
    answerRead: (index) => {
      takeHeldRead(index).answer();
    },
    failRead: (index) => {
      takeHeldRead(index).fail();
    },
    releaseReads: () => {
      for (const entry of held.splice(0, held.length)) entry.answer();
    },
    announce: (settings) => {
      events.fire(
        settings === undefined
          ? { type: SETTINGS_CHANGED }
          : { type: SETTINGS_CHANGED, data: settings },
      );
    },
    dispose: () => {
      disposing.fire("disable");
    },
  };
}
