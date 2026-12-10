import { shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  getWindowsToolById,
  isValidWindowsToolId,
  type WindowsToolId,
  type WindowsToolRunResult,
} from '@winsight/shared';
import { appLogger } from './logger.js';

const execFileAsync = promisify(execFile);

function winRoot(): string {
  return process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
}

function system32Exe(exeName: string): string {
  return path.join(winRoot(), 'System32', exeName);
}

function decodeWindowsBuffer(buf: Buffer): string {
  if (buf.length === 0) return '';
  let text: string;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = buf.subarray(2).toString('utf16le');
  } else {
    // sfc.exe emits UTF-16LE lines without a BOM while surrounding cmd output is UTF-8/ASCII
    text = buf.toString('utf8').replace(/\u0000/g, '');
  }
  return text.replace(/\r\n/g, '\n').trim();
}

function spawnDetachedUi(exePath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = spawn(exePath, args, {
        detached: true,
        windowsHide: false,
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.unref();
      resolve();
    } catch (err) {
      reject(err);
    }
  });
}

async function runPlainExec(
  exePath: string,
  args: string[],
  timeoutMs: number,
): Promise<{ exitCode: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(exePath, args, {
      encoding: 'buffer',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    const combined = [decodeWindowsBuffer(stdout), decodeWindowsBuffer(stderr)]
      .filter(Boolean)
      .join('\n');
    return { exitCode: 0, output: combined };
  } catch (err: unknown) {
    const e = err as { code?: number | string; stdout?: Buffer; stderr?: Buffer; message?: string };
    const parts = [
      e.stdout ? decodeWindowsBuffer(e.stdout) : '',
      e.stderr ? decodeWindowsBuffer(e.stderr) : '',
    ].filter(Boolean);
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    return {
      exitCode,
      output: parts.join('\n') || e.message || 'Command exited with an error.',
    };
  }
}

async function runElevatedScript(
  toolId: WindowsToolId,
  commands: string[],
  timeoutMs: number,
): Promise<{ exitCode: number | null; output: string; cancelled: boolean }> {
  const nonce = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tmpDir = os.tmpdir();
  const scriptPath = path.join(tmpDir, `winsight-${toolId}-${nonce}.cmd`);
  const logPath = path.join(tmpDir, `winsight-${toolId}-${nonce}.log`);
  const exitPath = path.join(tmpDir, `winsight-${toolId}-${nonce}.exit`);

  const scriptLines = [
    '@echo off',
    'setlocal EnableExtensions',
    `> "${logPath}" 2>&1 (`,
    ...commands.map((cmd) => `  ${cmd}`),
    ')',
    `echo %ERRORLEVEL%> "${exitPath}"`,
  ];

  await fs.writeFile(scriptPath, `${scriptLines.join('\r\n')}\r\n`, 'utf8');

  try {
    const escapedScript = scriptPath.replace(/'/g, "''");
    const psCommand = `Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', '${escapedScript}') -Verb RunAs -WindowStyle Hidden -Wait`;

    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psCommand], {
        windowsHide: true,
        timeout: timeoutMs,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      if (/canceled by the user|cancelled by the user|1223/i.test(message)) {
        return {
          exitCode: null,
          cancelled: true,
          output: 'Administrator permission prompt (UAC) was cancelled by the user.',
        };
      }
      throw err;
    }

    const logBuf = await fs.readFile(logPath).catch(() => Buffer.alloc(0));
    const exitRaw = await fs.readFile(exitPath, 'utf8').catch(() => '0');
    const parsedExit = Number.parseInt(exitRaw.trim(), 10);
    const exitCode = Number.isNaN(parsedExit) ? 0 : parsedExit;

    return {
      exitCode,
      cancelled: false,
      output: decodeWindowsBuffer(logBuf) || `Completed with exit code ${exitCode}.`,
    };
  } finally {
    await Promise.all([
      fs.unlink(scriptPath).catch(() => undefined),
      fs.unlink(logPath).catch(() => undefined),
      fs.unlink(exitPath).catch(() => undefined),
    ]);
  }
}

export async function runAllowlistedWindowsTool(rawToolId: unknown): Promise<WindowsToolRunResult> {
  if (!isValidWindowsToolId(rawToolId)) {
    throw new Error(`Rejected unapproved Windows tool id: ${String(rawToolId)}`);
  }

  const def = getWindowsToolById(rawToolId)!;
  const startedAt = Date.now();
  const executedAt = new Date().toISOString();
  appLogger.info('windows-tools', `Running allowlisted tool ${def.id}`, {
    requiresAdmin: def.requiresAdmin,
  });

  try {
    switch (def.id) {
      // --- Built-in Windows Settings & GUIs ---
      case 'open_troubleshooters': {
        await shell.openExternal('ms-settings:troubleshoot');
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Opened Windows Settings → System → Troubleshoot.',
          ranElevated: false,
          executedAt,
        };
      }
      case 'open_windows_update': {
        await shell.openExternal('ms-settings:windowsupdate');
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Opened Windows Update settings.',
          ranElevated: false,
          executedAt,
        };
      }
      case 'open_recovery': {
        await shell.openExternal('ms-settings:recovery');
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Opened Windows Recovery settings.',
          ranElevated: false,
          executedAt,
        };
      }
      case 'open_reliability_monitor': {
        await spawnDetachedUi(system32Exe('perfmon.exe'), ['/rel']);
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Launched Windows Reliability Monitor (perfmon /rel).',
          ranElevated: false,
          executedAt,
        };
      }
      case 'open_memory_diag': {
        await spawnDetachedUi(system32Exe('mdsched.exe'), []);
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Launched Windows Memory Diagnostic prompt (mdsched.exe).',
          ranElevated: false,
          executedAt,
        };
      }
      case 'run_wsreset': {
        await spawnDetachedUi(system32Exe('wsreset.exe'), []);
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Launched Microsoft Store cache reset (wsreset.exe). Store will reopen automatically.',
          ranElevated: false,
          executedAt,
        };
      }

      // --- Non-Elevated Network & Shell Actions ---
      case 'flush_dns': {
        const res = await runPlainExec(system32Exe('ipconfig.exe'), ['/flushdns'], def.timeoutMs);
        return {
          toolId: def.id,
          ok: res.exitCode === 0,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: false,
          executedAt,
        };
      }
      case 'renew_ip': {
        const rel = await runPlainExec(system32Exe('ipconfig.exe'), ['/release'], def.timeoutMs);
        const ren = await runPlainExec(system32Exe('ipconfig.exe'), ['/renew'], def.timeoutMs);
        const combined = [
          '--- ipconfig /release ---',
          rel.output,
          '--- ipconfig /renew ---',
          ren.output,
        ].join('\n');
        return {
          toolId: def.id,
          ok: ren.exitCode === 0,
          exitCode: ren.exitCode,
          durationMs: Date.now() - startedAt,
          output: combined,
          ranElevated: false,
          executedAt,
        };
      }
      case 'restart_explorer': {
        await runPlainExec(system32Exe('taskkill.exe'), ['/f', '/im', 'explorer.exe'], 10_000);
        await new Promise((r) => setTimeout(r, 600));
        await spawnDetachedUi(path.join(winRoot(), 'explorer.exe'), []);
        return {
          toolId: def.id,
          ok: true,
          exitCode: 0,
          durationMs: Date.now() - startedAt,
          output: 'Restarted explorer.exe shell cleanly.',
          ranElevated: false,
          executedAt,
        };
      }

      // --- Elevated Read-Only Checks & Repairs ---
      case 'sfc_verify': {
        const res = await runElevatedScript(def.id, ['sfc.exe /verifyonly'], def.timeoutMs);
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'sfc_scannow': {
        const res = await runElevatedScript(def.id, ['sfc.exe /scannow'], def.timeoutMs);
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'dism_scanhealth': {
        const res = await runElevatedScript(
          def.id,
          ['DISM.exe /Online /Cleanup-Image /ScanHealth'],
          def.timeoutMs,
        );
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'dism_restore_health': {
        const res = await runElevatedScript(
          def.id,
          ['DISM.exe /Online /Cleanup-Image /RestoreHealth'],
          def.timeoutMs,
        );
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'chkdsk_scan': {
        const res = await runElevatedScript(
          def.id,
          ['chkdsk.exe %SystemDrive% /scan'],
          def.timeoutMs,
        );
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'wlan_report': {
        const res = await runElevatedScript(
          def.id,
          ['netsh.exe wlan show wlanreport'],
          def.timeoutMs,
        );
        if (!res.cancelled && res.exitCode === 0) {
          const programData = process.env.ProgramData || 'C:\\ProgramData';
          const reportHtml = path.join(
            programData,
            'Microsoft',
            'Windows',
            'WlanReport',
            'wlan-report-latest.html',
          );
          await fs
            .access(reportHtml)
            .then(() => shell.openPath(reportHtml))
            .catch(() => undefined);
        }
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'reset_network_stack': {
        const res = await runElevatedScript(
          def.id,
          ['netsh.exe winsock reset', 'netsh.exe int ip reset'],
          def.timeoutMs,
        );
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
      case 'reset_wu_cache': {
        const stamp = Date.now();
        const res = await runElevatedScript(
          def.id,
          [
            'net stop wuauserv',
            'net stop bits',
            'net stop cryptsvc',
            `if exist "%WINDIR%\\SoftwareDistribution" ren "%WINDIR%\\SoftwareDistribution" "SoftwareDistribution.old.${stamp}"`,
            `if exist "%WINDIR%\\System32\\catroot2" ren "%WINDIR%\\System32\\catroot2" "catroot2.old.${stamp}"`,
            'net start cryptsvc',
            'net start bits',
            'net start wuauserv',
          ],
          def.timeoutMs,
        );
        return {
          toolId: def.id,
          ok: !res.cancelled && res.exitCode === 0,
          cancelled: res.cancelled,
          exitCode: res.exitCode,
          durationMs: Date.now() - startedAt,
          output: res.output,
          ranElevated: true,
          executedAt,
        };
      }
    }
  } catch (err) {
    appLogger.error('windows-tools', `Tool ${def.id} failed`, err);
    return {
      toolId: def.id,
      ok: false,
      exitCode: 1,
      durationMs: Date.now() - startedAt,
      output: err instanceof Error ? err.message : String(err),
      ranElevated: def.requiresAdmin,
      executedAt,
    };
  }
}
