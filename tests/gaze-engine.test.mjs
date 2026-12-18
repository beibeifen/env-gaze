import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeWorkspace,
  DEMO_PRESETS,
  formatReportAsMarkdown,
  formatReportAsSarif,
} from '../dist/index.js';

test('ignores env references inside comments and plain string literals, but detects template expressions', () => {
  const report = analyzeWorkspace([
    {
      path: 'src/server/auth.ts',
      content: `
        // process.env.COMMENTED_OUT_SECRET
        /*
          const x = process.env.BLOCK_COMMENT_SECRET;
        */
        const helpMsg = "Please configure process.env.FAKE_STRING_SECRET in your shell";
        const tplMsg = \`Token: \${process.env.REAL_TEMPLATE_TOKEN}\`;
        const bracketVal = process.env['BRACKET_API_KEY'] ?? 'fallback';
      `,
    },
    {
      path: '.env.example',
      content: `REAL_TEMPLATE_TOKEN=xxx\nBRACKET_API_KEY=yyy\n`,
    },
  ]);

  const names = report.matrix.map((r) => r.name);
  assert.deepEqual(names.sort(), ['BRACKET_API_KEY', 'REAL_TEMPLATE_TOKEN']);
  const bracketRow = report.matrix.find((r) => r.name === 'BRACKET_API_KEY');
  assert.equal(bracketRow?.hasFallbackInCode, true);
  assert.equal(bracketRow?.fallbackValue, 'fallback');
});

test('extracts destructured process.env, import.meta.env, Deno.env, and Python os.environ', () => {
  const report = analyzeWorkspace([
    {
      path: 'src/config.ts',
      content: `
        const { DATABASE_URL, PORT: serverPort = '8080', REDIS_URL } = process.env;
        const { VITE_PUBLIC_DSN } = import.meta.env;
        const edgeKey = Deno.env.get('EDGE_SIGNING_KEY');
        export { DATABASE_URL, serverPort, REDIS_URL, VITE_PUBLIC_DSN, edgeKey };
      `,
    },
    {
      path: 'scripts/worker.py',
      content: `
        import os
        # os.environ['IGNORED_PY_COMMENT']
        a = os.environ['PY_WORKER_SECRET']
        b = os.getenv('PY_BATCH_SIZE', '50')
      `,
    },
  ]);

  const names = new Set(report.matrix.map((r) => r.name));
  for (const expected of [
    'DATABASE_URL',
    'PORT',
    'REDIS_URL',
    'VITE_PUBLIC_DSN',
    'EDGE_SIGNING_KEY',
    'PY_WORKER_SECRET',
    'PY_BATCH_SIZE',
  ]) {
    assert.ok(names.has(expected), `Expected ${expected} to be detected`);
  }
  assert.ok(!names.has('IGNORED_PY_COMMENT'));

  const portRow = report.matrix.find((r) => r.name === 'PORT');
  assert.equal(portRow?.hasFallbackInCode, true);
  assert.equal(portRow?.fallbackValue, '8080');

  const pyOptRow = report.matrix.find((r) => r.name === 'PY_BATCH_SIZE');
  assert.equal(pyOptRow?.hasFallbackInCode, true);
  assert.equal(pyOptRow?.fallbackValue, '50');
});

