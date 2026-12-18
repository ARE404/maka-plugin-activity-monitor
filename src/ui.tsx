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
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  keymap,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type InputRef,
  type JSX,
  type ScrollRef,
} from 'nsh';
import { Input } from 'nsh/base';
import type {
  ActivityProcess,
  ActivitySnapshotOutput,
  ActivitySortField,
  ActivitySortOrder,
  ActivityStopMode,
  ActivityStopOutput,
} from './contract';
import {
  defaultSortOrder,
  filterProcessesLocally,
  formatBytes,
  formatCpu,
} from './format';
import { PanelIcon } from './icons';
import { localizedKeywords, tr } from './locales';
import {
  ActionButton,
  bindTheme,
  bodyTextStyle,
  C,
  captionTextStyle,
  fontSizes,
  fontWeights,
  IconButton,
  InlineCallout,
  lineWidth,
  PILL,
  QuickKeycap,
  quickInputStyle,
  QuietButton,
  quietFocusStyle,
  radius,
  secondaryTextStyle,
  sectionHeaderTextStyle,
  selectedRowStyle,
  type WorkbenchTheme,
} from './theme';

const REFRESH_MS = 2500;
const PROCESS_LIMIT = 200;
const HEADER_HEIGHT = 26;
const LIST_HEIGHT = 286;
const VIEWPORT_HEIGHT = LIST_HEIGHT - HEADER_HEIGHT;
const LIST_PAD_Y = 4;
const ROW_HEIGHT = 36;
const ROW_GAP = 2;
const ROW_STRIDE = ROW_HEIGHT + ROW_GAP;
const TABULAR = { fontVariant: ['tabular-nums'] as ['tabular-nums'] };

interface UiHost {
  query(importName: string, method: string, input: unknown): Promise<unknown>;
  mutation(importName: string, method: string, input: unknown): Promise<{ reply: unknown }>;
}

interface QuickToolInput {
  openPanel(id: string): void;
  attach(handle: { items(): unknown[]; entries(): unknown[] }): void;
}

interface QuickPanelInput {
  back(): void;
}

interface UiActivationContext {
  application: UiHost;
  readonly ui?: {
    readonly theme?: WorkbenchTheme;
  };
}

const keywords = () =>
  localizedKeywords(
    ['act', 'activity', 'monitor', 'cpu', 'memory', 'process', 'top'],
    'launcher.keywords.activity_monitor',
  );

type PendingConfirm = {
  process: ActivityProcess;
  mode: ActivityStopMode;
};

