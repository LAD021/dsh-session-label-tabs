// 标签存储的纯函数测试：不需要 DSH、不需要 SQLite。
import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, emptyState, releaseDue, isUserPrompt, FOREVER } from '../lib/store.js';

const base = () => ({ ...emptyState(), tags: [
  { id: 't1', name: '实验主线', color: '#AF52DE', icon: '' },
  { id: 't2', name: '小任务', color: '#34C759', icon: '' },
  { id: 't3', name: '等待中', color: '#E5CECD', icon: '' },
], assignments: { 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa': ['t1'], 'session-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb': ['t1', 't2'] } });

test('style 按 name 改颜色与图标', () => {
  const next = reduce(base(), { op: 'style', name: '等待中', color: '#112233', icon: '⏳' });
  const tag = next.tags.find(t => t.id === 't3');
  assert.equal(tag.color, '#112233');
  assert.equal(tag.icon, '⏳');
});

test('style 拒绝非法颜色', () => {
  assert.throws(() => reduce(base(), { op: 'style', name: '等待中', color: 'red' }));
});

test('reorder 只把列出的往前排，其余保持相对顺序', () => {
  const next = reduce(base(), { op: 'reorder', ids: ['t3'] });
  assert.deepEqual(next.tags.map(t => t.id), ['t3', 't1', 't2']);
});

test('reorder 忽略不存在的 id', () => {
  const next = reduce(base(), { op: 'reorder', ids: ['nope', 't2'] });
  assert.deepEqual(next.tags.map(t => t.id), ['t2', 't1', 't3']);
});

test('config 记指纹并保留标签', () => {
  const next = reduce(base(), { op: 'config', hash: 'abc' });
  assert.equal(next.config.hash, 'abc');
  assert.equal(next.tags.length, 3);
});

test('create 带图标', () => {
  const next = reduce(base(), { op: 'create', name: '新标签', color: '#007AFF', icon: '⚑' }, () => 't9');
  assert.equal(next.tags.find(t => t.id === 't9').icon, '⚑');
});

test('标签的两个显示开关独立保存，改名改色时不重置关联', () => {
  const initial = base();
  const grouped = reduce(initial, { op: 'update', id: 't1', name: '实验', color: '#AF52DE', showInSidebar: true, showColor: false });
  const recolored = reduce(grouped, { op: 'update', id: 't1', name: '实验', color: '#60A5FA' });
  assert.deepEqual(recolored.tags[0], { id: 't1', name: '实验', icon: '', color: '#60A5FA', showInSidebar: true, showColor: false });
  assert.deepEqual(recolored.assignments, initial.assignments);
  const colorOnly = reduce(recolored, { op: 'create', name: '仅着色', color: '#F87171', showInSidebar: false, showColor: true }, () => 't4');
  assert.equal(colorOnly.tags[3].showInSidebar, false);
  assert.equal(colorOnly.tags[3].showColor, true);
  assert.throws(() => reduce(initial, { op: 'style', id: 't1', showColor: 'false' }), /布尔值/);
  assert.throws(() => reduce(initial, { op: 'style', id: 't3', showInSidebar: false }), /等待中/);
  assert.throws(() => reduce(initial, { op: 'update', id: 't3', name: '换名', color: '#60A5FA' }), /等待中/);
  assert.throws(() => reduce(grouped, { op: 'update', id: 't1', name: '实验', color: '#60A5FA', expected: { name: '实验', color: '#AF52DE', showColor: true } }), /其他窗口/);
});

test('snooze / unsnooze：写进 snoozes，解除时搬进 released', () => {
  const until = Date.now() + 3600000;
  const snoozed = reduce(base(), { op: 'snooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', until });
  assert.deepEqual(snoozed.snoozes, { 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa': until });
  const cleared = reduce(snoozed, { op: 'unsnooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  assert.deepEqual(cleared.snoozes, {});
  assert.equal(typeof cleared.released['session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], 'number');
});

test('永久压制：FOREVER 不自动解锁，原因单独存，解除时一起清', () => {
  const held = reduce(base(), { op: 'snooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', until: FOREVER });
  assert.equal(held.snoozes['session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], FOREVER);
  // 时间过得再久也不会被当成到期：releaseDue 只放行「until 不大于 now」的。
  assert.equal(releaseDue(held, FOREVER - 1), held);
  const noted = reduce(held, { op: 'note', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', text: '等着，别动' });
  assert.deepEqual(noted.notes, { 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa': '等着，别动' });
  const cleared = reduce(noted, { op: 'note', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', text: '' });
  assert.deepEqual(cleared.notes, {});
});

test('snooze 拒绝过去的时间', () => {
  assert.throws(() => reduce(base(), { op: 'snooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', until: 1 }));
});

test('unsnooze responded：用户一回话就解除的，不挂「刚解除」标记', () => {
  const until = Date.now() + 3600000;
  const snoozed = reduce(base(), { op: 'snooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', until });
  const talked = reduce(snoozed, { op: 'unsnooze', sessionId: 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', responded: true });
  assert.deepEqual(talked.snoozes, {});
  assert.equal(talked.released['session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], undefined);
});

test('isUserPrompt：只认真人发言，系统注入的不算', () => {
  const prompt = { type: 'user/message', data: { source: { kind: 'user' }, content: [] } };
  assert.equal(isUserPrompt(prompt), true);
  assert.equal(isUserPrompt({ type: 'user/message', data: { source: { kind: 'time-context', form: 'snapshot' } } }), false);
  assert.equal(isUserPrompt({ type: 'user/message', data: { source: { kind: 'model-selection' } } }), false);
  assert.equal(isUserPrompt({ type: 'user/message', data: {} }), false);
  assert.equal(isUserPrompt({ type: 'assistant/message', data: { source: { kind: 'user' } } }), false);
  assert.equal(isUserPrompt(undefined), false);
});
test('会话 ID 太短不收：截坏的 id（"s"、"2"、"session-1"）写不进库', () => {
  for (const bad of ['s', '2', 'session-1', 'session-aaaaaaaa']) {
    assert.throws(() => reduce(base(), { op: 'assign', id: 't1', sessionId: bad, enabled: true }), /会话 ID 太短/);
    assert.throws(() => reduce(base(), { op: 'snooze', sessionId: bad, until: FOREVER }), /会话 ID 太短/);
  }
  const good = 'session-cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  assert.deepEqual(reduce(base(), { op: 'assign', id: 't1', sessionId: good, enabled: true }).assignments[good], ['t1']);
});
