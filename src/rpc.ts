import { Rpc } from "@opencode/plugin/rpc";

const toggles = {
  agentFleet: { type: "boolean" },
  resourceMonitor: { type: "boolean" },
} as const;

const settingsSchema = {
  type: "object",
  properties: toggles,
  required: ["agentFleet", "resourceMonitor"],
  additionalProperties: false,
} as const;

const settingsPatchSchema = {
  type: "object",
  properties: toggles,
  additionalProperties: false,
} as const;

export const BastionRpc = Rpc.define({
  id: "opencode-bastion",
  methods: {
    "settings.get": {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: settingsSchema,
    },
    "settings.set": {
      input: settingsPatchSchema,
      output: settingsSchema,
    },
  },
  events: {
    "settings.changed": { schema: settingsSchema },
  },
});