type BannerNotice = {
  tone: 'info' | 'danger';
  message: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractMutationValue(reply: unknown): unknown {
  const receipt = isRecord(reply) && isRecord(reply.receipt) ? reply.receipt : null;
  if (receipt?.kind === 'unavailable' && typeof receipt.diagnostic === 'string') {
    throw new Error(receipt.diagnostic);
  }
  const outcome =
    receipt?.kind === 'recorded' && isRecord(receipt.outcome) ? receipt.outcome : null;
  if (outcome?.kind !== 'returned') {
    throw new Error(
      `No returned result for operation (${String(outcome?.kind ?? receipt?.kind ?? 'missing receipt')})`,
    );
  }
  const result = outcome.result;
  if (!isRecord(result)) {
    throw new Error('Invalid operation result');
  }
  if (result.kind === 'failure' && typeof result.diagnostic === 'string') {
    throw new Error(result.diagnostic);
  }
  if (result.kind !== 'success') {
    throw new Error(`Invalid operation result kind: ${String(result.kind)}`);
  }
  return result.value;
}

function formatError(reason: unknown, fallbackKey: string): string {
  if (reason instanceof Error && reason.message.trim()) {
    return reason.message;
  }
  if (typeof reason === 'string' && reason.trim()) {
    return reason;
  }
  return tr(fallbackKey);
}

function ActivityMonitorTool(props: { input: QuickToolInput }) {
  props.input.attach({
    items: () => [],
    entries: () => [
      {
        id: 'monitor',
        title: tr('Activity Monitor'),
        detail: tr('CPU, memory and processes'),
        // Built-in standard workbench icon name ('cpu' draws the Material memory chip icon).
        icon: 'cpu',
        keywords: keywords(),
        run: () => props.input.openPanel('panel'),
      },
    ],
  });
  return null;
}

function protectedMessage(process: ActivityProcess): string {
  switch (process.protectedReason) {
    case 'system':
      return tr('System process cannot be ended.');
    case 'selfProcess':
    case 'ancestor':
      return tr('Maka process cannot be ended.');
    default:
      return tr('This process is protected.');
  }
}

function outcomeNotice(process: ActivityProcess, result: ActivityStopOutput): BannerNotice {
  const vars = { name: process.name, pid: process.pid };
  switch (result.outcome) {
    case 'signaled':
      return {
        tone: 'info',
        message:
          result.mode === 'forceQuit'
            ? tr('Force quit signal sent to {name} (PID {pid}).', vars)
            : tr('Quit signal sent to {name} (PID {pid}).', vars),
      };
    case 'protected':
      return {
        tone: 'danger',
        message: protectedMessage(process),
      };
    case 'notFound':
      return {
        tone: 'info',
        message: tr('{name} (PID {pid}) has already exited.', vars),
      };
    case 'permissionDenied':
      return {
        tone: 'danger',
        message: tr('Permission denied ending {name} (PID {pid}).', vars),
      };
    case 'identityMismatch':
      return {
        tone: 'danger',
        message: tr('Process PID {pid} changed before action; refresh and try again.', vars),
      };
    default:
      return {
        tone: 'danger',
        message: result.detail
          ? tr('Could not end {name} (PID {pid}): {detail}', { ...vars, detail: result.detail })
          : tr('Could not end {name} (PID {pid}).', vars),
      };
  }
}

function ActivityMonitorPanel(props: { host: UiHost; back(): void }) {
  const query = signal('');
  const sortBy = signal<ActivitySortField>('cpu');
  const sortOrder = signal<ActivitySortOrder>('desc');
  const snapshot = signal<ActivitySnapshotOutput | null>(null);
  const loading = signal(true);
  const refreshing = signal(false);
  const failure = signal<string | null>(null);
  const selectedPid = signal<number | null>(null);
  const confirming = signal<PendingConfirm | null>(null);
  const stopping = signal(false);
  const notice = signal<BannerNotice | null>(null);

  let searchInput: InputRef | undefined;
  let listScroll: ScrollRef | undefined;
  let scrollOffset = 0;
  let disposed = false;
  let inFlight = false;
  let pendingUserRefresh = false;
  let requestSeq = 0;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let queryDebounce: ReturnType<typeof setTimeout> | null = null;

  const setBanner = (next: BannerNotice | null, autoClearMs = 4000) => {
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    notice.set(next);
    if (next && autoClearMs > 0) {
      noticeTimer = setTimeout(() => {
        if (!disposed) notice.set(null);
      }, autoClearMs);
    }
  };

  const visibleProcesses = computed(() =>
    filterProcessesLocally(snapshot()?.processes ?? [], query()),
  );

  const selectedIndex = computed(() => {
    const list = visibleProcesses();
    if (list.length === 0) return -1;
    const pid = selectedPid();
    if (pid !== null) {
      const idx = list.findIndex((item) => item.pid === pid);
      if (idx >= 0) return idx;
    }
    return 0;
  });

  const selectedProcess = computed(() => {
    const list = visibleProcesses();
    const idx = selectedIndex();
    return idx >= 0 ? (list[idx] ?? null) : null;
  });

  const ensureRowVisible = (index: number) => {
    if (!listScroll || index < 0) return;
    const top = LIST_PAD_Y + index * ROW_STRIDE;
    const bottom = top + ROW_HEIGHT + LIST_PAD_Y;
    if (top < scrollOffset) {
      listScroll.scrollTo({ y: Math.max(0, top - LIST_PAD_Y) });
    } else if (bottom > scrollOffset + VIEWPORT_HEIGHT) {
      listScroll.scrollTo({ y: Math.max(0, bottom - VIEWPORT_HEIGHT) });
    }
  };

  const moveSelection = (delta: number) => {
    const list = visibleProcesses();
    if (list.length === 0) return;
    const current = selectedIndex();
    const nextIdx = Math.max(0, Math.min(list.length - 1, current + delta));
    const target = list[nextIdx];
    if (!target) return;
    batch(() => {
      selectedPid.set(target.pid);
      confirming.set(null);
    });
    ensureRowVisible(nextIdx);
  };

  const fetchSnapshot = async (userTriggered = false) => {
    if (disposed) return;
    if (inFlight) {
      if (userTriggered) {
        pendingUserRefresh = true;
        requestSeq += 1;
      }
      return;
    }
    const seq = ++requestSeq;
    inFlight = true;
    if (userTriggered || snapshot() === null) refreshing.set(true);
    try {
      const trimmed = untracked(query).trim();
      const result = (await props.host.query('activityMonitor', 'snapshot', {
        sortBy: untracked(sortBy),
        sortOrder: untracked(sortOrder),
        query: trimmed || null,
        limit: PROCESS_LIMIT,
      })) as ActivitySnapshotOutput;
      if (disposed || seq !== requestSeq) return;
      batch(() => {
        snapshot.set(result);
        loading.set(false);
        failure.set(null);
        const currentPid = untracked(selectedPid);
        if (currentPid === null && result.processes.length > 0) {
          selectedPid.set(result.processes[0]!.pid);
        }
      });
    } catch (reason) {
      if (disposed || seq !== requestSeq) return;
      batch(() => {
        loading.set(false);
        failure.set(formatError(reason, 'Could not read system activity.'));
      });
    } finally {
      inFlight = false;
      if (!disposed && pendingUserRefresh) {
        pendingUserRefresh = false;
        void fetchSnapshot(true);
      } else if (!disposed) {
        refreshing.set(false);
      }
    }
  };

  const selectSort = (field: ActivitySortField) => {
    batch(() => {
      if (sortBy() === field) {
        sortOrder.set(sortOrder() === 'desc' ? 'asc' : 'desc');
      } else {
        sortBy.set(field);
        sortOrder.set(defaultSortOrder(field));
      }
      confirming.set(null);
    });
    void fetchSnapshot(true);
  };

  const copyText = (value: string, label: string) => {
    void Clipboard.writeText(value).then(
      () => {
        if (!disposed) setBanner({ tone: 'info', message: label }, 2400);
      },
      (reason) => {
        if (!disposed) {
          setBanner({
            tone: 'danger',
            message: formatError(reason, 'Could not copy to clipboard.'),
          });
        }
      },
    );
  };

  const requestStop = (process: ActivityProcess | null, mode: ActivityStopMode) => {
    if (!process || process.protected || stopping()) return;
    confirming.set({ process, mode });
  };

  const executeStop = async () => {
    const pending = confirming();
    if (!pending || stopping()) return;
    stopping.set(true);
    try {
      const attempt = await props.host.mutation('activityMonitor', 'stop', {
        pid: pending.process.pid,
        mode: pending.mode,
        expectedName: pending.process.name,
        expectedStartToken: pending.process.startToken ?? null,
      });
      if (disposed) return;
      const result = extractMutationValue(attempt.reply) as ActivityStopOutput;
      batch(() => {
        confirming.set(null);
        setBanner(outcomeNotice(pending.process, result), 5000);
      });
      void fetchSnapshot(true);
    } catch (reason) {
      if (disposed) return;
      batch(() => {
        confirming.set(null);
        setBanner(
          {
            tone: 'danger',
            message: formatError(reason, 'Could not signal process.'),
          },
          5000,
        );
      });
    } finally {
      if (!disposed) stopping.set(false);
    }
  };

  void fetchSnapshot(true);
  const pollTimer = setInterval(() => {
    if (!disposed && !untracked(stopping)) {
      void fetchSnapshot(false);
    }
  }, REFRESH_MS);

  let firstQueryRun = true;
  effect(() => {
    query();
    if (firstQueryRun) {
      firstQueryRun = false;
      return;
    }
    if (queryDebounce !== null) clearTimeout(queryDebounce);
    queryDebounce = setTimeout(() => {
      if (!disposed) void fetchSnapshot(true);
    }, 180);
  });

  cleanup(() => {
    disposed = true;
    clearInterval(pollTimer);
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    if (queryDebounce !== null) clearTimeout(queryDebounce);
  });

  cleanup(
    keymap.bind(
      'escape',
      () => {
        if (confirming() !== null) {
          confirming.set(null);
          return;
        }
        props.back();
      },
      { when: 'always' },
    ),
  );
  effect(() => {
    if (confirming() === null) return;
    cleanup(
      keymap.bind(
        'enter',
        () => {
          void executeStop();
        },
        { when: 'always' },
      ),
    );
  });
  cleanup(
    keymap.bind(
      'down',
      () => {
        if (confirming() === null) moveSelection(1);
      },
      { when: 'always' },
    ),
  );
  cleanup(
    keymap.bind(
      'up',
      () => {
        if (confirming() === null) moveSelection(-1);
      },
      { when: 'always' },
    ),
  );
  cleanup(
    keymap.bind(
      'ctrl+n',
      () => {
        if (confirming() === null) moveSelection(1);
      },
      { when: 'always' },
    ),
  );
  cleanup(
    keymap.bind(
      'ctrl+p',
      () => {
        if (confirming() === null) moveSelection(-1);
      },
      { when: 'always' },
    ),
  );
  cleanup(
    keymap.bind(
      'mod+r',
      () => {
        void fetchSnapshot(true);
      },
      { when: 'always' },
    ),
  );

  const overview = () => snapshot()?.overview ?? null;
  const sortButtons: readonly { field: ActivitySortField; label: string }[] = [
    { field: 'cpu', label: tr('CPU') },
    { field: 'memory', label: tr('Memory') },
    { field: 'name', label: tr('Name') },
    { field: 'pid', label: tr('PID') },
  ];
  const isForceConfirm = () => confirming()?.mode === 'forceQuit';

  return (
    <View style={{ flexDirection: 'column', width: '100%' }}>
      <View
        style={{
          height: 52,
          paddingHorizontal: 12,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          borderBottomWidth: lineWidth(),
          borderBottomColor: C.lineSoft,
        }}
      >
        <IconButton
          compact
          icon="back"
          label={tr('Back')}
          tooltip={tr('Back')}
          onPress={props.back}
        />
        <PanelIcon name="search" size={16} color={C.muted} />
        <Input
          ref={(node) => {
            searchInput = node;
            node.focus();
          }}
          accessibilityLabel={tr('Filter by process name, PID, or command…')}
          submitBehavior="submit"
          value={query()}
          placeholder={tr('Filter by process name, PID, or command…')}
          onChange={({ value }) => {
            batch(() => {
              query.set(value);
              confirming.set(null);
            });
          }}
          onSubmit={() => {
            if (confirming() !== null) {
              void executeStop();
            } else {
              const proc = selectedProcess();
              if (proc) {
                copyText(String(proc.pid), tr('Copied PID {pid}.', { pid: proc.pid }));
              }
            }
          }}
          style={{ ...quickInputStyle(), flex: 1, minWidth: 0 }}
        />
        <If when={query().length > 0}>
          <IconButton
            compact
            icon="close"
            label={tr('Clear filter')}
            tooltip={tr('Clear filter')}
            onPress={() => {
              batch(() => {
                query.set('');
                confirming.set(null);
              });
              searchInput?.focus();
            }}
          />
        </If>
        <IconButton
          compact
          icon="refresh"
          label={tr('Refresh')}
          tooltip={tr('Refresh')}
          disabled={refreshing()}
          onPress={() => void fetchSnapshot(true)}
        />
      </View>

      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 8,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          backgroundColor: C.chrome,
          borderBottomWidth: lineWidth(),
          borderBottomColor: C.lineSoft,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flexShrink: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
            <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>{tr('CPU')}</Text>
            <Text
              style={{
                fontSize: fontSizes.small,
                fontWeight: fontWeights.medium,
                color: (overview()?.cpuPercent ?? 0) >= 85 ? C.danger : C.text,
                ...TABULAR,
              }}
            >
              {overview() ? formatCpu(overview()!.cpuPercent) : '—'}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
            <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>{tr('Memory')}</Text>
            <Text
              style={{
                fontSize: fontSizes.small,
                fontWeight: fontWeights.medium,
                color: (overview()?.memoryPercent ?? 0) >= 90 ? C.danger : C.text,
                ...TABULAR,
              }}
            >
              {overview()
                ? overview()!.memoryTotalBytes > 0
                  ? `${formatBytes(overview()!.memoryUsedBytes)} / ${formatBytes(overview()!.memoryTotalBytes)} (${Math.round(overview()!.memoryPercent)}%)`
                  : formatBytes(overview()!.memoryUsedBytes)
                : '—'}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
            <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>{tr('Processes')}</Text>
            <Text
              style={{
                fontSize: fontSizes.small,
                fontWeight: fontWeights.medium,
                color: C.text,
                ...TABULAR,
              }}
            >
              {overview() ? String(overview()!.processCount) : '—'}
            </Text>
          </View>
        </View>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: radius(8),
            backgroundColor: C.card,
            borderWidth: lineWidth(),
            borderColor: C.lineSoft,
            flexShrink: 0,
          }}
        >
          {sortButtons.map((item) => {
            const active = () => sortBy() === item.field;
            const arrow = () => (active() ? (sortOrder() === 'desc' ? ' ↓' : ' ↑') : '');
            return (
              <QuietButton
                selected={active()}
                accessibilityLabel={item.label}
                onPress={() => selectSort(item.field)}
                style={{
                  height: 22,
                  paddingHorizontal: 7,
                  borderRadius: radius(6),
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                selectedStyle={selectedRowStyle()}
                focusVisibleStyle={quietFocusStyle()}
              >
                <Text
                  style={{
                    fontSize: fontSizes.caption,
                    fontWeight: active() ? fontWeights.medium : fontWeights.regular,
                    color: active() ? C.text : C.muted,
                  }}
                >
                  {`${item.label}${arrow()}`}
                </Text>
              </QuietButton>
            );
          })}
        </View>
      </View>

      <If when={failure() !== null}>
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <InlineCallout tone="danger" message={failure() ?? ''} />
        </View>
      </If>

      <If when={notice() !== null}>
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <InlineCallout
            tone={notice()?.tone ?? 'info'}
            message={notice()?.message ?? ''}
            onDismiss={() => setBanner(null, 0)}
          />
        </View>
      </If>

      <View
        style={{
          height: LIST_HEIGHT,
          flexDirection: 'row',
          minHeight: 0,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: 'column',
            borderRightWidth: lineWidth(),
            borderRightColor: C.lineSoft,
          }}
        >
          <View
            style={{
              height: HEADER_HEIGHT,
              paddingHorizontal: 14,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              borderBottomWidth: lineWidth(),
              borderBottomColor: C.lineSoft,
            }}
          >
            <Text style={{ ...sectionHeaderTextStyle(), fontSize: fontSizes.caption, flex: 1 }}>
              {tr('Process')}
            </Text>
            <Text
              style={{
                ...sectionHeaderTextStyle(),
                fontSize: fontSizes.caption,
                width: 54,
                textAlign: 'right',
              }}
            >
              {tr('CPU')}
            </Text>
            <Text
              style={{
                ...sectionHeaderTextStyle(),
                fontSize: fontSizes.caption,
                width: 68,
                textAlign: 'right',
              }}
            >
              {tr('Memory')}
            </Text>
          </View>

          <If
            when={!loading() && visibleProcesses().length > 0}
            else={
              <View
                style={{
                  flex: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 16,
                }}
              >
                <Text style={{ ...secondaryTextStyle, color: C.muted }}>
                  {loading() ? tr('Loading processes…') : tr('No matching processes')}
                </Text>
              </View>
            }
          >
            <Scroll
              ref={(node) => {
                listScroll = node;
              }}
              onScroll={({ offset }) => {
                scrollOffset = offset.y;
              }}
              style={{ flex: 1, minHeight: 0 }}
              contentStyle={{ paddingHorizontal: 6, paddingVertical: LIST_PAD_Y, gap: ROW_GAP }}
            >
              <Each of={visibleProcesses()} key={(item: ActivityProcess) => String(item.pid)}>
                {(item) => {
                  const isSelected = () => selectedProcess()?.pid === item().pid;
                  return (
                    <QuietButton
                      selected={isSelected()}
                      accessibilityLabel={`${item().name} PID ${item().pid}`}
                      onPress={() => {
                        batch(() => {
                          selectedPid.set(item().pid);
                          confirming.set(null);
                        });
                      }}
                      style={{
                        height: ROW_HEIGHT,
                        paddingHorizontal: 8,
                        borderRadius: radius(8),
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                      }}
                      selectedStyle={selectedRowStyle()}
                      focusVisibleStyle={quietFocusStyle()}
                    >
                      <View style={{ flex: 1, minWidth: 0, flexDirection: 'column', gap: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Text
                            style={{
                              ...bodyTextStyle,
                              fontSize: fontSizes.secondary,
                              lineHeight: 17,
                              fontWeight: isSelected() ? fontWeights.medium : fontWeights.regular,
                              color: C.text,
                              flexShrink: 1,
                              minWidth: 0,
                              numberOfLines: 1,
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {item().name}
                          </Text>
                          <If when={item().protected}>
                            <PanelIcon name="shield" size={12} color={C.muted} />
                          </If>
                        </View>
                        <Text
                          style={{
                            fontSize: fontSizes.caption,
                            lineHeight: 13,
                            color: C.muted,
                            numberOfLines: 1,
                            textOverflow: 'ellipsis',
                            ...TABULAR,
                          }}
                        >
                          {item().user ? `PID ${item().pid} · ${item().user}` : `PID ${item().pid}`}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontSize: fontSizes.small,
                          width: 54,
                          textAlign: 'right',
                          color: item().cpuPercent >= 50 ? C.danger : C.secondary,
                          fontWeight:
                            item().cpuPercent >= 50 ? fontWeights.medium : fontWeights.regular,
                          ...TABULAR,
                        }}
                      >
                        {formatCpu(item().cpuPercent)}
                      </Text>
                      <Text
                        style={{
                          fontSize: fontSizes.small,
                          width: 68,
                          textAlign: 'right',
                          color: C.secondary,
                          ...TABULAR,
                        }}
                      >
                        {formatBytes(item().memoryBytes)}
                      </Text>
                    </QuietButton>
                  );
                }}
              </Each>
            </Scroll>
          </If>
        </View>

        <View
          style={{
            width: 248,
            flexShrink: 0,
            padding: 12,
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <If
            when={selectedProcess() !== null}
            else={
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ ...secondaryTextStyle, color: C.muted }}>
                  {tr('Select a process to inspect')}
                </Text>
              </View>
            }
          >
            <View style={{ flexDirection: 'column', gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text
                  style={{
                    fontSize: fontSizes.body,
                    lineHeight: 19,
                    fontWeight: fontWeights.semibold,
                    color: C.text,
                    flexShrink: 1,
                    minWidth: 0,
                    numberOfLines: 1,
                    textOverflow: 'ellipsis',
                  }}
                >
                  {selectedProcess()?.name ?? ''}
                </Text>
                <If when={selectedProcess()?.protected === true}>
                  <View
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 2,
                      borderRadius: radius(PILL),
                      backgroundColor: C.card,
                      borderWidth: lineWidth(),
                      borderColor: C.lineSoft,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <PanelIcon name="shield" size={11} color={C.muted} />
                    <Text style={{ fontSize: fontSizes.micro, color: C.muted }}>
                      {tr('Protected')}
                    </Text>
                  </View>
                </If>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Text style={{ fontSize: fontSizes.caption, color: C.muted, ...TABULAR }}>
                  {`PID ${selectedProcess()?.pid ?? ''}`}
                </Text>
                <Text style={{ fontSize: fontSizes.caption, color: C.muted, ...TABULAR }}>
                  {`PPID ${selectedProcess()?.ppid ?? ''}`}
                </Text>
                <If when={(selectedProcess()?.state.length ?? 0) > 0}>
                  <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                    {selectedProcess()?.state ?? ''}
                  </Text>
                </If>
                <If when={(selectedProcess()?.user.length ?? 0) > 0}>
                  <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                    {selectedProcess()?.user ?? ''}
                  </Text>
                </If>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View
                style={{
                  flex: 1,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: radius(8),
                  backgroundColor: C.card,
                  borderWidth: lineWidth(),
                  borderColor: C.lineSoft,
                }}
              >
                <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>{tr('CPU')}</Text>
                <Text
                  style={{
                    fontSize: fontSizes.body,
                    fontWeight: fontWeights.medium,
                    color: C.text,
                    ...TABULAR,
                  }}
                >
                  {formatCpu(selectedProcess()?.cpuPercent ?? 0)}
                </Text>
              </View>
              <View
                style={{
                  flex: 1,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: radius(8),
                  backgroundColor: C.card,
                  borderWidth: lineWidth(),
                  borderColor: C.lineSoft,
                }}
              >
                <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>{tr('Memory')}</Text>
                <Text
                  style={{
                    fontSize: fontSizes.body,
                    fontWeight: fontWeights.medium,
                    color: C.text,
                    ...TABULAR,
                  }}
                >
                  {formatBytes(selectedProcess()?.memoryBytes ?? 0)}
                </Text>
              </View>
            </View>

            <View style={{ flex: 1, minHeight: 0, flexDirection: 'column', gap: 4 }}>
              <Text style={{ ...sectionHeaderTextStyle(), fontSize: fontSizes.caption }}>
                {tr('Command')}
              </Text>
              <Scroll
                style={{
                  flex: 1,
                  minHeight: 0,
                  borderRadius: radius(8),
                  backgroundColor: C.card,
                  borderWidth: lineWidth(),
                  borderColor: C.lineSoft,
                }}
                contentStyle={{ padding: 8 }}
              >
                <Text
                  style={{
                    ...captionTextStyle,
                    fontSize: fontSizes.caption,
                    lineHeight: 16,
                    color: C.secondary,
                    userSelect: 'text',
                  }}
                >
                  {selectedProcess()?.command || selectedProcess()?.name || ''}
                </Text>
              </Scroll>
            </View>

            <View style={{ flexDirection: 'column', gap: 6 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <ActionButton
                  icon="copy"
                  label={tr('Copy PID')}
                  style={{ flex: 1 }}
                  onPress={() => {
                    const proc = selectedProcess();
                    if (proc) {
                      copyText(String(proc.pid), tr('Copied PID {pid}.', { pid: proc.pid }));
                    }
                  }}
                />
                <ActionButton
                  icon="copy"
                  label={tr('Copy command')}
                  style={{ flex: 1 }}
                  onPress={() => {
                    const proc = selectedProcess();
                    if (proc) {
                      copyText(proc.command || proc.name, tr('Copied command.'));
                    }
                  }}
                />
              </View>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <ActionButton
                  icon="stop"
                  label={tr('Quit')}
                  disabled={selectedProcess()?.protected === true || stopping()}
                  style={{ flex: 1 }}
                  onPress={() => requestStop(selectedProcess(), 'terminate')}
                />
                <ActionButton
                  icon="close"
                  tone="danger"
                  label={tr('Force quit')}
                  disabled={selectedProcess()?.protected === true || stopping()}
                  style={{ flex: 1 }}
                  onPress={() => requestStop(selectedProcess(), 'forceQuit')}
                />
              </View>
              <If when={selectedProcess()?.protected === true}>
                <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                  {selectedProcess() ? protectedMessage(selectedProcess()!) : ''}
                </Text>
              </If>
            </View>
          </If>
        </View>
      </View>

      <If
        when={confirming() !== null}
        else={
          <View
            style={{
              height: 36,
              paddingHorizontal: 14,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              backgroundColor: C.chrome,
              borderTopWidth: lineWidth(),
              borderTopColor: C.lineSoft,
            }}
          >
            <Text style={{ fontSize: fontSizes.small, color: C.muted, ...TABULAR }}>
              {snapshot()
                ? tr('Showing {shown} of {total} processes', {
                    shown: visibleProcesses().length,
                    total: snapshot()!.overview.processCount,
                  })
                : tr('Activity Monitor')}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={{ fontSize: fontSizes.small, color: C.muted }}>{tr('Navigate')}</Text>
                <QuickKeycap label="↑↓" />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={{ fontSize: fontSizes.small, color: C.muted }}>{tr('Back')}</Text>
                <QuickKeycap label="Esc" />
              </View>
            </View>
          </View>
        }
      >
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            backgroundColor: C.chrome,
            borderTopWidth: lineWidth(),
            borderTopColor: isForceConfirm() ? C.danger : C.lineSoft,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'column', gap: 2 }}>
            <Text
              style={{
                ...captionTextStyle,
                fontWeight: fontWeights.medium,
                color: isForceConfirm() ? C.danger : C.text,
                numberOfLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              {isForceConfirm()
                ? tr('Force quit "{name}" (PID {pid})?', {
                    name: confirming()?.process.name ?? '',
                    pid: confirming()?.process.pid ?? 0,
                  })
                : tr('Quit "{name}" (PID {pid})?', {
                    name: confirming()?.process.name ?? '',
                    pid: confirming()?.process.pid ?? 0,
                  })}
            </Text>
            <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
              {isForceConfirm()
                ? tr('Immediately kills the process. Unsaved data will be lost.')
                : tr('Sends a graceful termination request to the process.')}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <ActionButton
              tone="quiet"
              label={tr('Cancel')}
              disabled={stopping()}
              onPress={() => confirming.set(null)}
            />
            <ActionButton
              tone={isForceConfirm() ? 'danger' : 'primary'}
              label={isForceConfirm() ? tr('Confirm force quit') : tr('Confirm quit')}
              disabled={stopping()}
              onPress={() => void executeStop()}
            />
          </View>
        </View>
      </If>
    </View>
  );
}

export function activate(context: UiActivationContext) {
  const unbindTheme = bindTheme(context.ui?.theme ?? null);
  cleanup(() => {
    unbindTheme();
  });
  return {
    exports: {
      tool: {
        kind: 'view',
        contract: 'maka.quick-launcher.tool',
        render: ({ input }: { input: QuickToolInput }): JSX.Element => (
          <ActivityMonitorTool input={input} />
        ),
      },
      panel: {
        kind: 'view',
        contract: 'maka.quick-launcher.panel',
        render: ({ input }: { input: QuickPanelInput }): JSX.Element => (
          <ActivityMonitorPanel host={context.application} back={input.back} />
        ),
      },
    },
  };
}
