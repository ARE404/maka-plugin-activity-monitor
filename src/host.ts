/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import {
  ACTIVITY_MONITOR_CONTRACT,
  type ActivityOverview,
  type ActivitySnapshotInput,
  type ActivitySnapshotOutput,
  type ActivitySortField,
  type ActivitySortOrder,
  type ActivityStopInput,
  type ActivityStopMode,
  type ActivityStopOutput,
} from './contract.ts';
import {
  ancestorPids,
  assertMutationOperation,
  assertUserCaller,
  validateStopTarget,
  type HostObservation,
  type LiveProcessIdentity,
} from './guard.ts';
import {
  computePercent,
  defaultSortOrder,
  filterAndSortProcesses,
  parseLinuxCpuCores,
  parseLinuxLoadavg,
  parseLinuxMeminfo,
  parseMacosSysctl,
  parseMacosVmStat,
  parsePosixPsArgs,
  parsePosixPsLines,
  parsePosixSinglePs,
  parsePpidMap,
  parseWindowsTasklistCsv,
  parseWindowsWmicCsv,
  truncateUtf8,
  utf8ByteLength,
  type RawProcess,
} from './parser.ts';

export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 500;
export const SUBPROCESS_TIMEOUT_MS = 4000;
export const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;

export type HostPlatform = 'macos' | 'linux' | 'windows';

export interface HostContext {
  invoke(request: Record<string, unknown>): Promise<unknown>;
}

interface SpawnResult {
  processId: number;
  pid?: number | null;
}

