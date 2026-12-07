import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePercent,
  defaultSortOrder,
  extractProcessName,
  filterAndSortProcesses,
  MAX_COMMAND_BYTES,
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
} from '../src/parser.ts';

test('truncateUtf8 preserves multi-byte UTF-8 boundaries and 4 KiB cap', () => {
  const repeated = '进程🚀'.repeat(1000);
  const truncated = truncateUtf8(repeated, MAX_COMMAND_BYTES);
  assert.ok(utf8ByteLength(truncated) <= MAX_COMMAND_BYTES);
  assert.ok(utf8ByteLength(truncated) >= MAX_COMMAND_BYTES - 4);
  // Ensure no broken surrogate pairs
  assert.equal(Buffer.from(truncated, 'utf8').toString('utf8'), truncated);
});

test('extractProcessName strips POSIX and Windows path prefixes', () => {
  assert.equal(extractProcessName('/Applications/Maka.app/Contents/MacOS/maka'), 'maka');
  assert.equal(extractProcessName('C:\\Windows\\System32\\notepad.exe'), 'notepad.exe');
  assert.equal(extractProcessName('  /usr/bin/sleep/  '), 'sleep');
  assert.equal(extractProcessName('   '), '');
});

test('parsePosixPsLines parses macOS/Linux ps output with LC_ALL=C TZ=UTC lstart', () => {
  const sample = [
    '  100     1 root   Ss   0.5   4096 Mon Dec  7 09:00:00 2026 /sbin/launchd',
    '  420   100 a404   R+  12,5  32768 Mon Dec  7 09:15:32 2026 /Applications/My App.app/Contents/MacOS/My App',
    '  bad line should be skipped',
  ].join('\n');

  const rows = parsePosixPsLines(sample);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.pid, 100);
  assert.equal(rows[0]!.name, 'launchd');
  assert.equal(rows[0]!.memoryBytes, 4096 * 1024);
  assert.equal(rows[0]!.startToken, 'Mon Dec 7 09:00:00 2026');

  assert.equal(rows[1]!.pid, 420);
  assert.equal(rows[1]!.ppid, 100);
  assert.equal(rows[1]!.name, 'My App');
  assert.equal(rows[1]!.cpuPercent, 12.5);
  assert.equal(rows[1]!.memoryBytes, 32768 * 1024);

  const argsMap = parsePosixPsArgs('  420 /Applications/My App.app/Contents/MacOS/My App --flag\n999 ignored', new Set([420]));
  assert.equal(argsMap.get(420), '/Applications/My App.app/Contents/MacOS/My App --flag');
  assert.equal(argsMap.has(999), false);

  const single = parsePosixSinglePs('  100 Mon Dec  7 09:15:32 2026 /usr/bin/sleep\n');
  assert.deepEqual(single, {
    ppid: 100,
    name: 'sleep',
    startToken: 'Mon Dec 7 09:15:32 2026',
  });

  const ppids = parsePpidMap('  100 1\n  420 100\n');
  assert.equal(ppids.get(420), 100);
});

test('parseMacosSysctl and parseMacosVmStat parse Apple Silicon metrics', () => {
  const sysctl = parseMacosSysctl('12\n34359738368\n{ 2.45 1.98 1.72 }\n');
  assert.equal(sysctl.cpuCores, 12);
  assert.equal(sysctl.memoryTotalBytes, 34359738368);
  assert.equal(sysctl.loadAvg1m, 2.45);

  const vmStat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Anonymous pages:                         500000.',
    'Pages purgeable:                          50000.',
    'Pages wired down:                        200000.',
    'Pages occupied by compressor:            100000.',
  ].join('\n');
  const used = parseMacosVmStat(vmStat, 34359738368);
  assert.equal(used, (500000 - 50000 + 200000 + 100000) * 16384);
  assert.equal(computePercent(used, 34359738368), 35.8);
});