test('traces multi-hop AST client-bundle secret leaks while ignoring compile-time `import type` edges', () => {
  const report = analyzeWorkspace([
    {
      path: 'tsconfig.json',
      content: `{
        // JSONC comment in tsconfig
        "compilerOptions": {
          "paths": { "@/*": ["./src/*"] },
        }
      }`,
    },
    {
      path: 'src/lib/secret-ai.ts',
      content: `
        export interface PromptConfig { model: string; }
        export const aiKey = process.env.OPENAI_API_KEY;
        export const calcTokens = (s: string) => s.length;
      `,
    },
    {
      path: 'src/lib/safe-db.ts',
      content: `
        export interface UserRow { id: string; }
        export const dbUrl = process.env.DATABASE_URL;
      `,
    },
    {
      path: 'src/utils/bridge.ts',
      content: `
        import { calcTokens } from '@/lib/secret-ai.js'; // NodeNext .js -> .ts resolution!
        export const measure = (t: string) => calcTokens(t);
      `,
    },
    {
      path: 'src/components/LeakyChat.tsx',
      content: `
        'use client';
        import { measure } from '@/utils/bridge';
        import type { UserRow } from '@/lib/safe-db';
        import { type PromptConfig } from '@/lib/secret-ai';

        export function LeakyChat(u: UserRow, c: PromptConfig) {
          return measure(u.id + c.model);
        }
      `,
    },
    {
      path: 'src/components/SafeProfile.tsx',
      content: `
        'use client';
        import type { UserRow } from '@/lib/safe-db';
        import { type UserRow as AliasedUser } from '@/lib/safe-db';

        export function SafeProfile(u: UserRow, a: AliasedUser) {
          return u.id + a.id;
        }
      `,
    },
  ]);

  // OPENAI_API_KEY must be flagged via 2-hop value import chain: LeakyChat -> bridge -> secret-ai
  const leakedVars = report.leaks.map((l) => l.envName);
  assert.ok(leakedVars.includes('OPENAI_API_KEY'));
  // DATABASE_URL must NOT be flagged because SafeProfile & LeakyChat only use `import type`!
  assert.ok(!leakedVars.includes('DATABASE_URL'));

  const aiLeak = report.leaks.find((l) => l.envName === 'OPENAI_API_KEY');
  assert.equal(aiLeak?.chain.length, 3);
  assert.equal(aiLeak?.chain[0]?.file, 'src/components/LeakyChat.tsx');
  assert.equal(aiLeak?.chain[1]?.file, 'src/utils/bridge.ts');
  assert.equal(aiLeak?.chain[2]?.file, 'src/lib/secret-ai.ts');
});

test('detects public-prefix secrets, typos, Turborepo omissions, unignored .env, and zombies across presets', () => {
  // Preset 1: Next.js AI SaaS
  const saasReport = analyzeWorkspace(DEMO_PRESETS[0].files);
  assert.ok(saasReport.leaks.some((l) => l.envName === 'OPENAI_API_KEY'));
  assert.ok(saasReport.leaks.some((l) => l.envName === 'NEXT_PUBLIC_STRIPE_SECRET_KEY'));
  assert.ok(
    saasReport.issues.some(
      (i) =>
        i.code === 'SUSPECTED_TYPO' &&
        i.envName === 'STRIPE_WEBHOOK_SERCET' &&
        i.relatedVar === 'STRIPE_WEBHOOK_SECRET'
    )
  );
  assert.ok(
    saasReport.issues.some(
      (i) => i.code === 'ZOMBIE_VARIABLE' && i.envName === 'LEGACY_SENDGRID_API_KEY'
    )
  );

  // Preset 2: Turborepo Monorepo
  const turboReport = analyzeWorkspace(DEMO_PRESETS[1].files);
  assert.ok(turboReport.issues.some((i) => i.code === 'UNIGNORED_ENV_SECRET'));
  assert.ok(
    turboReport.issues.some(
      (i) => i.code === 'MISSING_IN_TURBO' && i.envName === 'REDIS_URL'
    )
  );
  assert.ok(turboReport.generated.turboPatch?.includes('REDIS_URL'));

  // Preset 3: Hardened Reference Architecture -> 100 / A+
  const cleanReport = analyzeWorkspace(DEMO_PRESETS[2].files);
  assert.equal(cleanReport.healthScore, 100);
  assert.equal(cleanReport.grade, 'A+');
  assert.equal(cleanReport.leaks.length, 0);
  assert.equal(cleanReport.issues.length, 0);
});

test('generates valid SARIF 2.1.0, PR Markdown, .env.example, and Zod schemas', () => {
  const report = analyzeWorkspace(DEMO_PRESETS[0].files);
  const sarifJson = JSON.parse(formatReportAsSarif(report));
  assert.equal(sarifJson.version, '2.1.0');
  assert.ok(sarifJson.runs[0].results.length >= 3);

  const md = formatReportAsMarkdown(report);
  assert.ok(md.includes('env-gaze Report'));
  assert.ok(md.includes('OPENAI_API_KEY'));

  assert.ok(report.generated.dotenvExample.includes('OPENAI_API_KEY='));
  // Typo & Zombie variables must NOT pollute generated .env.example or Zod schema!
  assert.ok(!report.generated.dotenvExample.includes('STRIPE_WEBHOOK_SERCET'));
  assert.ok(!report.generated.dotenvExample.includes('LEGACY_SENDGRID_API_KEY'));
  assert.ok(report.generated.zodSchema.includes("import { z } from 'zod'"));
  assert.ok(report.generated.t3EnvSchema.includes('@t3-oss/env-nextjs'));
});
