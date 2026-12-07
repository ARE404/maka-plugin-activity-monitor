import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ancestorPids,
  assertMutationOperation,
  assertUserCaller,
  protectionReasonForOs,
  validateStopTarget,
  verifyTargetIdentity,
} from '../src/guard.ts';

test('ancestorPids walks chain and breaks cleanly on cycles and root', () => {
  const map = new Map<number, number>([
    [100, 50],
    [50, 20],
    [20, 1],
  ]);
  assert.deepEqual([...ancestorPids(100, map)], [50, 20]);

  const cyclic = new Map<number, number>([
    [10, 20],
    [20, 10],
  ]);
  assert.deepEqual([...ancestorPids(10, cyclic)], [20, 10]);
});

test('protectionReasonForOs protects system, self, and ancestor PIDs', () => {
  const ancestors = new Set([20, 50]);
  assert.equal(protectionReasonForOs(0, 100, ancestors, false), 'system');
  assert.equal(protectionReasonForOs(1, 100, ancestors, false), 'system');
  assert.equal(protectionReasonForOs(4, 100, ancestors, true), 'system');
  assert.equal(protectionReasonForOs(4, 100, ancestors, false), null);
  assert.equal(protectionReasonForOs(100, 100, ancestors, false), 'selfProcess');
  assert.equal(protectionReasonForOs(50, 100, ancestors, false), 'ancestor');
  assert.equal(protectionReasonForOs(999, 100, ancestors, false), null);
});

test('verifyTargetIdentity fails closed on missing name or startToken mismatch', () => {
  assert.equal(verifyTargetIdentity('sleep', 'Mon Dec 7 09:00:00 2026', 'sleep', 'Mon Dec 7 09:00:00 2026', false), true);
  assert.equal(verifyTargetIdentity('sleep', 'Mon Dec 7 09:00:00 2026', 'sleep', 'WRONG', false), false);
  assert.equal(verifyTargetIdentity('sleep', 'Mon Dec 7 09:00:00 2026', 'sleep', null, false), false);
  assert.equal(verifyTargetIdentity('sleep', null, 'sleep', 'Mon Dec 7 09:00:00 2026', false), false);
  assert.equal(verifyTargetIdentity('sleep', null, null, null, false), false);
  assert.equal(verifyTargetIdentity('Notepad.exe', 'tok', 'notepad.exe', 'tok', true), true);
  assert.equal(verifyTargetIdentity('Notepad.exe', 'tok', 'notepad.exe', 'tok', false), false);
});

test('validateStopTarget enforces protection, existence, and identity guards', () => {
  const ancestors = new Set([20]);
  const prot = validateStopTarget({
    pid: 100,
    selfPid: 100,
    ancestors,
    liveIdentity: { name: 'maka', startToken: 't1' },
    expectedName: 'maka',
    expectedStartToken: 't1',
    isWindows: false,
  });
  assert.equal(prot?.outcome, 'protected');
  assert.equal(prot?.protectedReason, 'selfProcess');

  const missing = validateStopTarget({
    pid: 999,
    selfPid: 100,
    ancestors,
    liveIdentity: null,
    expectedName: 'sleep',
    expectedStartToken: 't1',
    isWindows: false,
  });
  assert.equal(missing?.outcome, 'notFound');

  const mismatch = validateStopTarget({
    pid: 999,
    selfPid: 100,
    ancestors,
    liveIdentity: { name: 'sleep', startToken: 'NEW_TOKEN' },
    expectedName: 'sleep',
    expectedStartToken: 'OLD_TOKEN',
    isWindows: false,
  });
  assert.equal(mismatch?.outcome, 'identityMismatch');

  const ok = validateStopTarget({
    pid: 999,
    selfPid: 100,
    ancestors,
    liveIdentity: { name: 'sleep', startToken: 'TOK' },
    expectedName: 'sleep',
    expectedStartToken: 'TOK',
    isWindows: false,
  });
  assert.equal(ok, null);
});

test('caller identity and mutation checks enforce user-only mutations', () => {
  assert.doesNotThrow(() => assertUserCaller({ source: { kind: 'native' } }));
  assert.doesNotThrow(() => assertUserCaller({ source: { kind: 'remote' } }));
  assert.throws(() => assertUserCaller({ source: { kind: 'agent' } }), /user_action_required/);
  assert.throws(() => assertUserCaller({ source: { kind: 'background' } }), /user_action_required/);
  assert.throws(() => assertUserCaller({ source: { kind: 'browser_lease' } }), /user_action_required/);

  assert.throws(() => assertMutationOperation({ source: { kind: 'native' }, operation: null }), /mutation_required/);
  assert.doesNotThrow(() => assertMutationOperation({ source: { kind: 'native' }, operation: { id: 'op-1' } }));
});
