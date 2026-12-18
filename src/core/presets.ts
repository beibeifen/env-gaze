import type { VirtualFile } from './types.js';

export interface DemoPreset {
  id: string;
  name: string;
  nameZh: string;
  badge: string;
  badgeZh: string;
  description: string;
  descriptionZh: string;
  files: VirtualFile[];
}

export const DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'nextjs-ai-saas',
    name: 'Next.js 15 AI SaaS (Vibe-Coded Leak)',
    nameZh: 'Next.js 15 AI SaaS（典型 Vibe Coding 密钥泄漏现场）',
    badge: '3 Critical Bugs',
    badgeZh: '3 个致命隐患',
    description:
      'A realistic Next.js App Router SaaS where a "use client" component indirectly pulls OPENAI_API_KEY across 3 import hops, exposes a Stripe secret with NEXT_PUBLIC_, and has a typo in webhook config.',
    descriptionZh:
      '真实还原 AI 辅助开发翻车现场："use client" 组件隔了 3 层 import 把 OPENAI_API_KEY 拖进浏览器包、误用 NEXT_PUBLIC_ 暴露 Stripe 私钥、Webhook 变量拼写错误及 Docker 漏配。',
    files: [
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: 'acme-ai-copilot',
            version: '0.4.0',
            dependencies: {
              next: '15.1.0',
              react: '19.0.0',
              openai: '^4.77.0',
              stripe: '^17.5.0',
            },
          },
          null,
          2
        ),
      },
      {
        path: 'tsconfig.json',
        content: `{
  // Standard Next.js path alias
  "compilerOptions": {
    "paths": {
      "@/*": ["./src/*"]
    }
  }
}`,
      },
      {
        path: '.gitignore',
        content: `node_modules/
.next/
.env
.env*.local
`,
      },
      {
        path: '.env',
        content: `NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_STRIPE_SECRET_KEY=sk_demo_stripe_live_secret_simulation_01
OPENAI_API_KEY=sk-demo-openai-project-secret-simulation-01
ANTHROPIC_API_KEY=sk-demo-anthropic-secret-simulation-01
DATABASE_URL=postgresql://app:demo_db_pwd@db.internal:5432/prod
STRIPE_WEBHOOK_SECRET=whsec_demo_webhook_signing_simulation_01
PORT=3000
`,
      },
      {
        path: '.env.example',
        content: `NEXT_PUBLIC_APP_URL=http://localhost:3000
OPENAI_API_KEY=sk-proj-your_openai_key_here
DATABASE_URL=postgresql://postgres:password@localhost:5432/acme
STRIPE_WEBHOOK_SECRET=whsec_your_webhook_secret_here
LEGACY_SENDGRID_API_KEY=SG.old_unused_key_here
`,
      },
      {
        path: 'docker-compose.yml',
        content: `services:
  web:
    build: .
    ports:
      - "\${PORT:-3000}:3000"
    environment:
      - NEXT_PUBLIC_APP_URL=https://copilot.acme.dev
      - OPENAI_API_KEY=\${OPENAI_API_KEY}
      - DATABASE_URL=\${DATABASE_URL}
      - LEGACY_SENDGRID_API_KEY=\${LEGACY_SENDGRID_API_KEY}
`,
      },
      {
        path: '.github/workflows/deploy.yml',
        content: `name: Deploy Production
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      NEXT_PUBLIC_APP_URL: https://copilot.acme.dev
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
      DATABASE_URL: \${{ secrets.DATABASE_URL }}
      STRIPE_WEBHOOK_SECRET: \${{ secrets.STRIPE_WEBHOOK_SECRET }}
    steps:
      - run: npm run build
`,
      },
      {
        path: 'src/lib/openai.ts',
        content: `export type AiModelId = 'gpt-4.1' | 'claude-4-sonnet';

// Server-side LLM client initialization (missing \`import 'server-only'\`!)
export const openaiConfig = {
  apiKey: process.env.OPENAI_API_KEY,
  fallbackAnthropicKey: process.env.ANTHROPIC_API_KEY,
  appOrigin: process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000',
};

export function estimatePromptCost(tokens: number, model: AiModelId): number {
  return model === 'gpt-4.1' ? tokens * 0.00001 : tokens * 0.000015;
}
`,
      },
      {
        path: 'src/utils/prompt-formatter.ts',
        content: `// Shared utility inadvertently value-importing from openai.ts!
import { estimatePromptCost, type AiModelId } from '@/lib/openai';

export function formatTokenBadge(tokens: number, model: AiModelId): string {
  const usd = estimatePromptCost(tokens, model);
  return \`\${tokens} tok (~$\${usd.toFixed(4)})\`;
}
`,
      },
      {
        path: 'src/app/chat/ChatComposer.tsx',
        content: `'use client';

// Try editing line 4 to \`import type { AiModelId } from '@/lib/openai'\`
// and decoupling prompt-formatter to watch the critical leak disappear live!
import { formatTokenBadge } from '@/utils/prompt-formatter';
import type { AiModelId } from '@/lib/openai';

export function ChatComposer({ tokens, model }: { tokens: number; model: AiModelId }) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
  return \`[\${appUrl}] Cost: \${formatTokenBadge(tokens, model)}\`;
}
`,
      },
      {
        path: 'src/app/pricing/CheckoutButton.tsx',
        content: `'use client';

export function CheckoutButton() {
  // CRITICAL BLUNDER: Developer prefixed a secret key with NEXT_PUBLIC_ so React could read it!
  const stripeKey = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;
  return \`Checkout initialized (\${Boolean(stripeKey)})\`;
}
`,
      },
      {
        path: 'src/lib/db.ts',
        content: `import 'server-only';

export interface UserRecord {
  id: string;
  email: string;
}

export const dbConnectionString = process.env.DATABASE_URL;
`,
      },
      {
        path: 'src/app/chat/UserAvatar.tsx',
        content: `'use client';

// SAFE: TypeScript \`import type\` is erased at compile time — env-gaze knows this does NOT leak DATABASE_URL!
import type { UserRecord } from '@/lib/db';

export function renderUserEmail(user: UserRecord): string {
  return user.email;
}
`,
      },
      {
        path: 'src/app/api/webhooks/stripe/route.ts',
        content: `import { dbConnectionString } from '@/lib/db';

export async function POST() {
  // Subtle typo: SERCET instead of SECRET! Crashes only when Stripe sends a live webhook.
  const secret = process.env.STRIPE_WEBHOOK_SERCET;
  const port = process.env.PORT ?? '3000';
  return { ok: Boolean(secret && dbConnectionString), port };
}
`,
      },
    ],
  },
  {
    id: 'turborepo-monorepo',
    name: 'Turborepo Monorepo (Cache & gitignore Hazard)',
    nameZh: 'Turborepo 全栈工程（构建缓存污染与 .env 裸奔）',
    badge: 'Turbo + Git Risk',
    badgeZh: '缓存与泄露风险',
    description:
      'A Turborepo monorepo where build-time env vars are missing from turbo.json (breaking remote cache invalidation) and a live .env file is missing from .gitignore.',
    descriptionZh:
      '展示 Monorepo 高频事故：新加的 REDIS_URL 与 RESEND_API_KEY 漏配进 turbo.json 导致远程构建缓存异常，且包含真实密钥的 .env 未被 .gitignore 保护。',
    files: [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'nebula-monorepo', private: true }, null, 2),
      },
      {
        path: '.gitignore',
        content: `node_modules/
dist/
.turbo/
`,
      },
      {
        path: 'turbo.json',
        content: `{
  "$schema": "https://turbo.build/schema.json",
  "globalEnv": ["DATABASE_URL", "NEXT_PUBLIC_API_BASE"],
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "env": ["SENTRY_DSN"]
    }
  }
}`,
      },
      {
        path: '.env',
        content: `DATABASE_URL=postgresql://admin:demo_prod_pwd@db.nebula.io:5432/core
REDIS_URL=rediss://default:demo_redis_token_sim@cache.nebula.io:6379
RESEND_API_KEY=re_demo_resend_secret_simulation_01
NEXT_PUBLIC_API_BASE=https://api.nebula.io
`,
      },
      {
        path: '.env.example',
        content: `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core
NEXT_PUBLIC_API_BASE=http://localhost:4000
OLD_ALGOLIA_INDEX=prod_docs_v1
`,
      },
      {
        path: 'apps/web/src/lib/mailer.ts',
        content: `export const mailerConfig = {
  resendKey: process.env.RESEND_API_KEY,
  redisUrl: process.env.REDIS_URL,
  dbUrl: process.env.DATABASE_URL,
};
`,
      },
      {
        path: 'apps/web/src/components/ApiStatus.tsx',
        content: `'use client';

export function getApiEndpoint() {
  return process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:4000';
}
`,
      },
    ],
  },
  {
    id: 'hardened-reference',
    name: 'Hardened Reference Architecture (100 / A+)',
    nameZh: '满分最佳实践架构（Score 100 / A+）',
    badge: '100 / A+',
    badgeZh: '满分标杆',
    description:
      'Zero leaks, strict server-only boundaries, type-only client imports, and 100% parity across code, .env.example, Docker, and GitHub Actions.',
    descriptionZh:
      '零前端密钥泄漏、严格使用 server-only 与 import type 隔离客户端边界，且代码、.env.example、Docker 与 GitHub Actions 100% 对齐。',
    files: [
      {
        path: 'package.json',
        content: JSON.stringify(
          { name: 'fortress-stack', dependencies: { next: '15.1.0' } },
          null,
          2
        ),
      },
      {
        path: '.gitignore',
        content: `node_modules/\n.next/\n.env\n.env*.local\n`,
      },
      {
        path: '.env.example',
        content: `NEXT_PUBLIC_SITE_URL=http://localhost:3000
DATABASE_URL=postgresql://postgres:password@localhost:5432/fortress
OPENAI_API_KEY=sk-proj-your_openai_key_here
PORT=3000
`,
      },
      {
        path: 'docker-compose.yml',
        content: `services:
  app:
    environment:
      - NEXT_PUBLIC_SITE_URL=\${NEXT_PUBLIC_SITE_URL}
      - DATABASE_URL=\${DATABASE_URL}
      - OPENAI_API_KEY=\${OPENAI_API_KEY}
      - PORT=\${PORT:-3000}
`,
      },
      {
        path: '.github/workflows/ci.yml',
        content: `name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    env:
      NEXT_PUBLIC_SITE_URL: https://fortress.dev
      DATABASE_URL: \${{ secrets.DATABASE_URL }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
    steps:
      - run: npm test
`,
      },
      {
        path: 'src/server/ai.ts',
        content: `import 'server-only';

export interface CompletionResult {
  id: string;
  reply: string;
}

export function createServerClient() {
  const { DATABASE_URL, OPENAI_API_KEY, PORT = '3000' } = process.env;
  return { DATABASE_URL, OPENAI_API_KEY, PORT };
}
`,
      },
      {
        path: 'src/components/ReplyCard.tsx',
        content: `'use client';

import type { CompletionResult } from '../server/ai';

export function formatReply(res: CompletionResult): string {
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';
  return \`[\${site}] \${res.reply}\`;
}
`,
      },
    ],
  },
];
