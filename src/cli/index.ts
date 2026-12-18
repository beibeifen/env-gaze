import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  formatReportAsMarkdown,
  formatReportAsSarif,
} from '../core/formatters.js';
import { analyzeWorkspace } from '../core/gaze-engine.js';
import { scanLocalDirectory } from './fs-scanner.js';
import {
  buildStandaloneHtmlReport,
  startInteractiveUiServer,
} from './server.js';
import { renderTerminalReport } from './terminal-renderer.js';

interface CliArgs {
  targetDir: string;
  ignore: string[];
  format: 'pretty' | 'json' | 'markdown' | 'sarif';
  ui: boolean;
  openBrowser: boolean;
  port?: number;
  exportHtml?: string;
  writeExample?: string;
  writeZod?: string;
  writeT3?: string;
  strict: boolean;
  failOnLeaks: boolean;
  verbose: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    targetDir: '.',
    ignore: [],
    format: 'pretty',
    ui: false,
    openBrowser: true,
    strict: false,
    failOnLeaks: false,
    verbose: false,
    noColor: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      args.help = true;
    } else if (arg === '-v' || arg === '--version') {
      args.version = true;
    } else if (arg === '--ui') {
      args.ui = true;
    } else if (arg === '--no-open') {
      args.openBrowser = false;
    } else if (arg === '--ignore' && argv[i + 1]) {
      args.ignore.push(
        ...argv[++i]!
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    } else if (arg === '--port' && argv[i + 1]) {
      args.port = Number(argv[++i]);
    } else if (arg === '--format' && argv[i + 1]) {
      const fmt = argv[++i]!;
      if (fmt === 'json' || fmt === 'markdown' || fmt === 'sarif' || fmt === 'pretty') {
        args.format = fmt;
      }
    } else if (arg === '--json') {
      args.format = 'json';
    } else if (arg === '--sarif') {
      args.format = 'sarif';
    } else if (arg === '--markdown') {
      args.format = 'markdown';
    } else if (arg === '--export' && argv[i + 1]) {
      args.exportHtml = argv[++i]!;
    } else if (arg === '--write-example') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args.writeExample = argv[++i]!;
      } else {
        args.writeExample = '.env.example';
      }
    } else if (arg === '--write-zod') {
      const next = argv[i + 1];
      args.writeZod = next && !next.startsWith('-') ? argv[++i]! : 'src/env.ts';
    } else if (arg === '--write-t3') {
      const next = argv[i + 1];
      args.writeT3 = next && !next.startsWith('-') ? argv[++i]! : 'src/env.ts';
    } else if (arg === '--strict' || arg === '--ci') {
      args.strict = true;
    } else if (arg === '--fail-on-leaks') {
      args.failOnLeaks = true;
    } else if (arg === '--verbose') {
      args.verbose = true;
    } else if (arg === '--no-color') {
      args.noColor = true;
    } else if (!arg.startsWith('-')) {
      args.targetDir = arg;
    }
  }

  return args;
}

const HELP_TEXT = `
  👁️ env-gaze v1.0.0 — Zero-dependency AST secret-leak tracer & full-stack env drift gaze

  Usage:
    npx env-gaze [directory] [options]

  Interactive & Export:
    --ui                    Launch local interactive Eldritch WebGL Outbreak Studio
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
    -h, --help              Show this help message
    -v, --version           Print version
`;

export async function runCli(argv = process.argv.slice(2)): Promise<number> {
  const args = parseCliArgs(argv);

  if (args.help) {
    process.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  if (args.version) {
    process.stdout.write('1.0.0\n');
    return 0;
  }

  const resolvedTarget = path.resolve(args.targetDir);
  try {
    const stat = await fs.stat(resolvedTarget);
    if (!stat.isDirectory()) {
      process.stderr.write(`Error: "${args.targetDir}" is not a directory.\n`);
      return 2;
    }
  } catch {
    process.stderr.write(`Error: Directory "${args.targetDir}" does not exist.\n`);
    return 2;
  }

  const files = await scanLocalDirectory(resolvedTarget, {
    ignorePrefixes: args.ignore,
  });
  const projectName = path.basename(resolvedTarget);
  const report = analyzeWorkspace(files, { projectName });

  // Handle auto-fix file writes
  if (args.writeExample) {
    const dest = path.resolve(resolvedTarget, args.writeExample);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, report.generated.dotenvExample, 'utf8');
    process.stdout.write(`✔ Wrote documented environment template to ${dest}\n`);
  }

  if (args.writeZod) {
    const dest = path.resolve(resolvedTarget, args.writeZod);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, report.generated.zodSchema, 'utf8');
    process.stdout.write(`✔ Wrote Zod environment schema to ${dest}\n`);
  }

  if (args.writeT3) {
    const dest = path.resolve(resolvedTarget, args.writeT3);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, report.generated.t3EnvSchema, 'utf8');
    process.stdout.write(`✔ Wrote @t3-oss/env-nextjs schema to ${dest}\n`);
  }

  if (args.exportHtml) {
    const dest = path.resolve(process.cwd(), args.exportHtml);
    const html = await buildStandaloneHtmlReport(files, report, 'static-export');
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, html, 'utf8');
    process.stdout.write(
      `✔ Exported standalone interactive env-gaze report (secrets redacted) to ${dest}\n`
    );
  }

  // Output report
  if (args.format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (args.format === 'sarif') {
    process.stdout.write(`${formatReportAsSarif(report)}\n`);
  } else if (args.format === 'markdown') {
    process.stdout.write(`${formatReportAsMarkdown(report)}\n`);
  } else {
    const color = args.noColor
      ? false
      : Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    process.stdout.write(
      renderTerminalReport(report, { color, verbose: args.verbose })
    );
  }

  if (args.ui) {
    const srv = await startInteractiveUiServer({
      targetDir: resolvedTarget,
      port: args.port,
      openBrowser: args.openBrowser,
    });
    process.stdout.write(
      `  👁️ Interactive env-gaze Studio running at ${srv.url} (Press Ctrl+C to stop)\n\n`
    );
    await new Promise<void>((resolve) => {
      process.once('SIGINT', () => {
        void srv.close().then(resolve);
      });
      process.once('SIGTERM', () => {
        void srv.close().then(resolve);
      });
    });
    return 0;
  }

  if (args.strict && (report.stats.criticalCount > 0 || report.stats.warningCount > 0)) {
    return 1;
  }
  if (args.failOnLeaks && report.stats.criticalCount > 0) {
    return 1;
  }

  return 0;
}

// Entrypoint execution guard
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('cli/index.ts'));

if (isDirectRun) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(
        `env-gaze fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`
      );
      process.exitCode = 2;
    }
  );
}
