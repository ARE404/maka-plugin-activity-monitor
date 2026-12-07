import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultSortOrder,
  filterProcessesLocally,
  formatBytes,
  formatCpu,
} from '../src/format.ts';
import {
  LOCALE_CATALOGS,
  localizedKeywords,
  normalizeLocale,
  SUPPORTED_LOCALES,
  tr,
} from '../src/locales.ts';

test('formatBytes and formatCpu handle edge cases and units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');

  assert.equal(formatCpu(0), '0.0%');
  assert.equal(formatCpu(-1), '0.0%');
  assert.equal(formatCpu(42.36), '42.4%');

  assert.equal(defaultSortOrder('cpu'), 'desc');
  assert.equal(defaultSortOrder('memory'), 'desc');
  assert.equal(defaultSortOrder('name'), 'asc');
  assert.equal(defaultSortOrder('pid'), 'asc');
});

test('filterProcessesLocally matches name, command, user, and pid', () => {
  const list = [
    { pid: 101, ppid: 1, name: 'node', command: 'node server.js', user: 'alice', state: 'S', cpuPercent: 1, memoryBytes: 100, protected: false },
    { pid: 202, ppid: 1, name: 'python3', command: 'python3 worker.py', user: 'bob', state: 'R', cpuPercent: 2, memoryBytes: 200, protected: false },
  ];
  assert.equal(filterProcessesLocally(list, '').length, 2);
  assert.equal(filterProcessesLocally(list, 'server.js')[0]?.pid, 101);
  assert.equal(filterProcessesLocally(list, 'bob')[0]?.pid, 202);
  assert.equal(filterProcessesLocally(list, '202')[0]?.pid, 202);
});

test('locales.ts ships complete 12-language translations including zh-HK', () => {
  assert.equal(SUPPORTED_LOCALES.length, 12);
  const enKeys = Object.keys(LOCALE_CATALOGS.en);
  assert.ok(enKeys.length >= 45);
  for (const locale of SUPPORTED_LOCALES) {
    for (const key of enKeys) {
      assert.ok(LOCALE_CATALOGS[locale][key], `missing ${locale}:${key}`);
    }
  }
  assert.equal(normalizeLocale('zh_HK'), 'zh-HK');
  assert.equal(normalizeLocale('zh-Hant-TW'), 'zh-TW');
  assert.equal(normalizeLocale('zh-Hans'), 'zh-CN');
  assert.equal(normalizeLocale('pt'), 'pt-BR');
  assert.equal(normalizeLocale('ja-JP'), 'ja');
  assert.equal(tr('Activity Monitor', undefined, 'zh-CN'), '活动监视器');
  assert.equal(tr('Activity Monitor', undefined, 'zh-HK'), '活動監視器');
  assert.equal(tr('Copied PID {pid}.', { pid: 42 }, 'ja'), 'PID 42 をコピーしました。');
  const kw = localizedKeywords(['act'], 'launcher.keywords.activity_monitor', 'zh-CN');
  assert.ok(kw.includes('act'));
  assert.ok(kw.length > 1);
});
