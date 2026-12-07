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

import type {
  ActivityProcess,
  ActivitySortField,
  ActivitySortOrder,
} from './contract.ts';
import { protectionReasonForOs } from './guard.ts';

export const MAX_COMMAND_BYTES = 4096;

export interface RawProcess {
  pid: number;
  ppid: number;
  name: string;
  command: string;
  user: string;
  state: string;
  cpuPercent: number;
  memoryBytes: number;
  startToken: string | null;
}

export function utf8CodePointBytes(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

export function utf8ByteLength(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i)!;
    bytes += utf8CodePointBytes(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return bytes;
}

export function truncateUtf8(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return '';
  if (input.length * 4 <= maxBytes) return input;
  let bytes = 0;
  let end = 0;
  while (end < input.length) {
    const cp = input.codePointAt(end)!;
    const stepBytes = utf8CodePointBytes(cp);
    if (bytes + stepBytes > maxBytes) {
      break;
    }
    bytes += stepBytes;
    end += cp > 0xffff ? 2 : 1;
  }
  return end === input.length ? input : input.slice(0, end);
}

export function extractProcessName(comm: string): string {
  const trimmed = comm.trim().replace(/[/\\]+$/, '');
  if (!trimmed) return '';
  const slashIdx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 13 || code === 10 || code === 11 || code === 12;
}

function takeNextToken(line: string, cursor: { pos: number }): string | null {
  const len = line.length;
  while (cursor.pos < len && isAsciiWhitespace(line.charCodeAt(cursor.pos))) {
    cursor.pos += 1;
  }
  if (cursor.pos >= len) return null;
  const start = cursor.pos;
  while (cursor.pos < len && !isAsciiWhitespace(line.charCodeAt(cursor.pos))) {
    cursor.pos += 1;
  }
  return line.slice(start, cursor.pos);
}

function parseUint(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function parsePercent(raw: string): number {
  const normalized = raw.trim().replace(',', '.');
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 10) / 10;
}

export function computePercent(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0 || used <= 0) {
    return 0;
  }
  const pct = Math.min(100, Math.max(0, (used / total) * 100));
  return Math.round(pct * 10) / 10;
}

/**
 * Parses `ps -axo pid=,ppid=,user=,state=,pcpu=,rss=,lstart=,comm=` (macOS)
 * or `ps -eo pid=,ppid=,user=,stat=,pcpu=,rss=,lstart=,comm=` (Linux)
 * invoked with `LC_ALL=C` and `TZ=UTC`.
 */
export function parsePosixPsLines(output: string): RawProcess[] {
  const rows: RawProcess[] = [];
  for (const line of output.split(/\r?\n/)) {
    const cursor = { pos: 0 };
    const pidS = takeNextToken(line, cursor);
    if (pidS === null) continue;
    const pid = parseUint(pidS);
    if (pid === null) continue;

    const ppidS = takeNextToken(line, cursor);
    if (ppidS === null) continue;
    const ppid = parseUint(ppidS);
    if (ppid === null) continue;

    const user = takeNextToken(line, cursor);
    const state = takeNextToken(line, cursor);
    const pcpuS = takeNextToken(line, cursor);
    const rssS = takeNextToken(line, cursor);
    if (user === null || state === null || pcpuS === null || rssS === null) continue;

    const rssKib = parseUint(rssS);
    if (rssKib === null) continue;

    // With LC_ALL=C and TZ=UTC, lstart emits 5 fixed tokens: Wdy Mon DD HH:MM:SS YYYY.
    const lstart: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const tok = takeNextToken(line, cursor);
      if (tok !== null) lstart.push(tok);
    }
    if (lstart.length !== 5) continue;

    const comm = line.slice(cursor.pos).trim();
    const name = extractProcessName(comm);
    if (!name) continue;

    rows.push({
      pid,
      ppid,
      name,
      command: truncateUtf8(comm, MAX_COMMAND_BYTES),
      user,
      state,
      cpuPercent: parsePercent(pcpuS),
      memoryBytes: rssKib * 1024,
      startToken: lstart.join(' '),
    });
  }
  return rows;
}

/**
 * Parses `ps -axo pid=,args=` or `ps -eo pid=,args=` into a map of pid -> truncated command.
 */
export function parsePosixPsArgs(
  output: string,
  validPids: ReadonlySet<number>,
): Map<number, string> {
  const map = new Map<number, string>();
  for (const line of output.split(/\r?\n/)) {
    const cursor = { pos: 0 };
    const pidS = takeNextToken(line, cursor);
    if (pidS === null) continue;
    const pid = parseUint(pidS);
    if (pid === null || !validPids.has(pid)) continue;
    const args = line.slice(cursor.pos).trim();
    if (args) {
      map.set(pid, truncateUtf8(args, MAX_COMMAND_BYTES));
    }
  }
  return map;
}

/**
 * Parses `ps -p <pid> -o ppid=,lstart=,comm=` with `LC_ALL=C` and `TZ=UTC`.
 */
