// Shared utility inadvertently value-importing from openai.ts!
import { estimatePromptCost, type AiModelId } from '@/lib/openai';

export function formatTokenBadge(tokens: number, model: AiModelId): string {
  const usd = estimatePromptCost(tokens, model);
  return `${tokens} tok (~$${usd.toFixed(4)})`;
}
