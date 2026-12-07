import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createActivityMonitorService,
  runCommandBounded,
  type HostContext,
} from '../src/host.ts';

function createMockContext(
  handler: (req: { command: string; args: string[]; env?: Record<string, string> }) => {
    pid?: number;
    events: Array<{ kind: 'stdout' | 'stderr' | 'exit'; data?: string; binary?: boolean; code?: number; success?: boolean; delayMs?: number }>;
  },
): { context: HostContext; spawns: Array<{ command: string; args: string[] }>; kills: number[] } {
  let nextId = 1;
  const procs = new Map<
    number,
    {
      idx: number;
      killed: boolean;
      events: Array<{ kind: 'stdout' | 'stderr' | 'exit'; data?: string; binary?: boolean; code?: number; success?: boolean; delayMs?: number }>;
      wake?: () => void;
    }
  >();
  const spawns: Array<{ command: string; args: string[] }> = [];
  const kills: number[] = [];

  const context: HostContext = {
    async invoke(req) {
      const op = req.operation;
      if (op === 'processSpawn') {
        const command = String(req.command);
        const args = (req.args as string[]) ?? [];
        spawns.push({ command, args });
        const spec = handler({ command, args, env: req.env as Record<string, string> | undefined });
        const processId = nextId++;
        procs.set(processId, { idx: 0, killed: false, events: spec.events });
        return { processId, pid: spec.pid ?? 50000 + processId };
      }
      if (op === 'processRead') {
        const proc = procs.get(Number(req.processId));
        if (!proc || proc.killed) return { kind: 'exit', code: null, success: false };
        const ev = proc.events[proc.idx++];
        if (!ev) return { kind: 'exit', code: 0, success: true };
        if (ev.delayMs) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, ev.delayMs);
            proc.wake = () => {
              clearTimeout(t);
              resolve();
            };
          });
          if (proc.killed) return { kind: 'exit', code: null, success: false };
        }
        return ev;
      }
      if (op === 'processKill') {
        const id = Number(req.processId);
        kills.push(id);
        const proc = procs.get(id);
        if (proc) {
          proc.killed = true;
          proc.wake?.();
        }
        return null;
      }
      throw new Error(`Unexpected op: ${String(op)}`);
    },
  };
  return { context, spawns, kills };
}

test('runCommandBounded kills hanging subprocess on timeout and decodes binary chunks', async () => {
  const hanging = createMockContext(() => ({
    events: [{ kind: 'stdout', data: 'slow', delayMs: 5000 }],
  }));
  await assert.rejects(
    () =>
      runCommandBounded(hanging.context, {
        command: '/bin/ps',
        args: [],
        timeoutMs: 40,
      }),
    /timed out/,
  );
  assert.ok(hanging.kills.length >= 1, 'expected processKill on timeout');

  const bin = createMockContext(() => ({
    events: [
      { kind: 'stdout', data: Buffer.from('hello world', 'utf8').toString('base64'), binary: true },
      { kind: 'exit', code: 0, success: true },
    ],
  }));
  const res = await runCommandBounded(bin.context, { command: '/bin/ps', args: [] });
  assert.equal(res.stdout, 'hello world');
  assert.equal(res.success, true);
});

