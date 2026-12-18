<div align="center">

<img src="./assets/hero-banner.jpg" alt="env-gaze — 深渊凝视：克苏鲁深海油画与血肉破屏 AST 密钥追踪器" width="100%" />

<br />

# 👁️ env-gaze

**零运行时依赖的 AST 前端包密钥泄漏追踪器 & 全栈环境变量漂移扫描仪。**

*当你把 `.env` 私钥漏进前端包，深渊也在贴着屏幕凝视你。* **25 毫秒**内顺着 AST `import` 引用链揪出意外渗入 `"use client"` 浏览器包的服务端私钥，交叉比对代码与 `.env` / Docker / GitHub Actions / Turborepo 的配置失配与拼写错误，一键逆向生成 `.env.example` 与 Zod 校验代码；内置**零面板克苏鲁 WebGL 血肉破屏画布 (`--ui`)**——任何密钥泄漏都会让整幅古典灯塔油画剧烈痉挛、被纠缠嘶吼的血肉吞噬并钻出贴紧屏幕死死盯着你的充血巨眼，挥刀斩碎眼球即可现场重构修复真实代码。

[**English**](./README.md) · [**简体中文**](./README.zh-CN.md)

### [👁️ 点此浏览器免安装体验：克苏鲁血肉巨眼跳脸画布（建议开启声音）](https://beibeifen.github.io/env-gaze/)

