import { Show } from "solid-js";

import { type ProviderMark, providerMark } from "../model/provider-mark";
import amazonBedrock from "./logos/amazon-bedrock.svg?raw";
import anthropic from "./logos/anthropic.svg?raw";
import claudeAgent from "./logos/claude-agent.svg?raw";
import deepseek from "./logos/deepseek.svg?raw";
import githubCopilot from "./logos/github-copilot.svg?raw";
import google from "./logos/google.svg?raw";
import groq from "./logos/groq.svg?raw";
import meta from "./logos/meta.svg?raw";
import mistral from "./logos/mistral.svg?raw";
import moonshotai from "./logos/moonshotai.svg?raw";
import openai from "./logos/openai.svg?raw";
import opencode from "./logos/opencode.svg?raw";
import openrouter from "./logos/openrouter.svg?raw";
import xai from "./logos/xai.svg?raw";
import zai from "./logos/zai.svg?raw";

/** Monochrome marks are build-time assets, so inlining them is safe. */
const MARKS: Readonly<Record<ProviderMark, string>> = {
  "amazon-bedrock": amazonBedrock,
  anthropic,
  "claude-agent": claudeAgent,
  deepseek,
  "github-copilot": githubCopilot,
  google,
  groq,
  meta,
  mistral,
  moonshotai,
  openai,
  opencode,
  openrouter,
  xai,
  zai,
};

/**
 * The provider's mark, in `currentColor`. The slot keeps its width even when the
 * provider has no mark, so titles line up in a column.
 */
export function ProviderLogo(props: { providerID: string | undefined }) {
  const svg = () => {
    const mark = providerMark(props.providerID);
    return mark === undefined ? undefined : MARKS[mark];
  };

  return (
    <span class="bn-logo" aria-hidden="true">
      <Show when={svg()}>{(markup) => <span class="bn-logo__glyph" innerHTML={markup()} />}</Show>
    </span>
  );
}
