<div align="center">

<img src="./assets/hero-banner.jpg" alt="env-gaze — Eldritch Seascape & AST Secret-Leak Gaze" width="100%" />

<br />

# 👁️ env-gaze

**Zero-dependency AST secret-leak tracer & full-stack environment config drift scanner.**

*When you leak `.env` into the client bundle, the abyss gazes back.* Trace private `process.env` secrets leaking across transitive imports into `"use client"` browser bundles, audit config drift across `.env` / Docker / GitHub Actions / Turborepo, synthesize Zod schemas in **< 25ms**, or unleash the **Eldritch WebGL Outbreak Canvas** (`--ui`) where every AST leak erupts as writhing crimson biomass and staring eyeballs you physically slash to refactor your code.

[**English**](./README.md) · [**简体中文**](./README.zh-CN.md)

### [👁️ Launch Live Eldritch WebGL Demo in Browser (0 Install — Sound On)](https://beibeifen.github.io/env-gaze/)

[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-10b981?style=flat-square)](#why-env-gaze)
[![Bundle Size](https://img.shields.io/badge/CLI_size-95_KB-22d3ee?style=flat-square)](#quick-start)
[![Node Version](https://img.shields.io/badge/node-%3E%3D18-334155?style=flat-square)](#quick-start)
[![SARIF 2.1.0](https://img.shields.io/badge/GitHub_Security-SARIF_2.1.0-6366f1?style=flat-square)](#ci--github-code-scanning)
[![License: MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](./LICENSE)

</div>

---

## Why `env-gaze`?

In modern full-stack codebases (especially with rapid AI-assisted coding in Next.js, Vite, Remix, and Turborepo), environment bugs rarely come from syntax typos inside `.env` files. They come from **cross-file architectural blind spots** that `tsc`, `eslint`, and `dotenv-linter` cannot see:

1. **Transitive Client-Bundle Secret Leaks**: `src/lib/openai.ts` reads `process.env.OPENAI_API_KEY`. Two weeks later, a `"use client"` component imports a tiny formatting helper from `src/utils/prompt.ts`, which value-imports from `src/lib/openai.ts`—dragging server module code into the client module graph.
2. **`NEXT_PUBLIC_` / `VITE_` Blunders**: Someone slaps `NEXT_PUBLIC_STRIPE_SECRET_KEY` on a private key just to make a React component compile, inlining live credentials into public browser JavaScript.
3. **7-Way Config Drift**: A developer adds `process.env.ANTHROPIC_API_KEY` in TypeScript, but forgets `.env.example`, `docker-compose.yml`, `.github/workflows/deploy.yml`, or **`turbo.json`** (silently poisoning Turborepo remote cache hashes or stripping variables in strict mode).
4. **Silent Runtime Typos**: Code reads `process.env.STRIPE_WEBHOOK_SERCET` while `.env` defines `STRIPE_WEBHOOK_SECRET`—compiling cleanly and crashing only when Stripe fires a production webhook at 2 AM.

`env-gaze` scans your AST import graph and every config surface locally in milliseconds, with **0 runtime dependencies**.

<br />

<img src="./assets/hero-gaze.svg" alt="env-gaze terminal output and animated AST client-bundle secret leak graph" width="100%" />

---

## Quick Start

Run directly in any TypeScript, JavaScript, Next.js, Vite, or polyglot repository:

```bash
# Instant terminal report (AST leak paths + full-stack drift matrix)
npx env-gaze

# Launch the interactive Eldritch WebGL Outbreak Canvas locally in your browser
npx env-gaze --ui

# Auto-generate a clean, categorized .env.example and Zod / T3-Env validator
npx env-gaze --write-example --write-t3 src/env.ts

# Export a secret-redacted standalone single-file HTML report for PRs / Slack
npx env-gaze --export gaze-report.html

# Fail CI pipelines on secret leaks or undocumented/drifted variables
npx env-gaze --strict
```

Try it right now inside this repository on the included realistic sample app:

```bash
git clone https://github.com/beibeifen/env-gaze.git
cd env-gaze
npm install && npm run build
npm run demo
```

---

## Key Capabilities

### 1. Type-Aware AST Client-Bundle Leak Tracer
- Models the real bundler module graph via multi-hop BFS from every client boundary (`"use client"`, HTML `<script>` entries, Vite SPA roots, Pages Router UI pages, `.vue` / `.svelte` SFCs).
- **Zero false positives on `import type`**: Distinguishes runtime value imports (`import { fn } from '@/lib/db'`) from compile-time erased TypeScript type imports (`import type { User } from '@/lib/db'` and `import { type User } from '@/lib/db'`).
- Resolves `tsconfig.json` / `jsconfig.json` JSONC `paths` aliases (`@/*`, `~/*`), barrel `index.ts` files, and NodeNext `.js` → `.ts` specifiers.
- Flags `'server-only'` boundary violations before `next build` breaks in CI.

### 2. Eldritch WebGL Outbreak Canvas (`--ui` & GitHub Pages)
- **Full-Bleed Lovecraftian Oil Painting → Visceral WebGL Flesh Outbreak**: When a repository scores `100 / A+`, the viewport rests as a quiet 19th-century cliffside lighthouse seascape. The moment an AST secret leak or config drift is detected, the entire screen convulses with a procedural WebAudio roar, domain-warped GLSL crimson sinews crawl across the viewport, and bloodshot eyeballs burst from torn sockets and press flat against the inside of your monitor glass to stare straight at you.
- **Slash Eyeballs to Refactor Real Code**: Swiping across or clicking any staring eyeball bursts it on the glass and performs real AST/config remediation in the underlying TypeScript & `.env` / Docker / CI files (splitting pure helpers, adding `import 'server-only'`, patching missing keys, and fixing typos) until the flesh shrivels back into the calm seascape.
- **100% Client-Side Local Folder & GitHub Repo Inspection**: Open any local project folder (`0 bytes uploaded`) or inspect any public `owner/repo` directly in the browser, with automatic `.env` secret redaction (`sk-demo-•••••• [REDACTED]`).

### 3. Six-Surface Full-Stack Drift Matrix & Fuzzy Typo Detection
Cross-checks every variable read in source code against:
- **Local `.env` files** (`.env`, `.env.local`, `.env.production` — plus checks `.gitignore` protection!)
- **Templates** (`.env.example`, `.env.sample`, `.env.template`)
- **Containers** (`docker-compose.yml`, `compose.yaml`, `Dockerfile` `ENV`/`ARG` & `${VAR}` interpolation)
- **CI/CD** (`.github/workflows/*.yml` `env:` blocks, `${{ secrets.* }}`, `${{ vars.* }}`)
- **Monorepo Build Graphs** (`turbo.json` `globalEnv`, `tasks.*.env`, `passThroughEnv`)
- **Edge & Cloud Manifests** (`vercel.json`, `wrangler.toml`, `netlify.toml`)
- **Levenshtein Typo Matching**: Pairs unmatched code reads against nearby config keys (`STRIPE_WEBHOOK_SERCET` → `STRIPE_WEBHOOK_SECRET`) and flags unused **zombie variables**.

---

## How It Compares

| Capability | `env-gaze` | `dotenv-linter` | `@t3-oss/env` | `gitleaks` |
| :--- | :---: | :---: | :---: | :---: |
| **Multi-hop AST `"use client"` leak tracing** | ✅ (`import type` aware) | ❌ | Runtime/build manual setup | ❌ |
| **Code ↔ `.env.example` / Docker / Actions / `turbo.json` matrix** | ✅ | ❌ (`.env` syntax only) | ❌ | ❌ |
| **Fuzzy variable typo matching (`SERCET` → `SECRET`)** | ✅ | ❌ | ❌ | ❌ |
| **Auto-generates `.env.example` + Zod / `@t3-oss/env` schema** | ✅ | ❌ | *(Consumes schema)* | ❌ |
| **Interactive WebGL outbreak studio & single-file HTML report** | ✅ | ❌ | ❌ | ❌ |
| **Unignored `.env` & public-prefix secret detection** | ✅ | ❌ | Partial | ✅ (Git history) |
| **Runtime dependencies** | **0** | Rust binary | `zod` | Go binary |

---

## CLI Reference

```text
Usage:
  npx env-gaze [directory] [options]

Interactive & Export:
  --ui                    Launch local interactive Eldritch WebGL Studio
  --port <number>         Custom port for --ui (default: 4580)
  --no-open               Do not auto-open browser with --ui
  --export <file.html>    Export standalone single-file interactive HTML report (secrets redacted)

Auto-Fix Generators:
  --write-example [path]  Generate clean, categorized .env.example (default: .env.example)
  --write-zod [path]      Generate pure Zod runtime validator (default: src/env.ts)
  --write-t3 [path]       Generate @t3-oss/env-nextjs client/server schema (default: src/env.ts)

CI & Output Formats:
  --strict, --ci          Exit with code 1 on any critical issue or config drift warning
  --fail-on-leaks         Exit with code 1 only on client-bundle secret leaks / critical issues
  --ignore <dirs>         Comma-separated relative paths to skip (e.g. fixtures,examples)
  --format <fmt>          Output format: pretty | json | markdown | sarif
  --json / --sarif        Shorthand for --format json / --format sarif
  --verbose               Show all variables in matrix without truncation
  --no-color              Disable ANSI terminal colors
```

---

## CI & GitHub Code Scanning

```yaml
name: Environment Security & Drift Audit
on: [push, pull_request]

jobs:
  env-gaze:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4
      - name: Run env-gaze SARIF scan
        run: npx env-gaze --sarif > env-gaze.sarif
      - name: Upload results to GitHub Code Scanning
        uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: env-gaze.sarif
      - name: Enforce zero client secret leaks
        run: npx env-gaze --fail-on-leaks
```

---

## License

[MIT](./LICENSE)
