import type { ModuleId } from "./module";
import type { Settings } from "./settings";

export interface ToggleCommand {
  readonly id: string;
  readonly title: string;
  readonly run: () => void;
}

const MODULES: readonly {
  readonly id: ModuleId;
  readonly name: string;
  readonly command: string;
}[] = [
  { id: "agentFleet", name: "Agent Fleet", command: "agent-fleet" },
  { id: "resourceMonitor", name: "Resource Monitor", command: "resource-monitor" },
];

export function toggleCommands(
  settings: Settings,
  set: (patch: Partial<Settings>) => void,
): ToggleCommand[] {
  return MODULES.map(({ id, name, command }) => ({
    id: `bastion.${command}.toggle`,
    title: `Bastion: ${settings[id] ? "disable" : "enable"} ${name}`,
    run: () => set({ [id]: !settings[id] }),
  }));
}
