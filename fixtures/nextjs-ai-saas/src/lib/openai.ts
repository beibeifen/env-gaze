export type AiModelId = 'gpt-4.1' | 'claude-4-sonnet';

// Server-side LLM client initialization (missing `import 'server-only'`!)
export const openaiConfig = {
  apiKey: process.env.OPENAI_API_KEY,
  fallbackAnthropicKey: process.env.ANTHROPIC_API_KEY,
  appOrigin: process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
};

export function estimatePromptCost(tokens: number, model: AiModelId): number {
  return model === 'gpt-4.1' ? tokens * 0.00001 : tokens * 0.000015;
}
