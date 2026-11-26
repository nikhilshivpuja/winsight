import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  CollectorRequest,
  CollectorResponse,
  FlightRecorderSnapshot,
} from '@winsight/shared';

const execFileAsync = promisify(execFile);

interface CollectorTarget {
  command: string;
  baseArgs: string[];
  isCompiledExe: boolean;
}

async function resolveCollectorTarget(): Promise<CollectorTarget> {
  if (app.isPackaged) {
    return {
      command: path.join(process.resourcesPath, 'collector', 'WinSight.Collector.exe'),
      baseArgs: [],
      isCompiledExe: true,
    };
  }

  const repoRoot = path.resolve(app.getAppPath(), '..', '..');
  const debugExe = path.join(
    repoRoot,
    'collectors',
    'windows',
    'bin',
    'Debug',
    'net8.0-windows',
    'WinSight.Collector.exe',
  );
  const releaseExe = path.join(
    repoRoot,
    'collectors',
    'windows',
    'bin',
    'Release',
    'net8.0-windows',
    'WinSight.Collector.exe',
  );

  for (const candidate of [releaseExe, debugExe]) {
    try {
      await fs.access(candidate);
      return { command: candidate, baseArgs: [], isCompiledExe: true };
    } catch {
      // Check next candidate
    }
  }

  return {
    command: 'dotnet',
    baseArgs: [
      'run',
      '--project',
      path.join(repoRoot, 'collectors', 'windows', 'WinSight.Collector.csproj'),
      '--no-build',
      '--',
    ],
    isCompiledExe: false,
  };
}

export async function runWindowsCollector(
  request: CollectorRequest,
  elevated: boolean,
): Promise<CollectorResponse> {
  const target = await resolveCollectorTarget();
  const tempOut = path.join(os.tmpdir(), `winsight-collect-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);

  const probeArgs = [
    ...target.baseArgs,
    '--probes',
    request.probes.join(','),
    '--window-hours',
    String(request.windowHours),
    ...(request.targetTimeIso ? ['--target-time', request.targetTimeIso] : []),
    '--out',
    tempOut,
  ];

  try {
    if (!elevated) {
      await execFileAsync(target.command, probeArgs, {
        windowsHide: true,
        timeout: 45_000,
      });
    } else {
      const escapedArgs = probeArgs
        .map((a) => `'${a.replace(/'/g, "''")}'`)
        .join(', ');
      const psScript = `Start-Process -FilePath '${target.command.replace(/'/g, "''")}' -ArgumentList @(${escapedArgs}) -Verb RunAs -WindowStyle Hidden -Wait`;
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], {
        windowsHide: true,
        timeout: 60_000,
      });
    }

    const rawJson = await fs.readFile(tempOut, 'utf8');
    return JSON.parse(rawJson) as CollectorResponse;
  } finally {
    await fs.unlink(tempOut).catch(() => undefined);
  }
}

export async function captureFlightSnapshot(): Promise<FlightRecorderSnapshot> {
  const target = await resolveCollectorTarget();
  const { stdout } = await execFileAsync(
    target.command,
    [...target.baseArgs, '--snapshot'],
    { windowsHide: true, timeout: 15_000 },
  );
  return JSON.parse(stdout.trim()) as FlightRecorderSnapshot;
}
