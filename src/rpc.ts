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

const groupSampleSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    cpuPct: { type: "number" },
    memory: { type: "number" },
    processes: { type: "number" },
  },
  required: ["id", "memory", "processes"],
  additionalProperties: false,
} as const;

const componentRowSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    group: { type: "string" },
    label: { type: "string" },
    detail: { type: "string" },
    depth: { type: "number" },
    memory: { type: "number" },
    cpuPct: { type: "number" },
  },
  required: ["key", "group", "label", "depth"],
  additionalProperties: false,
} as const;

const sampleSchema = {
  type: "object",
  properties: {
    time: { type: "number" },
    groups: { type: "array", items: groupSampleSchema },
    system: {
      type: "object",
      properties: {
        cpuPct: { type: "number" },
        usedMemory: { type: "number" },
        totalMemory: { type: "number" },
      },
      required: ["usedMemory", "totalMemory"],
      additionalProperties: false,
    },
    rows: { type: "array", items: componentRowSchema },
  },
  required: ["time", "groups", "system"],
  additionalProperties: false,
} as const;

const clientInputSchema = {
  type: "object",
  properties: { client: { type: "string" } },
  required: ["client"],
  additionalProperties: false,
} as const;

const mcpTargetSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    command: { type: "array", items: { type: "string" } },
    url: { type: "string" },
  },
  required: ["name"],
  additionalProperties: false,
} as const;

const endpointSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    port: { type: "number" },
  },
  required: ["name", "port"],
  additionalProperties: false,
} as const;

const subscribeInputSchema = {
  type: "object",
  properties: {
    client: { type: "string" },
    config: {
      type: "object",
      properties: {
        mcp: { type: "array", items: mcpTargetSchema },
        endpoints: { type: "array", items: endpointSchema },
        plugins: { type: "array", items: { type: "string" } },
      },
      required: ["mcp", "endpoints"],
      additionalProperties: false,
    },
  },
  required: ["client"],
  additionalProperties: false,
} as const;

const emptyOutputSchema = { type: "object", properties: {}, additionalProperties: false } as const;

const subscribeOutputSchema = {
  type: "object",
  properties: {
    sample: sampleSchema,
    history: { type: "array", items: sampleSchema },
  },
  required: ["history"],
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
    "resources.subscribe": {
      input: subscribeInputSchema,
      output: subscribeOutputSchema,
    },
    "resources.ack": {
      input: clientInputSchema,
      output: emptyOutputSchema,
    },
    "resources.unsubscribe": {
      input: clientInputSchema,
      output: emptyOutputSchema,
    },
  },
  events: {
    "settings.changed": { schema: settingsSchema },
    "resources.sample": { schema: sampleSchema },
  },
});
