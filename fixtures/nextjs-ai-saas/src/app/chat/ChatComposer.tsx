'use client';

// Try editing line 4 to `import type { AiModelId } from '@/lib/openai'`
// and decoupling prompt-formatter to watch the critical leak disappear live!
import { formatTokenBadge } from '@/utils/prompt-formatter';
import type { AiModelId } from '@/lib/openai';

export function ChatComposer({ tokens, model }: { tokens: number; model: AiModelId }) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
  return `[${appUrl}] Cost: ${formatTokenBadge(tokens, model)}`;
}