test('service enforces user-only callers, mutation requirement, single-flight snapshot, and fail-closed stop guards', async () => {
  let activeSnapshots = 0;
  let maxConcurrentSnapshots = 0;

  const { context, spawns } = createMockContext(({ command, args }) => {
    if (command === '/bin/ps' && args[0] === '-axo' && args[1]?.includes('lstart')) {
      activeSnapshots += 1;
      maxConcurrentSnapshots = Math.max(maxConcurrentSnapshots, activeSnapshots);
      return {
        pid: 600,
        events: [
          {
            kind: 'stdout',
            delayMs: 25,
            data: [
              '  1    0 root Ss 0.1  1024 Mon Dec  7 09:00:00 2026 /sbin/launchd',
              '200    1 a404 S  1.0  4096 Mon Dec  7 09:01:00 2026 /Applications/Maka.app/Contents/MacOS/maka-desktop',
              '300  200 a404 R  4.5  8192 Mon Dec  7 09:01:05 2026 /Applications/Maka.app/Contents/MacOS/maka',
              '600  300 a404 R+ 0.2  1024 Mon Dec  7 09:05:00 2026 /bin/ps',
              '777  300 a404 S  0.0   512 Mon Dec  7 09:04:00 2026 /bin/sleep',
            ].join('\n'),
          },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/bin/ps' && args[1] === 'pid=,args=') {
      activeSnapshots -= 1;
      return {
        events: [
          { kind: 'stdout', data: '777 /bin/sleep 60\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/usr/sbin/sysctl') {
      return {
        events: [
          { kind: 'stdout', data: '8\n17179869184\n{ 1.50 1.20 1.00 }\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/usr/bin/vm_stat') {
      return {
        events: [
          { kind: 'stdout', data: 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nAnonymous pages: 100000.\nPages wired down: 50000.\nPages occupied by compressor: 10000.\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/bin/ps' && args[1] === 'pid=,ppid=') {
      return {
        pid: 601,
        events: [
          { kind: 'stdout', data: '1 0\n200 1\n300 200\n601 300\n777 300\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/bin/ps' && args[0] === '-p' && args[1] === '777') {
      return {
        events: [
          { kind: 'stdout', data: '300 Mon Dec  7 09:04:00 2026 /bin/sleep\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/bin/ps' && args[0] === '-p' && args[1] === '300') {
      return {
        events: [
          { kind: 'stdout', data: '200 Mon Dec  7 09:01:05 2026 /Applications/Maka.app/Contents/MacOS/maka\n' },
          { kind: 'exit', code: 0, success: true },
        ],
      };
    }
    if (command === '/bin/kill') {
      return { events: [{ kind: 'exit', code: 0, success: true }] };
    }
    return { events: [{ kind: 'exit', code: 1, success: false }] };
  });

  const service = createActivityMonitorService({ platformOverride: 'macos' });
  const nativeObs = { source: { kind: 'native' }, operation: null };
  const mutationObs = { source: { kind: 'native' }, operation: { id: 'op-1' } };

  // Non-user callers are denied
  await assert.rejects(
    () => service.snapshot({}, { source: { kind: 'agent' }, operation: null }, context),
    /user_action_required/,
  );
  await assert.rejects(
    () => service.stop({ pid: 777, mode: 'terminate' }, nativeObs, context),
    /mutation_required/,
  );

  // Two concurrent snapshots serialize through single-flight gate
  const [s1, s2] = await Promise.all([
    service.snapshot({}, nativeObs, context),
    service.snapshot({}, nativeObs, context),
  ]);
  assert.equal(maxConcurrentSnapshots, 1);
  assert.equal(s1.overview.platform, 'macos');
  assert.equal(s2.overview.cpuCores, 8);
  const hostProc = s1.processes.find((p) => p.pid === 300);
  const ancestorProc = s1.processes.find((p) => p.pid === 200);
  assert.equal(hostProc?.protected, true);
  assert.equal(hostProc?.protectedReason, 'selfProcess');
  assert.equal(ancestorProc?.protected, true);
  assert.equal(ancestorProc?.protectedReason, 'ancestor');

  // Stop refuses Host self without spawning /bin/kill
  const killCountBefore = spawns.filter((s) => s.command === '/bin/kill').length;
  const selfRes = await service.stop(
    { pid: 300, mode: 'terminate', expectedName: 'maka', expectedStartToken: 'Mon Dec 7 09:01:05 2026' },
    mutationObs,
    context,
  );
  assert.equal(selfRes.outcome, 'protected');
  assert.equal(selfRes.protectedReason, 'selfProcess');
  assert.equal(spawns.filter((s) => s.command === '/bin/kill').length, killCountBefore);

  // Stop refuses mismatched startToken (PID reuse guard) without spawning /bin/kill
  const mismatchRes = await service.stop(
    { pid: 777, mode: 'terminate', expectedName: 'sleep', expectedStartToken: 'WRONG_TOKEN' },
    mutationObs,
    context,
  );
  assert.equal(mismatchRes.outcome, 'identityMismatch');
  assert.equal(spawns.filter((s) => s.command === '/bin/kill').length, killCountBefore);

  // Stop succeeds with matching name + startToken
  const okRes = await service.stop(
    { pid: 777, mode: 'forceQuit', expectedName: 'sleep', expectedStartToken: 'Mon Dec 7 09:04:00 2026' },
    mutationObs,
    context,
  );
  assert.equal(okRes.outcome, 'signaled');
  const killSpawns = spawns.filter((s) => s.command === '/bin/kill');
  assert.equal(killSpawns.length, killCountBefore + 1);
  assert.deepEqual(killSpawns.at(-1)?.args, ['-KILL', '777']);
});

test('stop fails closed when process ancestry cannot be verified', async () => {
  const { context, spawns } = createMockContext(() => ({
    events: [{ kind: 'stderr', data: 'ps unavailable' }, { kind: 'exit', code: 1, success: false }],
  }));
  const service = createActivityMonitorService({ platformOverride: 'macos' });
  const res = await service.stop(
    { pid: 777, mode: 'terminate', expectedName: 'sleep', expectedStartToken: 'tok' },
    { source: { kind: 'native' }, operation: { id: 'op-2' } },
    context,
  );
  assert.equal(res.outcome, 'failed');
  assert.match(res.detail ?? '', /ancestry/i);
  assert.equal(spawns.filter((s) => s.command === '/bin/kill').length, 0);
});
