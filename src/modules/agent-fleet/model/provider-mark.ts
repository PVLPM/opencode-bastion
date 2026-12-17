/** The fifteen marks the plugin ships, named as `gui/icons/<mark>.svg`. */
const MARKS = [
  "amazon-bedrock",
  "anthropic",
  "claude-agent",
  "deepseek",
  "github-copilot",
  "google",
  "groq",
  "meta",
  "mistral",
  "moonshotai",
  "openai",
  "opencode",
  "openrouter",
  "xai",
  "zai",
] as const;

export type ProviderMark = (typeof MARKS)[number];

function isMark(value: string): value is ProviderMark {
  return MARKS.some((mark) => mark === value);
}

/** Provider ids the host reports under a name other than the mark's. */
function canonicalProvider(providerID: string): string {
  switch (providerID) {
    case "google-vertex":
    case "google-vertex-anthropic":
      return "google";
    case "moonshotai-cn":
      return "moonshotai";
    case "zai-coding-plan":
    case "zhipuai":
    case "zhipuai-coding-plan":
      return "zai";
    case "opencode-go":
    case "opencode-zen":
      return "opencode";
    case "meta-llama":
      return "meta";
    default:
      return providerID;
  }
}

/**
 * The provider's mark, or absent when it has none: no mark means no icon, so a
 * title column never shows a generic placeholder.
 */
export function providerMark(providerID: string | undefined): ProviderMark | undefined {
  if (providerID === undefined) return undefined;
  const canonical = canonicalProvider(providerID.toLowerCase());
  return isMark(canonical) ? canonical : undefined;
}