[![零运行时依赖](https://img.shields.io/badge/dependencies-0-10b981?style=flat-square)](#为什么需要-env-gaze)
[![CLI 体积](https://img.shields.io/badge/CLI_size-95_KB-22d3ee?style=flat-square)](#快速上手)
[![Node 版本](https://img.shields.io/badge/node-%3E%3D18-334155?style=flat-square)](#快速上手)
[![SARIF 2.1.0](https://img.shields.io/badge/GitHub_Security-SARIF_2.1.0-6366f1?style=flat-square)](#接入-github-actions-与代码安全扫描)
[![MIT License](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](./LICENSE)

</div>

---

## 为什么需要 `env-gaze`？

在使用 Cursor / Claude Code / Codex 高速写全栈项目（Next.js、Vite、Remix、Turborepo）的时代，90% 的线上配置事故和密钥泄漏根本不是 `.env` 语法格式写错了，而是 `tsc`、`eslint` 和 `dotenv-linter` 完全看不见的**跨文件架构盲区**：

1. **顺着 `import` 链悄悄漏进前端包**：`src/lib/openai.ts` 里读了 `process.env.OPENAI_API_KEY`。两周后某个 `"use client"` 组件引用了 `src/utils/prompt.ts` 里的一个纯计算小函数，而 `prompt.ts` 又从 `openai.ts` 导入了常量——整条服务端模块链瞬间被拖入前端模块图！
2. **乱加 `NEXT_PUBLIC_` / `VITE_` 前缀**：为了图省事让 React 组件不报错，随手把私钥命名成 `NEXT_PUBLIC_STRIPE_SECRET_KEY`，打包器直接把真实密钥明文硬编码进全网可见的浏览器 JS 包。
3. **七处配置永远对不齐（Config Drift）**：AI 在业务代码里新加了 `process.env.ANTHROPIC_API_KEY`，但忘了同步更新 `.env.example`、`docker-compose.yml`、`.github/workflows/deploy.yml` 以及 **`turbo.json`**（Turborepo 漏声明 `env` 会导致远程缓存哈希污染或严格模式下读到 `undefined`）。
4. **半夜两点才炸的拼写刺客**：代码里写成了 `process.env.STRIPE_WEBHOOK_SERCET`，`.env` 里配的是 `STRIPE_WEBHOOK_SECRET`。编译测试全绿，直到线上真实收到支付回调直接崩溃。

<br />

<img src="./assets/hero-gaze.svg" alt="env-gaze 终端报告与 AST 前端密钥泄漏动态拓扑图" width="100%" />

---

## 快速上手

在任意前端 / 全栈 / Monorepo 项目根目录直接运行（无需安装）：

```bash
# 终端秒出 AST 泄漏路径树 + 全栈配置漂移矩阵
npx env-gaze

# 启动克苏鲁 WebGL 血肉侵蚀与巨眼凝视交互画布
npx env-gaze --ui

# 一键导出自动密钥脱敏、内联全部图像资产的单文件可分享 HTML 报告
npx env-gaze --export gaze-report.html

# 一键逆向生成干净分类的 .env.example 与 @t3-oss/env-nextjs / Zod 校验文件
npx env-gaze --write-example --write-t3 src/env.ts

# 作为 CI 门禁拦截任何前端密钥泄漏与漏配项
npx env-gaze --strict
```

---

## 核心技术与交互亮点

### 1. 识别 `import type` 编译期擦除的精准 AST 泄漏追踪
- 从所有客户端入口（`"use client"`、HTML `<script>`、Vite SPA 入口、Pages Router 页面、`.vue` / `.svelte` 组件）出发做多跳 BFS 模块图遍历。
- **拒绝误报**：精准区分运行时值导入（`import { fn } from '@/lib/db'`）与 TypeScript 编译期擦除的类型导入（`import type { User }` 以及混合写法 `import { type User }`），纯类型跨端引用 **0 误报**。
- 原生解析带注释与尾逗号的 `tsconfig.json` `paths` 路径别名（如 `@/*`、`~/*`）、目录 `index.ts` 与 NodeNext `.js` → `.ts` 映射。

### 2. 克苏鲁油画 & WebGL 全屏血肉巨眼爆发画布 (`--ui` & GitHub Pages)
- **古典灯塔油画 → 全屏血肉侵蚀与贴屏巨眼凝视**：当项目 `100 / A+` 纯净无瑕时，整个视口是一幅静谧无框的 19 世纪克苏鲁悬崖灯塔与海底遗迹油画；一旦存在或写下任何前端密钥泄漏与配置失配，全屏在怪兽嘶吼声中剧烈扭曲震颤，WebGL 着色器驱动粘稠蠕动的深红血肉筋膜迅速爬满整个屏幕，一只只充血眼球撕裂肌肉钻出并重重贴紧显示器玻璃内侧死死盯着你。
- **挥刀斩眼 = 真实 AST 重构与配置补齐**：鼠标划过或刺穿任意紧贴屏幕的眼球，血浆沿玻璃滑落的同时，底层真实 TypeScript 源码与 `.env` / Docker / CI 配置会被现场重构修复（拆分纯函数、注入 `import 'server-only'`、补齐漏配变量、修正拼写错误），血肉随之枯萎退散。
- **纯浏览器离线检视 & 默认密钥脱敏**：支持直接选择本地文件夹离线扫描（0 字节上传）或输入公开 GitHub 仓库 `owner/repo` 在线透视；所有 `.env` 真实密钥默认掩码脱敏。

### 3. 六端配置交叉热力矩阵 + 智能拼写纠错
- 自动打通源码与 **`.env*`**、**`.env.example`**、**`Dockerfile` / `docker-compose.yml`**、**GitHub Actions 工作流**、**`turbo.json`**、**`vercel.json` / `wrangler.toml`**。
- 基于 Levenshtein 编辑距离自动揪出疑似拼写错误，并清理全库 0 引用的**休眠僵尸变量**。

---

## 与现有工具对比

| 能力维度 | `env-gaze` | `dotenv-linter` | `@t3-oss/env` | `gitleaks` |
| :--- | :---: | :---: | :---: | :---: |
| **多跳 AST `"use client"` 前端泄漏追踪** | ✅（识别 `import type`） | ❌ | 需手动编写并接入构建 | ❌ |
| **代码 ↔ `.env.example` / Docker / CI / `turbo.json` 交叉矩阵** | ✅ | ❌（仅查 `.env` 语法） | ❌ | ❌ |
| **编辑距离变量拼写纠错 (`SERCET` → `SECRET`)** | ✅ | ❌ | ❌ | ❌ |
| **一键从现有代码逆向生成 `.env.example` 与 Zod / T3 Schema** | ✅ | ❌ | *(需要手写 Schema)* | ❌ |
| **全屏 WebGL 血肉巨眼交互画布 & 单文件脱敏 HTML 报告** | ✅ | ❌ | ❌ | ❌ |
| **运行时外部依赖数量** | **0** | Rust 二进制 | `zod` | Go binary |

---

## 接入 GitHub Actions 与代码安全扫描

```yaml
name: Environment Gaze Audit
on: [push, pull_request]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npx env-gaze --strict
```

---

## 开源协议

[MIT](./LICENSE)
