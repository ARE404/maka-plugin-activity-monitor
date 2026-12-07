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

import type { ActivityProtectedReason, ActivityStopOutcome } from './contract.ts';

const MAX_ANCESTOR_DEPTH = 64;

export interface HostObservation {
  source?: { kind?: string } | null;
  operation?: unknown | null;
}

export interface LiveProcessIdentity {
  name: string;
  startToken: string | null;
}

export interface StopGuardError {
  outcome: ActivityStopOutcome;
  protectedReason: ActivityProtectedReason | null;
  detail: string;
}

export function isUserCaller(observation: HostObservation | null | undefined): boolean {
  const source = observation?.source;
  if (!source || typeof source !== 'object') {
    return true;
  }
  const kind = source.kind;
  return kind === 'native' || kind === 'remote';
}

export function assertUserCaller(observation: HostObservation | null | undefined): void {
  if (!isUserCaller(observation)) {
    throw new Error('activity_monitor_user_action_required');
  }
}

export function assertMutationOperation(observation: HostObservation | null | undefined): void {
  if (!observation || observation.operation == null) {
    throw new Error('activity_monitor_mutation_required');
  }
}

export function ancestorPids(selfPid: number, ppidMap: ReadonlyMap<number, number>): Set<number> {
  const ancestors = new Set<number>();
  let current = selfPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const parent = ppidMap.get(current);
    if (parent === undefined || parent <= 1 || parent === current || ancestors.has(parent)) {
      break;
    }
    ancestors.add(parent);
    current = parent;
  }
  return ancestors;
}

export function protectionReasonForOs(
  pid: number,
  selfPid: number,
  ancestors: ReadonlySet<number>,
  isWindows: boolean,
): ActivityProtectedReason | null {
  if (pid <= 1 || (isWindows && pid === 4)) {
    return 'system';
  }
  if (pid === selfPid) {
    return 'selfProcess';
  }
  if (ancestors.has(pid)) {
    return 'ancestor';
  }
  return null;
}

export function verifyTargetIdentity(
  liveName: string,
  liveStartToken: string | null | undefined,
  expectedName: string | null | undefined,
  expectedStartToken: string | null | undefined,
  caseInsensitiveName: boolean,
): boolean {
  const expectedN = typeof expectedName === 'string' ? expectedName.trim() : '';
  if (!expectedN) {
    return false;
  }
  const liveN = liveName.trim();
  const nameMatches = caseInsensitiveName
    ? liveN.toLowerCase() === expectedN.toLowerCase()
    : liveN === expectedN;
  if (!nameMatches) {
    return false;
  }

  const liveTok = typeof liveStartToken === 'string' ? liveStartToken.trim() : '';
  const expectedTok = typeof expectedStartToken === 'string' ? expectedStartToken.trim() : '';
  if (liveTok && expectedTok) {
    return liveTok === expectedTok;
  }
  // Fail closed whenever either side carries a start token that the other omits.
  if (liveTok || expectedTok) {
    return false;
  }
  return true;
}

export function validateStopTarget(params: {
  pid: number;
  selfPid: number;
  ancestors: ReadonlySet<number>;
  liveIdentity: LiveProcessIdentity | null;
  expectedName?: string | null;
  expectedStartToken?: string | null;
  isWindows: boolean;
}): StopGuardError | null {
  const reason = protectionReasonForOs(
    params.pid,
    params.selfPid,
    params.ancestors,
    params.isWindows,
  );
  if (reason !== null) {
    const detail =
      reason === 'system'
        ? 'System process is protected'
        : reason === 'selfProcess'
          ? 'Maka Host process is protected'
          : 'Maka parent process is protected';
    return {
      outcome: 'protected',
      protectedReason: reason,
      detail,
    };
  }
  if (!params.liveIdentity) {
    return {
      outcome: 'notFound',
      protectedReason: null,
      detail: 'Process no longer exists',
    };
  }
  if (
    !verifyTargetIdentity(
      params.liveIdentity.name,
      params.liveIdentity.startToken,
      params.expectedName,
      params.expectedStartToken,
      params.isWindows,
    )
  ) {
    return {
      outcome: 'identityMismatch',
      protectedReason: null,
      detail: 'Process identity changed (PID may have been reused)',
    };
  }
  return null;
}