interface ReadEvent {
  kind: 'stdout' | 'stderr' | 'exit';
  data?: string;
  binary?: boolean;
  code?: number | null;
  success?: boolean;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  success: boolean;
  pid: number | null;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function decodeChunkData(data: string, binary: boolean): { text: string; byteLength: number } {
  if (!binary) {
    return { text: data, byteLength: utf8ByteLength(data) };
  }
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return { text: textDecoder.decode(bytes), byteLength: bytes.length };
}

export async function runCommandBounded(
  context: HostContext,
  options: {
    command: string;
    args: string[];
    env?: Record<string, string>;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  },
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? SUBPROCESS_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? MAX_STDERR_BYTES;

  const spawned = (await context.invoke({
    operation: 'processSpawn',
    command: options.command,
    args: options.args,
    ...(options.env ? { env: options.env } : {}),
  })) as SpawnResult;

  const processId = spawned.processId;
  const childPid =
    typeof spawned.pid === 'number' && Number.isInteger(spawned.pid) && spawned.pid > 0
      ? spawned.pid
      : null;

  let timedOut = false;
  let exited = false;
  let stdout = '';
  let stderr = '';
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let totalStdoutSeen = 0;
  let totalStderrSeen = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let exitCode: number | null = null;
  let success = false;

  const timer = setTimeout(() => {
    timedOut = true;
    void context.invoke({ operation: 'processKill', processId }).catch(() => {});
  }, timeoutMs);

  try {
    while (true) {
      const event = (await context.invoke({
        operation: 'processRead',
        processId,
      })) as ReadEvent;

      if (event.kind === 'stdout') {
        const decoded = decodeChunkData(event.data ?? '', Boolean(event.binary));
        totalStdoutSeen += decoded.byteLength;
        if (stdoutBytes < maxStdoutBytes) {
          const remaining = maxStdoutBytes - stdoutBytes;
          if (decoded.byteLength <= remaining) {
            stdout += decoded.text;
            stdoutBytes += decoded.byteLength;
          } else {
            stdout += truncateUtf8(decoded.text, remaining);
            stdoutBytes = maxStdoutBytes;
            stdoutTruncated = true;
          }
        } else {
          stdoutTruncated = true;
        }
        if (totalStdoutSeen > maxStdoutBytes * 2) {
          await context.invoke({ operation: 'processKill', processId }).catch(() => {});
          break;
        }
      } else if (event.kind === 'stderr') {
        const decoded = decodeChunkData(event.data ?? '', Boolean(event.binary));
        totalStderrSeen += decoded.byteLength;
        if (stderrBytes < maxStderrBytes) {
          const remaining = maxStderrBytes - stderrBytes;
          if (decoded.byteLength <= remaining) {
            stderr += decoded.text;
            stderrBytes += decoded.byteLength;
          } else {
            stderr += truncateUtf8(decoded.text, remaining);
            stderrBytes = maxStderrBytes;
            stderrTruncated = true;
          }
        } else {
          stderrTruncated = true;
        }
        if (totalStderrSeen > maxStderrBytes * 4) {
          await context.invoke({ operation: 'processKill', processId }).catch(() => {});
          break;
        }
      } else {
        exited = true;
        exitCode = typeof event.code === 'number' ? event.code : null;
        success = Boolean(event.success);
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    if (!exited) {
      await context.invoke({ operation: 'processKill', processId }).catch(() => {});
    }
  }

  if (timedOut) {
    throw new Error(`command timed out after ${timeoutMs}ms`);
  }

  return {
    stdout,
    stderr,
    code: exitCode,
    success,
    pid: childPid,
    stdoutTruncated,
    stderrTruncated,
  };
}

async function runFirstAvailable(
  context: HostContext,
  commands: readonly string[],
  args: string[],
  options?: {
    env?: Record<string, string>;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  },
): Promise<CommandResult> {
  let lastError: unknown = null;
  for (const command of commands) {
    try {
      return await runCommandBounded(context, {
        command,
        args,
        ...options,
      });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function windowsSystem32Candidates(exe: string): string[] {
  return [`C:\\Windows\\System32\\${exe}`, exe];
}

function windowsWmicCandidates(): string[] {
  return ['C:\\Windows\\System32\\wbem\\WMIC.exe', 'WMIC.exe'];
}

function parseSortField(raw: unknown): ActivitySortField {
  if (raw === 'cpu' || raw === 'memory' || raw === 'name' || raw === 'pid') {
    return raw;
  }
  return 'cpu';
}

function parseSortOrder(raw: unknown, field: ActivitySortField): ActivitySortOrder {
  if (raw === 'desc' || raw === 'asc') {
    return raw;
  }
  return defaultSortOrder(field);
}

function parseLimit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_LIMIT;
  }
  const int = Math.floor(raw);
  if (int < 1) return 1;
  if (int > MAX_LIMIT) return MAX_LIMIT;
  return int;
}

function parseStopInput(raw: unknown): ActivityStopInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('activity_monitor_invalid_stop_input');
  }
  const obj = raw as Record<string, unknown>;
  const pid = obj.pid;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 0 || pid > 0xffffffff) {
    throw new Error('activity_monitor_invalid_pid');
  }
  const mode = obj.mode;
  if (mode !== 'terminate' && mode !== 'forceQuit') {
    throw new Error('activity_monitor_invalid_stop_mode');
  }
  const expectedName =
    typeof obj.expectedName === 'string' ? obj.expectedName : null;
  const expectedStartToken =
    typeof obj.expectedStartToken === 'string' ? obj.expectedStartToken : null;
  return {
    pid,
    mode,
    expectedName,
    expectedStartToken,
  };
}

export interface ActivityMonitorServiceOptions {
  timeoutMs?: number;
  platformOverride?: HostPlatform;
}

export function createActivityMonitorService(options?: ActivityMonitorServiceOptions) {
  const timeoutMs = options?.timeoutMs ?? SUBPROCESS_TIMEOUT_MS;
  let detectedPlatform: HostPlatform | null = options?.platformOverride ?? null;
  let cachedSelfPid: number | null = null;
  let snapshotTail: Promise<void> = Promise.resolve();
  let closed = false;

  async function runSerializedSnapshot<T>(task: () => Promise<T>): Promise<T> {
    const previous = snapshotTail;
    let release!: () => void;
    snapshotTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  }

  async function detectPlatform(context: HostContext): Promise<HostPlatform> {
    if (detectedPlatform) return detectedPlatform;
    try {
      const uname = await runFirstAvailable(
        context,
        ['/usr/bin/uname', '/bin/uname', 'uname'],
        ['-s'],
        { env: { LC_ALL: 'C' }, timeoutMs, maxStdoutBytes: 1024, maxStderrBytes: 4096 },
      );
      if (uname.success) {
        const os = uname.stdout.trim().toLowerCase();
        if (os === 'darwin') {
          detectedPlatform = 'macos';
          return detectedPlatform;
        }
        if (os === 'linux') {
          detectedPlatform = 'linux';
          return detectedPlatform;
        }
      }
    } catch {
      // Fall through to Windows probe.
    }

    try {
      const tasklist = await runFirstAvailable(
        context,
        windowsSystem32Candidates('tasklist.exe'),
        ['/FO', 'CSV', '/NH', '/FI', 'PID eq 4'],
        { timeoutMs, maxStdoutBytes: 8192, maxStderrBytes: 8192 },
      );
      if (tasklist.success || tasklist.stdout.length > 0 || tasklist.stderr.length > 0) {
        detectedPlatform = 'windows';
        return detectedPlatform;
      }
    } catch {
      // Unsupported platform.
    }
    throw new Error('activity_monitor_unsupported_platform');
  }

  async function collectMacosSnapshot(context: HostContext): Promise<{
    overview: ActivityOverview;
    processes: RawProcess[];
    selfPid: number;
    ancestors: Set<number>;
  }> {
    const psOut = await runCommandBounded(context, {
      command: '/bin/ps',
      args: ['-axo', 'pid=,ppid=,user=,state=,pcpu=,rss=,lstart=,comm='],
      env: { LC_ALL: 'C', TZ: 'UTC' },
      timeoutMs,
      maxStdoutBytes: MAX_STDOUT_BYTES,
      maxStderrBytes: MAX_STDERR_BYTES,
    });
    if (!psOut.success) {
      const detail = psOut.stderr.trim();
      throw new Error(
        detail ? `activity_monitor_ps_nonzero: ${detail}` : 'activity_monitor_ps_nonzero',
      );
    }

    const processes = parsePosixPsLines(psOut.stdout);
    const validPids = new Set<number>();
    const ppidMap = new Map<number, number>();
    for (const proc of processes) {
      validPids.add(proc.pid);
      ppidMap.set(proc.pid, proc.ppid);
    }

    if (psOut.pid !== null && ppidMap.has(psOut.pid)) {
      cachedSelfPid = ppidMap.get(psOut.pid)!;
    }
    const selfPid = cachedSelfPid ?? 0;
    const ancestors = selfPid > 1 ? ancestorPids(selfPid, ppidMap) : new Set<number>();

    try {
      const argsOut = await runCommandBounded(context, {
        command: '/bin/ps',
        args: ['-axo', 'pid=,args='],
        env: { LC_ALL: 'C', TZ: 'UTC' },
        timeoutMs,
        maxStdoutBytes: MAX_STDOUT_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      });
      if (argsOut.success) {
        const argsMap = parsePosixPsArgs(argsOut.stdout, validPids);
        for (const proc of processes) {
          const full = argsMap.get(proc.pid);
          if (full) proc.command = full;
        }
      }
    } catch {
      // Fall back to comm if args query fails.
    }

    let cpuCores = 1;
    let memoryTotalBytes = 0;
    let loadAvg1m: number | null = null;
    try {
      const sysctlOut = await runCommandBounded(context, {
        command: '/usr/sbin/sysctl',
        args: ['-n', 'hw.ncpu', 'hw.memsize', 'vm.loadavg'],
        env: { LC_ALL: 'C' },
        timeoutMs,
        maxStdoutBytes: MAX_STDERR_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      });
      if (sysctlOut.success) {
        const parsed = parseMacosSysctl(sysctlOut.stdout);
        cpuCores = parsed.cpuCores;
        memoryTotalBytes = parsed.memoryTotalBytes;
        loadAvg1m = parsed.loadAvg1m;
      }
    } catch {
      // Keep safe defaults.
    }

    let memoryUsedBytes = 0;
    try {
      const vmOut = await runCommandBounded(context, {
        command: '/usr/bin/vm_stat',
        args: [],
        env: { LC_ALL: 'C' },
        timeoutMs,
        maxStdoutBytes: MAX_STDERR_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      });
      if (vmOut.success) {
        memoryUsedBytes = parseMacosVmStat(vmOut.stdout, memoryTotalBytes);
      }
    } catch {
      // Keep 0 on vm_stat failure.
    }

    let sumCpu = 0;
    for (const proc of processes) {
      sumCpu += proc.cpuPercent;
    }
    const cpuPercent =
      Math.round(Math.min(100, Math.max(0, sumCpu / Math.max(1, cpuCores))) * 10) / 10;

    const overview: ActivityOverview = {
      cpuPercent,
      cpuCores,
      ...(loadAvg1m !== null ? { loadAvg1m } : {}),
      memoryUsedBytes,
      memoryTotalBytes,
      memoryPercent: computePercent(memoryUsedBytes, memoryTotalBytes),
      processCount: processes.length,
      sampledAtMs: Date.now(),
      platform: 'macos',
    };
    return { overview, processes, selfPid, ancestors };
  }

  async function collectLinuxSnapshot(context: HostContext): Promise<{
    overview: ActivityOverview;
    processes: RawProcess[];
    selfPid: number;
    ancestors: Set<number>;
  }> {
    const psOut = await runFirstAvailable(
      context,
      ['/bin/ps', '/usr/bin/ps', 'ps'],
      ['-eo', 'pid=,ppid=,user=,stat=,pcpu=,rss=,lstart=,comm='],
      {
        env: { LC_ALL: 'C', TZ: 'UTC' },
        timeoutMs,
        maxStdoutBytes: MAX_STDOUT_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      },
    );
    if (!psOut.success) {
      const detail = psOut.stderr.trim();
      throw new Error(
        detail ? `activity_monitor_ps_nonzero: ${detail}` : 'activity_monitor_ps_nonzero',
      );
    }

    const processes = parsePosixPsLines(psOut.stdout);
    const validPids = new Set<number>();
    const ppidMap = new Map<number, number>();
    for (const proc of processes) {
      validPids.add(proc.pid);
      ppidMap.set(proc.pid, proc.ppid);
    }

    if (psOut.pid !== null && ppidMap.has(psOut.pid)) {
      cachedSelfPid = ppidMap.get(psOut.pid)!;
    }
    const selfPid = cachedSelfPid ?? 0;
    const ancestors = selfPid > 1 ? ancestorPids(selfPid, ppidMap) : new Set<number>();

    try {
      const argsOut = await runFirstAvailable(
        context,
        ['/bin/ps', '/usr/bin/ps', 'ps'],
        ['-eo', 'pid=,args='],
        {
          env: { LC_ALL: 'C', TZ: 'UTC' },
          timeoutMs,
          maxStdoutBytes: MAX_STDOUT_BYTES,
          maxStderrBytes: MAX_STDERR_BYTES,
        },
      );
      if (argsOut.success) {
        const argsMap = parsePosixPsArgs(argsOut.stdout, validPids);
        for (const proc of processes) {
          const full = argsMap.get(proc.pid);
          if (full) proc.command = full;
        }
      }
    } catch {
      // Fall back to comm.
    }

    let memoryTotalBytes = 0;
    let memoryUsedBytes = 0;
    try {
      const memOut = await runFirstAvailable(
        context,
        ['/bin/cat', '/usr/bin/cat', 'cat'],
        ['/proc/meminfo'],
        { timeoutMs, maxStdoutBytes: MAX_STDERR_BYTES, maxStderrBytes: MAX_STDERR_BYTES },
      );
      if (memOut.success) {
        const parsed = parseLinuxMeminfo(memOut.stdout);
        memoryTotalBytes = parsed.memoryTotalBytes;
        memoryUsedBytes = parsed.memoryUsedBytes;
      }
    } catch {
      // Ignore optional /proc/meminfo failure.
    }

    let loadAvg1m: number | null = null;
    try {
      const loadOut = await runFirstAvailable(
        context,
        ['/bin/cat', '/usr/bin/cat', 'cat'],
        ['/proc/loadavg'],
        { timeoutMs, maxStdoutBytes: 4096, maxStderrBytes: 4096 },
      );
      if (loadOut.success) {
        loadAvg1m = parseLinuxLoadavg(loadOut.stdout);
      }
    } catch {
      // Ignore optional /proc/loadavg failure.
    }

    let cpuCores = 1;
    try {
      const cpuOut = await runFirstAvailable(
        context,
        ['/bin/cat', '/usr/bin/cat', 'cat'],
        ['/proc/cpuinfo'],
        { timeoutMs, maxStdoutBytes: 512 * 1024, maxStderrBytes: 4096 },
      );
      if (cpuOut.success) {
        cpuCores = parseLinuxCpuCores(cpuOut.stdout);
      }
    } catch {
      // Default to 1 core.
    }

    let sumCpu = 0;
    for (const proc of processes) {
      sumCpu += proc.cpuPercent;
    }
    const cpuPercent =
      Math.round(Math.min(100, Math.max(0, sumCpu / Math.max(1, cpuCores))) * 10) / 10;

    const overview: ActivityOverview = {
      cpuPercent,
      cpuCores,
      ...(loadAvg1m !== null ? { loadAvg1m } : {}),
      memoryUsedBytes,
      memoryTotalBytes,
      memoryPercent: computePercent(memoryUsedBytes, memoryTotalBytes),
      processCount: processes.length,
      sampledAtMs: Date.now(),
      platform: 'linux',
    };
    return { overview, processes, selfPid, ancestors };
  }

  async function collectWindowsSnapshot(context: HostContext): Promise<{
    overview: ActivityOverview;
    processes: RawProcess[];
    selfPid: number;
    ancestors: Set<number>;
  }> {
    let processes: RawProcess[] = [];
    const ppidMap = new Map<number, number>();
    let spawnedWmicPid: number | null = null;

    try {
      const wmicOut = await runFirstAvailable(
        context,
        windowsWmicCandidates(),
        [
          'process',
          'get',
          'CommandLine,CreationDate,Name,ParentProcessId,ProcessId,WorkingSetSize',
          '/FORMAT:CSV',
        ],
        { timeoutMs, maxStdoutBytes: MAX_STDOUT_BYTES, maxStderrBytes: MAX_STDERR_BYTES },
      );
      if (wmicOut.success) {
        processes = parseWindowsWmicCsv(wmicOut.stdout);
        spawnedWmicPid = wmicOut.pid;
        for (const proc of processes) {
          ppidMap.set(proc.pid, proc.ppid);
        }
      }
    } catch {
      // Fall back to tasklist.exe for read-only listing.
    }

    if (processes.length === 0) {
      const tlOut = await runFirstAvailable(
        context,
        windowsSystem32Candidates('tasklist.exe'),
        ['/FO', 'CSV', '/NH'],
        { timeoutMs, maxStdoutBytes: MAX_STDOUT_BYTES, maxStderrBytes: MAX_STDERR_BYTES },
      );
      if (!tlOut.success) {
        throw new Error('activity_monitor_tasklist_failed');
      }
      processes = parseWindowsTasklistCsv(tlOut.stdout);
    }

    if (spawnedWmicPid !== null && ppidMap.has(spawnedWmicPid)) {
      cachedSelfPid = ppidMap.get(spawnedWmicPid)!;
    }
    const selfPid = cachedSelfPid ?? 0;
    const ancestors = selfPid > 1 ? ancestorPids(selfPid, ppidMap) : new Set<number>();

    let memoryUsedBytes = 0;
    for (const proc of processes) {
      memoryUsedBytes += proc.memoryBytes;
    }
    const overview: ActivityOverview = {
      cpuPercent: 0,
      cpuCores: 1,
      memoryUsedBytes,
      memoryTotalBytes: 0,
      memoryPercent: 0,
      processCount: processes.length,
      sampledAtMs: Date.now(),
      platform: 'windows',
    };
    return { overview, processes, selfPid, ancestors };
  }

  async function collectPpidAndSelf(
    context: HostContext,
    platform: HostPlatform,
  ): Promise<{ selfPid: number; ppidMap: Map<number, number> }> {
    if (platform === 'macos' || platform === 'linux') {
      const psCommands = platform === 'macos' ? ['/bin/ps'] : ['/bin/ps', '/usr/bin/ps', 'ps'];
      const args = platform === 'macos' ? ['-axo', 'pid=,ppid='] : ['-eo', 'pid=,ppid='];
      const out = await runFirstAvailable(context, psCommands, args, {
        env: { LC_ALL: 'C', TZ: 'UTC' },
        timeoutMs,
        maxStdoutBytes: MAX_STDOUT_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      });
      if (!out.success) {
        throw new Error('ps exited non-zero');
      }
      const ppidMap = parsePpidMap(out.stdout);
      if (ppidMap.size === 0) {
        throw new Error('ps returned empty process table');
      }
      const resolvedSelf =
        out.pid !== null && ppidMap.has(out.pid) ? ppidMap.get(out.pid)! : cachedSelfPid;
      if (!resolvedSelf || resolvedSelf <= 1 || !ppidMap.has(resolvedSelf)) {
        throw new Error('cannot resolve host process ancestry');
      }
      cachedSelfPid = resolvedSelf;
      return { selfPid: resolvedSelf, ppidMap };
    }

    const wmicOut = await runFirstAvailable(
      context,
      windowsWmicCandidates(),
      ['process', 'get', 'Name,ParentProcessId,ProcessId', '/FORMAT:CSV'],
      { timeoutMs, maxStdoutBytes: MAX_STDOUT_BYTES, maxStderrBytes: MAX_STDERR_BYTES },
    );
    if (!wmicOut.success) {
      throw new Error('WMIC ancestry query failed');
    }
    const rows = parseWindowsWmicCsv(wmicOut.stdout);
    const ppidMap = new Map<number, number>();
    for (const row of rows) {
      ppidMap.set(row.pid, row.ppid);
    }
    const resolvedSelf =
      wmicOut.pid !== null && ppidMap.has(wmicOut.pid) ? ppidMap.get(wmicOut.pid)! : cachedSelfPid;
    if (!resolvedSelf || resolvedSelf <= 1 || !ppidMap.has(resolvedSelf)) {
      throw new Error('cannot resolve Windows host process ancestry');
    }
    cachedSelfPid = resolvedSelf;
    return { selfPid: resolvedSelf, ppidMap };
  }

  async function lookupLiveIdentity(
    context: HostContext,
    platform: HostPlatform,
    pid: number,
  ): Promise<LiveProcessIdentity | null> {
    if (platform === 'macos' || platform === 'linux') {
      const psCommands = platform === 'macos' ? ['/bin/ps'] : ['/bin/ps', '/usr/bin/ps', 'ps'];
      try {
        const out = await runFirstAvailable(
          context,
          psCommands,
          ['-p', String(pid), '-o', 'ppid=,lstart=,comm='],
          {
            env: { LC_ALL: 'C', TZ: 'UTC' },
            timeoutMs,
            maxStdoutBytes: MAX_STDERR_BYTES,
            maxStderrBytes: MAX_STDERR_BYTES,
          },
        );
        if (!out.success) return null;
        const parsed = parsePosixSinglePs(out.stdout);
        if (!parsed) return null;
        return { name: parsed.name, startToken: parsed.startToken };
      } catch {
        return null;
      }
    }

    try {
      const out = await runFirstAvailable(
        context,
        windowsWmicCandidates(),
        [
          'process',
          'where',
          `ProcessId=${pid}`,
          'get',
          'CreationDate,Name,ParentProcessId,ProcessId',
          '/FORMAT:CSV',
        ],
        { timeoutMs, maxStdoutBytes: MAX_STDERR_BYTES, maxStderrBytes: MAX_STDERR_BYTES },
      );
      if (!out.success) return null;
      const rows = parseWindowsWmicCsv(out.stdout);
      const found = rows.find((row) => row.pid === pid);
      if (!found) return null;
      return { name: found.name, startToken: found.startToken };
    } catch {
      return null;
    }
  }

  async function deliverStopSignal(
    context: HostContext,
    platform: HostPlatform,
    pid: number,
    mode: ActivityStopMode,
  ): Promise<ActivityStopOutput> {
    if (platform === 'macos' || platform === 'linux') {
      const killCommands = platform === 'macos' ? ['/bin/kill'] : ['/bin/kill', '/usr/bin/kill', 'kill'];
      const signalArg = mode === 'forceQuit' ? '-KILL' : '-TERM';
      try {
        const out = await runFirstAvailable(context, killCommands, [signalArg, String(pid)], {
          env: { LC_ALL: 'C' },
          timeoutMs,
          maxStdoutBytes: 4096,
          maxStderrBytes: 4096,
        });
        if (out.success) {
          return { pid, mode, outcome: 'signaled' };
        }
        const detail = (out.stderr || out.stdout).trim();
        const lower = detail.toLowerCase();
        if (lower.includes('no such process')) {
          return { pid, mode, outcome: 'notFound', detail: detail || 'Process no longer exists' };
        }
        if (lower.includes('not permitted') || lower.includes('permission denied')) {
          return { pid, mode, outcome: 'permissionDenied', detail: detail || 'Permission denied' };
        }
        return { pid, mode, outcome: 'failed', detail: detail || 'kill exited non-zero' };
      } catch (err) {
        return {
          pid,
          mode,
          outcome: 'failed',
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }

    try {
      const args = mode === 'forceQuit' ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)];
      const out = await runFirstAvailable(
        context,
        windowsSystem32Candidates('taskkill.exe'),
        args,
        { timeoutMs, maxStdoutBytes: 8192, maxStderrBytes: 8192 },
      );
      if (out.success) {
        return { pid, mode, outcome: 'signaled' };
      }
      const detail = (out.stderr || out.stdout).trim();
      const lower = detail.toLowerCase();
      if (lower.includes('not found')) {
        return { pid, mode, outcome: 'notFound', detail: detail || 'Process not found' };
      }
      if (lower.includes('access is denied')) {
        return { pid, mode, outcome: 'permissionDenied', detail: detail || 'Access is denied' };
      }
      return { pid, mode, outcome: 'failed', detail: detail || 'taskkill failed' };
    } catch (err) {
      return {
        pid,
        mode,
        outcome: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    close() {
      closed = true;
    },

    async snapshot(
      input: ActivitySnapshotInput | null | undefined,
      observation: HostObservation | null | undefined,
      context: HostContext,
    ): Promise<ActivitySnapshotOutput> {
      if (closed) throw new Error('activity_monitor_stopping');
      assertUserCaller(observation);

      const req = input && typeof input === 'object' ? input : {};
      const sortBy = parseSortField(req.sortBy);
      const sortOrder = parseSortOrder(req.sortOrder, sortBy);
      const query = typeof req.query === 'string' ? req.query : null;
      const limit = parseLimit(req.limit);

      return runSerializedSnapshot(async () => {
        if (closed) throw new Error('activity_monitor_stopping');
        const platform = await detectPlatform(context);
        const raw =
          platform === 'macos'
            ? await collectMacosSnapshot(context)
            : platform === 'linux'
              ? await collectLinuxSnapshot(context)
              : await collectWindowsSnapshot(context);

        const { processes, totalMatched } = filterAndSortProcesses({
          raw: raw.processes,
          selfPid: raw.selfPid,
          ancestors: raw.ancestors,
          isWindows: platform === 'windows',
          query,
          sortBy,
          sortOrder,
          limit,
        });

        return {
          overview: raw.overview,
          processes,
          totalMatched,
        };
      });
    },

    async stop(
      rawInput: ActivityStopInput,
      observation: HostObservation | null | undefined,
      context: HostContext,
    ): Promise<ActivityStopOutput> {
      if (closed) throw new Error('activity_monitor_stopping');
      assertUserCaller(observation);
      assertMutationOperation(observation);

      const input = parseStopInput(rawInput);
      const platform = await detectPlatform(context);

      let selfPid: number;
      let ppidMap: Map<number, number>;
      try {
        const resolved = await collectPpidAndSelf(context, platform);
        selfPid = resolved.selfPid;
        ppidMap = resolved.ppidMap;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return {
          pid: input.pid,
          mode: input.mode,
          outcome: 'failed',
          detail: `Could not verify process ancestry: ${detail}`,
        };
      }

      const ancestors = ancestorPids(selfPid, ppidMap);
      const liveIdentity = await lookupLiveIdentity(context, platform, input.pid);
      const guardError = validateStopTarget({
        pid: input.pid,
        selfPid,
        ancestors,
        liveIdentity,
        expectedName: input.expectedName,
        expectedStartToken: input.expectedStartToken,
        isWindows: platform === 'windows',
      });
      if (guardError !== null) {
        return {
          pid: input.pid,
          mode: input.mode,
          outcome: guardError.outcome,
          ...(guardError.protectedReason !== null
            ? { protectedReason: guardError.protectedReason }
            : {}),
          detail: guardError.detail,
        };
      }

      return deliverStopSignal(context, platform, input.pid, input.mode);
    },
  };
}

const defaultService = createActivityMonitorService();

export const activityMonitorService = {
  snapshot: defaultService.snapshot,
  stop: defaultService.stop,
};

export function activate() {
  return {
    activityMonitor: {
      contract: ACTIVITY_MONITOR_CONTRACT,
      service: ['activityMonitorService'],
    },
  };
}

export function close() {
  defaultService.close();
}