test('Linux meminfo, loadavg, and cpuinfo parsers work with MemAvailable and fallback', () => {
  const mem1 = parseLinuxMeminfo('MemTotal:       16000000 kB\nMemAvailable:    6000000 kB\n');
  assert.equal(mem1.memoryTotalBytes, 16000000 * 1024);
  assert.equal(mem1.memoryUsedBytes, 10000000 * 1024);

  const mem2 = parseLinuxMeminfo(
    'MemTotal: 8000000 kB\nMemFree: 1000000 kB\nBuffers: 500000 kB\nCached: 1500000 kB\n',
  );
  assert.equal(mem2.memoryUsedBytes, 5000000 * 1024);

  assert.equal(parseLinuxLoadavg('1.23 0.98 0.77 2/412 9876\n'), 1.23);
  assert.equal(parseLinuxCpuCores('processor\t: 0\nprocessor\t: 1\nprocessor\t: 2\n'), 3);
});

test('Windows tasklist and WMIC CSV parsers handle quoted fields and memory units', () => {
  const tl = [
    '"System Idle Process","0","Services","0","8 K"',
    '"Code.exe","1234","Console","1","123,456 K"',
  ].join('\r\n');
  const tlRows = parseWindowsTasklistCsv(tl);
  assert.equal(tlRows.length, 2);
  assert.equal(tlRows[1]!.name, 'Code.exe');
  assert.equal(tlRows[1]!.pid, 1234);
  assert.equal(tlRows[1]!.memoryBytes, 123456 * 1024);

  const wmic = [
    'Node,CommandLine,CreationDate,Name,ParentProcessId,ProcessId,WorkingSetSize',
    'HOST1,"C:\\App\\maka.exe --serve",20261207090000.000000+000,maka.exe,500,900,52428800',
  ].join('\r\n');
  const wmicRows = parseWindowsWmicCsv(wmic);
  assert.equal(wmicRows.length, 1);
  assert.equal(wmicRows[0]!.pid, 900);
  assert.equal(wmicRows[0]!.ppid, 500);
  assert.equal(wmicRows[0]!.startToken, '20261207090000.000000+000');
  assert.equal(wmicRows[0]!.memoryBytes, 52428800);
});

test('filterAndSortProcesses applies query, sorting, limit, and protection annotations', () => {
  const raw = [
    { pid: 1, ppid: 0, name: 'launchd', command: '/sbin/launchd', user: 'root', state: 'S', cpuPercent: 0.1, memoryBytes: 1000, startToken: 't1' },
    { pid: 20, ppid: 1, name: 'Maka', command: '/Applications/Maka', user: 'a404', state: 'S', cpuPercent: 2.0, memoryBytes: 2000, startToken: 't2' },
    { pid: 30, ppid: 20, name: 'maka', command: 'maka serve', user: 'a404', state: 'R', cpuPercent: 5.0, memoryBytes: 3000, startToken: 't3' },
    { pid: 40, ppid: 20, name: 'sleep', command: '/bin/sleep 60', user: 'a404', state: 'S', cpuPercent: 0.0, memoryBytes: 500, startToken: 't4' },
  ];
  const res = filterAndSortProcesses({
    raw,
    selfPid: 30,
    ancestors: new Set([20]),
    isWindows: false,
    query: null,
    sortBy: 'cpu',
    sortOrder: defaultSortOrder('cpu'),
    limit: 3,
  });
  assert.equal(res.totalMatched, 4);
  assert.equal(res.processes.length, 3);
  assert.equal(res.processes[0]!.pid, 30);
  assert.equal(res.processes[0]!.protected, true);
  assert.equal(res.processes[0]!.protectedReason, 'selfProcess');
  assert.equal(res.processes[1]!.pid, 20);
  assert.equal(res.processes[1]!.protectedReason, 'ancestor');
  assert.equal(res.processes[2]!.pid, 1);
  assert.equal(res.processes[2]!.protectedReason, 'system');
});