export function parsePosixSinglePs(
  output: string,
): { ppid: number; name: string; startToken: string } | null {
  for (const line of output.split(/\r?\n/)) {
    const cursor = { pos: 0 };
    const ppidS = takeNextToken(line, cursor);
    if (ppidS === null) continue;
    const ppid = parseUint(ppidS);
    if (ppid === null) continue;

    const lstart: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const tok = takeNextToken(line, cursor);
      if (tok !== null) lstart.push(tok);
    }
    if (lstart.length !== 5) continue;

    const comm = line.slice(cursor.pos).trim();
    const name = extractProcessName(comm);
    if (!name) continue;

    return { ppid, name, startToken: lstart.join(' ') };
  }
  return null;
}

export function parsePpidMap(output: string): Map<number, number> {
  const map = new Map<number, number>();
  for (const line of output.split(/\r?\n/)) {
    const cursor = { pos: 0 };
    const pidS = takeNextToken(line, cursor);
    const ppidS = takeNextToken(line, cursor);
    if (pidS === null || ppidS === null) continue;
    const pid = parseUint(pidS);
    const ppid = parseUint(ppidS);
    if (pid !== null && ppid !== null) {
      map.set(pid, ppid);
    }
  }
  return map;
}

export function parseMacosSysctl(output: string): {
  cpuCores: number;
  memoryTotalBytes: number;
  loadAvg1m: number | null;
} {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const parsedCores = lines[0] ? parseUint(lines[0]) : null;
  const cpuCores = parsedCores && parsedCores > 0 ? parsedCores : 1;

  const parsedMem = lines[1] ? parseUint(lines[1]) : null;
  const memoryTotalBytes = parsedMem ?? 0;

  let loadAvg1m: number | null = null;
  if (lines[2]) {
    const cleaned = lines[2].replace(/^[{ ]+|[} ]+$/g, '');
    const first = cleaned.split(/\s+/)[0];
    if (first) {
      const val = Number(first.replace(',', '.'));
      if (Number.isFinite(val) && val >= 0) {
        loadAvg1m = val;
      }
    }
  }
  return { cpuCores, memoryTotalBytes, loadAvg1m };
}

export function parseMacosVmStat(output: string, totalBytes: number): number {
  let pageSize = 4096;
  const pages = new Map<string, number>();
  const lines = output.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    if (idx === 0) {
      const match = /page size of (\d+)/.exec(line);
      if (match) {
        const parsed = parseUint(match[1]!);
        if (parsed && parsed > 0) pageSize = parsed;
      }
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const rawVal = line.slice(colon + 1).trim().replace(/\.$/, '');
    const parsed = parseUint(rawVal);
    if (parsed !== null) {
      pages.set(key, parsed);
    }
  }

  const wired = pages.get('Pages wired down') ?? 0;
  const compressor = pages.get('Pages occupied by compressor') ?? 0;
  let usedPages: number;
  if (pages.has('Anonymous pages')) {
    const anonymous = pages.get('Anonymous pages') ?? 0;
    const purgeable = pages.get('Pages purgeable') ?? 0;
    usedPages = Math.max(0, anonymous - purgeable) + wired + compressor;
  } else {
    const active = pages.get('Pages active') ?? 0;
    usedPages = active + wired + compressor;
  }

  const usedBytes = usedPages * pageSize;
  return totalBytes > 0 ? Math.min(usedBytes, totalBytes) : usedBytes;
}

export function parseLinuxMeminfo(content: string): {
  memoryTotalBytes: number;
  memoryUsedBytes: number;
} {
  let totalKib = 0;
  let availableKib: number | null = null;
  let freeKib = 0;
  let buffersKib = 0;
  let cachedKib = 0;

  for (const line of content.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const first = line.slice(colon + 1).trim().split(/\s+/)[0];
    if (!first) continue;
    const val = parseUint(first);
    if (val === null) continue;
    switch (key) {
      case 'MemTotal':
        totalKib = val;
        break;
      case 'MemAvailable':
        availableKib = val;
        break;
      case 'MemFree':
        freeKib = val;
        break;
      case 'Buffers':
        buffersKib = val;
        break;
      case 'Cached':
        cachedKib = val;
        break;
    }
  }

  const memoryTotalBytes = totalKib * 1024;
  const availBytes =
    (availableKib !== null ? availableKib : freeKib + buffersKib + cachedKib) * 1024;
  const memoryUsedBytes = Math.max(0, memoryTotalBytes - availBytes);
  return { memoryTotalBytes, memoryUsedBytes };
}

