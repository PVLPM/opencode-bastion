import { describe, expect, it } from "vitest";

import { pricePlans } from "../../../../src/modules/agent-fleet/model/plan-prices";
import { parsePriceTable } from "../../../../src/modules/agent-fleet/model/pricing";

const ZERO = { input: 0, output: 0 };
const BODY = {
  zhipuai: { models: { "glm-5": { cost: { input: 1, output: 3 } } } },
  deepseek: {
    models: {
      flash: { canonical_model_id: "deepseek/flash-1214", cost: { input: 0.15, output: 0.6 } },
    },
  },
  minimax: { models: { M3: { cost: { input: 0.3, output: 1.2 } } } },
  opencode: { models: { free: { canonical_model_id: "zhipuai/glm-5", cost: ZERO } } },
  "zai-coding-plan": { models: { "glm-5": { canonical_model_id: "zhipuai/glm-5", cost: ZERO } } },
  "minimax-coding-plan": {
    models: {
      M3: { cost: ZERO },
      "DeepSeek-Flash": { canonical_model_id: "deepseek/flash-1214", cost: ZERO },
      unlisted: { cost: ZERO },
    },
  },
  "tencent-token-plan": {
    models: { "glm-5": { canonical_model_id: "zhipuai/glm-5", cost: { input: 2, output: 4 } } },
  },
};

describe("pricePlans", () => {
  const table = parsePriceTable(pricePlans(BODY));

  it.each([
    ["the maker's entry the catalog links", "zai-coding-plan", "glm-5", 1],
    ["the maker's other id for the same model", "minimax-coding-plan", "DeepSeek-Flash", 0.15],
    ["the same id at the plan's own company", "minimax-coding-plan", "M3", 0.3],
    ["the plan's own price when it has one", "tencent-token-plan", "glm-5", 2],
    ["nothing when no maker price is known", "minimax-coding-plan", "unlisted", undefined],
    ["zero for a free model outside a plan", "opencode", "free", 0],
  ])("prices by %s", (_name, provider, model, input) => {
    expect(table?.[provider]?.models?.[model]?.cost?.input).toBe(input);
  });
});
