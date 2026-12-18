import type { ConfigSurfaceKind, VariableMatrixRow, GazeReport } from '../core/types.js';

export interface RenderOptions {
  color?: boolean;
  verbose?: boolean;
}

function createPalette(enabled: boolean) {
  const wrap = (code: string, reset = '\x1b[0m') =>
    enabled ? (s: string) => `${code}${s}${reset}` : (s: string) => s;

  return {
    bold: wrap('\x1b[1m'),
    dim: wrap('\x1b[2m'),
    red: wrap('\x1b[31m'),
    brightRed: wrap('\x1b[91m'),
    green: wrap('\x1b[32m'),
    brightGreen: wrap('\x1b[92m'),
    yellow: wrap('\x1b[33m'),
    cyan: wrap('\x1b[36m'),
    brightCyan: wrap('\x1b[96m'),
    magenta: wrap('\x1b[35m'),
    gray: wrap('\x1b[90m'),
    bgRed: wrap('\x1b[41m\x1b[97m\x1b[1m'),
    bgGreen: wrap('\x1b[42m\x1b[30m\x1b[1m'),
    bgYellow: wrap('\x1b[43m\x1b[30m\x1b[1m'),
    bgCyan: wrap('\x1b[46m\x1b[30m\x1b[1m'),
  };
}

function padRight(str: string, width: number): string {
  const visibleLen = stripAnsi(str).length;
  if (visibleLen >= width) return str;
  return str + ' '.repeat(width - visibleLen);
}

export function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

const SURFACE_SHORT_LABELS: Record<ConfigSurfaceKind, string> = {
  dotenv: '.env',
  'dotenv-example': '.example',
  docker: 'Docker',
  'github-actions': 'GH-CI',
  turborepo: 'Turbo',
  cloud: 'Cloud',
};