export function parseLinuxLoadavg(content: string): number | null {
  const first = content.trim().split(/\s+/)[0];
  if (!first) return null;
  const val = Number(first);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

export function parseLinuxCpuCores(cpuinfo: string): number {
  let count = 0;
  for (const line of cpuinfo.split(/\r?\n/)) {
    if (/^processor\s*:/.test(line)) count += 1;
  }
  return count > 0 ? count : 1;
}

function splitCsvFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function parseWindowsTasklistCsv(output: string): RawProcess[] {
  const rows: RawProcess[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('"')) continue;
    const fields = splitCsvFields(line);
    if (fields.length < 5) continue;
    const rawName = fields[0]!.trim();
    const pid = parseUint(fields[1]!.trim());
    if (!rawName || pid === null) continue;
    const name = extractProcessName(rawName);
    if (!name) continue;
    const memDigits = fields[4]!.replace(/[^0-9]/g, '');
    const memKib = memDigits ? parseUint(memDigits) ?? 0 : 0;
    rows.push({
      pid,
      ppid: 0,
      name,
      command: truncateUtf8(rawName, MAX_COMMAND_BYTES),
      user: '',
      state: 'R',
      cpuPercent: 0,
      memoryBytes: memKib * 1024,
      startToken: null,
    });
  }
  return rows;
}

/**
 * Parses `WMIC.exe process get CommandLine,CreationDate,Name,ParentProcessId,ProcessId,WorkingSetSize /FORMAT:CSV`.
 * WMIC CSV emits columns sorted alphabetically after `Node`.
 */
export function parseWindowsWmicCsv(output: string): RawProcess[] {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) return [];

  const headerIdx = lines.findIndex(
    (line) => line.includes('ProcessId') && line.includes('ParentProcessId'),
  );
  if (headerIdx < 0) return [];

  const headers = splitCsvFields(lines[headerIdx]!).map((h) => h.trim().toLowerCase());
  const col = (name: string) => headers.indexOf(name);
  const idxPid = col('processid');
  const idxPpid = col('parentprocessid');
  const idxName = col('name');
  const idxCmd = col('commandline');
  const idxCreated = col('creationdate');
  const idxMem = col('workingsetsize');
  if (idxPid < 0 || idxPpid < 0 || idxName < 0) return [];

  const rows: RawProcess[] = [];
  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const fields = splitCsvFields(lines[i]!);
    if (fields.length < headers.length) continue;
    const pid = parseUint((fields[idxPid] ?? '').trim());
    const ppid = parseUint((fields[idxPpid] ?? '').trim());
    const rawName = (fields[idxName] ?? '').trim();
    if (pid === null || ppid === null || !rawName) continue;
    const name = extractProcessName(rawName);
    if (!name) continue;
    const cmdRaw = idxCmd >= 0 ? (fields[idxCmd] ?? '').trim() : '';
    const createdRaw = idxCreated >= 0 ? (fields[idxCreated] ?? '').trim() : '';
    const memRaw = idxMem >= 0 ? (fields[idxMem] ?? '').trim() : '';
    const memBytes = memRaw ? parseUint(memRaw) ?? 0 : 0;
    rows.push({
      pid,
      ppid,
      name,
      command: truncateUtf8(cmdRaw || rawName, MAX_COMMAND_BYTES),
      user: '',
      state: 'R',
      cpuPercent: 0,
      memoryBytes: memBytes,
      startToken: createdRaw || null,
    });
  }
  return rows;
}

export function defaultSortOrder(field: ActivitySortField): ActivitySortOrder {
  return field === 'cpu' || field === 'memory' ? 'desc' : 'asc';
}

export function filterAndSortProcesses(params: {
  raw: readonly RawProcess[];
  selfPid: number;
  ancestors: ReadonlySet<number>;
  isWindows: boolean;
  query?: string | null;
  sortBy: ActivitySortField;
  sortOrder: ActivitySortOrder;
  limit: number;
}): { processes: ActivityProcess[]; totalMatched: number } {
  const needle = (params.query ?? '').trim().toLowerCase();
  const matched: ActivityProcess[] = [];

  for (const item of params.raw) {
    if (needle) {
      const ok =
        item.name.toLowerCase().includes(needle) ||
        item.command.toLowerCase().includes(needle) ||
        item.user.toLowerCase().includes(needle) ||
        String(item.pid).includes(needle);
      if (!ok) continue;
    }
    const reason = protectionReasonForOs(
      item.pid,
      params.selfPid,
      params.ancestors,
      params.isWindows,
    );
    const proc: ActivityProcess = {
      pid: item.pid,
      ppid: item.ppid,
      name: item.name,
      command: item.command,
      user: item.user,
      state: item.state,
      cpuPercent: item.cpuPercent,
      memoryBytes: item.memoryBytes,
      protected: reason !== null,
      ...(item.startToken != null ? { startToken: item.startToken } : {}),
      ...(reason !== null ? { protectedReason: reason } : {}),
    };
    matched.push(proc);
  }

  const totalMatched = matched.length;
  matched.sort((a, b) => {
    let cmp = 0;
    switch (params.sortBy) {
      case 'cpu':
        cmp = a.cpuPercent - b.cpuPercent;
        break;
      case 'memory':
        cmp = a.memoryBytes - b.memoryBytes;
        break;
      case 'name':
        cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        break;
      case 'pid':
        cmp = a.pid - b.pid;
        break;
    }
    if (params.sortOrder === 'desc') cmp = -cmp;
    if (cmp !== 0) return cmp;
    return a.pid - b.pid;
  });

  const processes = matched.slice(0, Math.max(0, params.limit));
  return { processes, totalMatched };
}
