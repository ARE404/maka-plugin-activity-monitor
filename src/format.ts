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

export function defaultSortOrder(field: ActivitySortField): ActivitySortOrder {
  return field === 'cpu' || field === 'memory' ? 'desc' : 'asc';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const decimals = index >= 3 ? 1 : index === 2 && value < 10 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[index]}`;
}

export function formatCpu(percent: number): string {
  if (!Number.isFinite(percent) || percent < 0) return '0.0%';
  return `${percent.toFixed(1)}%`;
}

export function filterProcessesLocally(
  processes: readonly ActivityProcess[],
  query: string,
): readonly ActivityProcess[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return processes;
  return processes.filter(
    (proc) =>
      proc.name.toLowerCase().includes(needle) ||
      proc.command.toLowerCase().includes(needle) ||
      proc.user.toLowerCase().includes(needle) ||
      String(proc.pid).includes(needle),
  );
}