export function renderTerminalReport(
  report: GazeReport,
  opts: RenderOptions = {}
): string {
  const useColor =
    opts.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
  const c = createPalette(useColor);
  const lines: string[] = [];

  const barWidth = 20;
  const filled = Math.round((report.healthScore / 100) * barWidth);
  const rawBar = '█'.repeat(filled) + '░'.repeat(Math.max(0, barWidth - filled));
  const colorScore =
    report.healthScore >= 88
      ? c.brightGreen
      : report.healthScore >= 70
        ? c.yellow
        : c.brightRed;

  lines.push('');
  lines.push(
    `  ${c.bgCyan(' ENV-GAZE ')} ${c.bold(report.projectName)}  ${c.gray(
      `• ${report.stats.filesScanned} code files • ${report.stats.configFilesScanned} config files • ${report.durationMs}ms`
    )}`
  );
  lines.push(
    `  ${c.dim('Health Score:')} ${colorScore(rawBar)} ${colorScore(
      c.bold(`${report.healthScore}/100 (${report.grade})`)
    )}`
  );
  lines.push('');

  // 1. AST Client-Bundle Secret Leaks
  if (report.leaks.length > 0) {
    lines.push(
      `  ${c.bgRed(` 🚨 ${report.leaks.length} CLIENT-BUNDLE SECRET LEAK${report.leaks.length > 1 ? 'S' : ''} DETECTED `)}`
    );
    lines.push('');

    for (const leak of report.leaks) {
      const kindLabel =
        leak.kind === 'public-prefix-secret'
          ? 'Public Prefix Secret Exposure'
          : leak.kind === 'server-only-violation'
            ? "'server-only' Boundary Violation"
            : leak.kind === 'direct-client-access'
              ? 'Direct Client Bundle Read'
              : `${leak.chain.length - 1}-Hop Client AST Import Leak`;

      lines.push(
        `  ${c.brightRed('●')} ${c.bold(c.brightRed(leak.envName))} ${c.gray('—')} ${c.yellow(kindLabel)}`
      );

      leak.chain.forEach((hop, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === leak.chain.length - 1;
        const connector =
          leak.chain.length === 1
            ? '└──▶'
            : isFirst
              ? '┌──▶'
              : isLast
                ? '└──▶'
                : '├──▶';
        const tag =
          hop.boundary === 'client'
            ? c.brightRed('[client]')
            : isLast
              ? c.magenta('[secret]')
              : c.cyan(`[${hop.boundary}]`);

        lines.push(
          `    ${c.gray(connector)} ${tag} ${c.bold(`${hop.file}:${hop.line}`)}  ${c.dim(hop.snippet)}`
        );
      });

      lines.push(`    ${c.cyan('↳ Fix:')} ${leak.remediation}`);
      lines.push('');
    }
  } else {
    lines.push(
      `  ${c.brightGreen('✔')} ${c.bold('Zero client-bundle secret leaks across AST import graph')}`
    );
    lines.push('');
  }

  // 2. Full-Stack Config Drift Matrix
  if (report.matrix.length > 0) {
    const activeSurfaces: ConfigSurfaceKind[] =
      report.stats.activeSurfaces.length > 0
        ? report.stats.activeSurfaces
        : ['dotenv', 'dotenv-example'];

    lines.push(`  ${c.bold('Full-Stack Environment Matrix')} ${c.gray(`(${report.matrix.length} variables)`)}`);
    const nameWidth = Math.min(
      34,
      Math.max(18, ...report.matrix.map((r) => r.name.length + 2))
    );

    const headerCells = [
      padRight(c.dim('Variable'), nameWidth),
      padRight(c.dim('Boundary'), 10),
      padRight(c.dim('Code'), 7),
      ...activeSurfaces.map((s) => padRight(c.dim(SURFACE_SHORT_LABELS[s]), 9)),
      c.dim('Status'),
    ];
    lines.push(`  ${headerCells.join(' ')}`);
    lines.push(`  ${c.gray('─'.repeat(nameWidth + 28 + activeSurfaces.length * 10))}`);

    const displayRows = opts.verbose ? report.matrix : report.matrix.slice(0, 24);
    for (const row of displayRows) {
      const displayName =
        row.name.length > nameWidth - 1
          ? `${row.name.slice(0, nameWidth - 4)}...`
          : row.name;

      const coloredName =
        row.status === 'leak'
          ? c.brightRed(c.bold(displayName))
          : row.status === 'typo'
            ? c.red(displayName)
            : row.status === 'drift'
              ? c.yellow(displayName)
              : row.status === 'zombie'
                ? c.gray(displayName)
                : c.brightGreen(displayName);

      const boundaryLabel = row.isPublicPrefix
        ? c.cyan('public')
        : row.reachedByClient
          ? c.brightRed('LEAKED!')
          : c.gray('server');

      const codeCell =
        row.codeRefs.length > 0
          ? c.brightGreen(`${row.codeRefs.length}x`)
          : c.gray('0');

      const surfaceCells = activeSurfaces.map((surf) =>
        renderSurfaceCell(row, surf, c)
      );

      const statusBadge =
        row.status === 'leak'
          ? c.brightRed('🚨 LEAK')
          : row.status === 'typo'
            ? c.red(`? typo -> ${row.typoCandidate?.target ?? ''}`)
            : row.typoTargetOf
              ? c.yellow(`↳ misspelled as ${row.typoTargetOf}`)
              : row.status === 'drift'
                ? c.yellow('⚠ drift')
                : row.status === 'zombie'
                  ? c.gray('◌ zombie')
                  : c.brightGreen('✔ synced');

      lines.push(
        `  ${[
          padRight(coloredName, nameWidth),
          padRight(boundaryLabel, 10),
          padRight(codeCell, 7),
          ...surfaceCells.map((sc) => padRight(sc, 9)),
          statusBadge,
        ].join(' ')}`
      );
    }

    if (!opts.verbose && report.matrix.length > displayRows.length) {
      lines.push(
        `  ${c.gray(`... and ${report.matrix.length - displayRows.length} more (pass --verbose or --ui to view all)`)}`
      );
    }
    lines.push('');
  }

  // 3. Top Non-Leak Diagnostics Summary
  const nonLeakIssues = report.issues.filter(
    (i) =>
      i.code !== 'CLIENT_SECRET_LEAK' &&
      i.code !== 'PUBLIC_PREFIX_SECRET' &&
      i.code !== 'SERVER_ONLY_VIOLATION'
  );

  if (nonLeakIssues.length > 0) {
    lines.push(`  ${c.bold('Key Findings & Drift Warnings')}`);
    for (const issue of nonLeakIssues.slice(0, 8)) {
      const bullet =
        issue.severity === 'critical'
          ? c.brightRed('✖')
          : issue.severity === 'warning'
            ? c.yellow('▲')
            : c.cyan('ℹ');
      const loc = issue.file ? c.gray(` (${issue.file}:${issue.line ?? 1})`) : '';
      lines.push(`    ${bullet} ${issue.title}${loc}`);
    }
    if (nonLeakIssues.length > 8) {
      lines.push(`    ${c.gray(`... +${nonLeakIssues.length - 8} more findings`)}`);
    }
    lines.push('');
  }

  // 4. Footer Quick Actions
  lines.push(
    `  ${c.dim('Quick commands:')} ${c.cyan('npx env-gaze --ui')} ${c.gray('(interactive studio)')}  ${c.cyan('--write-example')} ${c.gray('(.env.example)')}  ${c.cyan('--write-zod src/env.ts')}`
  );
  lines.push('');

  return lines.join('\n');
}

function renderSurfaceCell(
  row: VariableMatrixRow,
  surface: ConfigSurfaceKind,
  c: ReturnType<typeof createPalette>
): string {
  const entries = row.surfaces[surface];
  if (entries.length > 0) {
    return c.brightGreen('✔ set');
  }
  if (row.codeRefs.length === 0) {
    return c.gray('·');
  }
  if (surface === 'dotenv') {
    return c.gray('—');
  }
  if (row.hasFallbackInCode) {
    return c.cyan('~ opt');
  }
  return c.yellow('✗ miss');
}
