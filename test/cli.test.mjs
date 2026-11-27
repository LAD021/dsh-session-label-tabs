// 命令行脚本的纯函数：怎么找到服务、find 怎么挑会话和排输出。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateUrls, pickSessions, sessionRows, formatRows } from '../lib/cli.js';

/** 临时 DSH 目录，session-labels 下放给定文件。 */
function home(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-labels-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'session-labels'));
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, 'session-labels', name), typeof value === 'string' ? value : JSON.stringify(value));
  return dir;
}
const endpoint = (url, at) => ({ url, at, profile: 'x' });

test('找服务：--url 最先，其次环境变量 DSH_WEB_URL，末尾斜杠去掉', t => {
  const dir = home(t, { 'web-desktop.json': endpoint('http://127.0.0.1:1', 9) });
  assert.deepEqual(candidateUrls({ flagUrl: 'http://127.0.0.1:9/', env: { DSH_WEB_URL: 'http://127.0.0.1:8' }, home: dir }), ['http://127.0.0.1:9']);
  assert.deepEqual(candidateUrls({ env: { DSH_WEB_URL: 'http://127.0.0.1:8/' }, home: dir }), ['http://127.0.0.1:8']);
});

test('找服务：没有环境变量就读落盘文件，优先 desktop，其余按写入时间从新到旧', t => {
  const dir = home(t, {
    'web-e2e-shadow.json': endpoint('http://127.0.0.1:3', 30),
    'web-desktop.json': endpoint('http://127.0.0.1:1', 10),
    'web-other.json': endpoint('http://127.0.0.1:2', 20),
    'local.token': 'secret',
    'web-broken.json': '{not json',
  });
  assert.deepEqual(candidateUrls({ env: {}, home: dir }), ['http://127.0.0.1:1', 'http://127.0.0.1:3', 'http://127.0.0.1:2']);
  assert.deepEqual(candidateUrls({ env: {}, home: dir, profile: 'other' }), ['http://127.0.0.1:2']);
  assert.deepEqual(candidateUrls({ env: {}, home: dir, profile: 'nope' }), []);
});

test('找服务：目录不存在或一个发现文件都没有，返回空', t => {
  const dir = home(t, {});
  assert.deepEqual(candidateUrls({ env: {}, home: dir }), []);
  assert.deepEqual(candidateUrls({ env: {}, home: join(dir, 'nope') }), []);
});

test('find：按标题含关键词挑会话，不分大小写；不给关键词就全部有标题的', () => {
  const items = [{ sessionId: 'a', title: '学英语' }, { sessionId: 'b', title: '英语 学习' }, { sessionId: 'c', title: 'FSRS算法' }, { sessionId: 'd', title: '' }];
  assert.deepEqual(pickSessions(items, '英语').map(item => item.sessionId), ['a', 'b']);
  assert.deepEqual(pickSessions(items, 'fsrs').map(item => item.sessionId), ['c']);
  assert.deepEqual(pickSessions(items, '').map(item => item.sessionId), ['a', 'b', 'c']);
});

test('find 的输出：标签写成名字，带压制到几点', () => {
  const state = { tags: [{ id: 't1', name: '等待中' }], assignments: { a: ['t1', 'gone'] }, snoozes: { a: new Date(2026, 10, 27, 17, 0).getTime() } };
  const rows = sessionRows(state, [{ sessionId: 'a', title: '学英语', updatedAt: Date.now() - 3600000 }, { sessionId: 'b', title: '乙', updatedAt: Date.now() }]);
  assert.deepEqual(rows, [
    { sessionId: 'a', title: '学英语', updatedAt: rows[0].updatedAt, tags: ['等待中'], snoozedUntil: state.snoozes.a },
    { sessionId: 'b', title: '乙', updatedAt: rows[1].updatedAt, tags: [], snoozedUntil: null },
  ]);
  assert.deepEqual(formatRows(rows), ['a · 学英语 · 1小时前 · 等待中 · 压制到 17:00 解锁', 'b · 乙 · 0分钟前']);
});
