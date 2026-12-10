export type ModuleId = "agentFleet" | "resourceMonitor";

export type Cleanup = () => void | Promise<void>;

export interface Module<Ctx> {
  readonly id: ModuleId;
  readonly setup: (ctx: Ctx) => Cleanup | void;
}

export interface ModuleHost {
  apply(enabled: Readonly<Record<ModuleId, boolean>>): void;
  dispose(): void;
}

/**
 * Mounts and unmounts modules from the enabled settings, isolating each
 * module's failures so one module cannot take the host or its siblings down.
 */
export function createModuleHost<Ctx>(
  modules: readonly Module<Ctx>[],
  ctx: Ctx,
  log: (message: string, cause: unknown) => void,
): ModuleHost {
  const mounted = new Map<ModuleId, Cleanup | undefined>();
  let disposed = false;

  const reportCleanupFailure = async (id: ModuleId, pending: Promise<void>): Promise<void> => {
    try {
      await pending;
    } catch (error) {
      log(`[bastion] ${id} cleanup failed`, error);
    }
  };

  const unmount = (module: Module<Ctx>): void => {
    const cleanup = mounted.get(module.id);
    mounted.delete(module.id);
    if (cleanup === undefined) return;
    try {
      const pending = cleanup();
      if (pending !== undefined) void reportCleanupFailure(module.id, pending);
    } catch (error) {
      log(`[bastion] ${module.id} cleanup failed`, error);
    }
  };

  return {
    apply(enabled) {
      if (disposed) return;
      for (const module of modules) {
        if (enabled[module.id]) {
          if (mounted.has(module.id)) continue;
          try {
            mounted.set(module.id, module.setup(ctx) ?? undefined);
          } catch (error) {
            log(`[bastion] ${module.id} setup failed`, error);
          }
        } else if (mounted.has(module.id)) {
          unmount(module);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const module of modules) {
        if (mounted.has(module.id)) unmount(module);
      }
    },
  };
}
