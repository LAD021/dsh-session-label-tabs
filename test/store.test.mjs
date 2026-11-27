// 标签存储的纯函数测试：不需要 DSH、不需要 SQLite。
import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, emptyState, releaseDue, isUserPrompt, pinsNeedSettle, settlePins } from '../lib/store.js';

const base = () => ({ ...emptyState(), tags: [
  { id: 't1', name: '实验主线', color: '#AF52DE', icon: '' },
  { id: 't2', name: '小任务', color: '#34C759', icon: '' },
  { id: 't3', name: '等待中', color: '#E5CECD', icon: '' },
], assignments: { 'session-a': ['t1'], 'session-b': ['t1', 't2'] } });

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

test('snooze / unsnooze：写进 snoozes，解除时搬进 released', () => {
  const until = Date.now() + 3600000;
  const snoozed = reduce(base(), { op: 'snooze', sessionId: 'session-a', until });
  assert.deepEqual(snoozed.snoozes, { 'session-a': until });
  const cleared = reduce(snoozed, { op: 'unsnooze', sessionId: 'session-a' });
  assert.deepEqual(cleared.snoozes, {});
  assert.equal(typeof cleared.released['session-a'], 'number');
});

test('snooze 拒绝过去的时间', () => {
  assert.throws(() => reduce(base(), { op: 'snooze', sessionId: 'session-a', until: 1 }));
});

test('unsnooze responded：用户一回话就解除的，不挂「刚解除」标记', () => {
  const until = Date.now() + 3600000;
  const snoozed = reduce(base(), { op: 'snooze', sessionId: 'session-a', until });
  const talked = reduce(snoozed, { op: 'unsnooze', sessionId: 'session-a', responded: true });
  assert.deepEqual(talked.snoozes, {});
  assert.equal(talked.released['session-a'], undefined);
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

test('pinsNeedSettle：置顶块里「等待中」排在普通置顶前面才需要重排', () => {
  const waiting = new Set(['w1', 'w2']);
  assert.equal(pinsNeedSettle(['w1', 'a', 'b'], waiting), true);
  assert.equal(pinsNeedSettle(['a', 'w1', 'b', 'w2'], waiting), true);
  assert.equal(pinsNeedSettle(['a', 'b', 'w1', 'w2'], waiting), false);
  assert.equal(pinsNeedSettle(['w1', 'w2'], waiting), false);
  assert.equal(pinsNeedSettle(['a', 'b'], waiting), false);
});

test('settlePins：普通置顶从下往上逐个重新置顶（相对顺序不变），等待中的留在末尾；已合规不写', async () => {
  const state = { ...emptyState(), tags: [{ id: 't-wait', name: '等待中', color: '#E5CECD' }], assignments: { w1: ['t-wait'], w2: ['t-wait'] } };
  const calls = [];
  // 模拟宿主：新置顶排最前
  let pinned = ['w1', 'a', 'b', 'w2'];
  const controller = {
    async unpinSession({ sessionId }) { calls.push('unpin:' + sessionId); pinned = pinned.filter(id => id !== sessionId); },
    async pinSession({ sessionId }) { calls.push('pin:' + sessionId); pinned = [sessionId, ...pinned]; },
  };
  assert.equal(await settlePins(controller, pinned, state), true);
  assert.deepEqual(calls, ['unpin:b', 'pin:b', 'unpin:a', 'pin:a']);
  assert.deepEqual(pinned, ['a', 'b', 'w1', 'w2']);
  calls.length = 0;
  assert.equal(await settlePins(controller, pinned, state), false);
  assert.deepEqual(calls, []);
});

test('releaseDue：到期的搬进 released（记原定解锁时刻），没到期的原样返回', () => {
  const first = Date.now() + 3600000, second = first + 4000;
  const snoozed = reduce(
    reduce(base(), { op: 'snooze', sessionId: 'session-a', until: first }),
    { op: 'snooze', sessionId: 'session-b', until: second },
  );
  // 没到期：引用不变，不产生写入
  assert.equal(releaseDue(snoozed, first - 1), snoozed);
  // a 到点、b 没到点
  const released = releaseDue(snoozed, first);
  assert.deepEqual(released.snoozes, { 'session-b': second });
  assert.deepEqual(released.released, { 'session-a': first });
  assert.equal(released.revision, snoozed.revision + 1);
  // 原状态不被改动
  assert.deepEqual(snoozed.snoozes, { 'session-a': first, 'session-b': second });
});

test('releaseDue：到期后再压制会清掉旧的 released', () => {
  const first = Date.now() + 3600000;
  const snoozed = reduce(base(), { op: 'snooze', sessionId: 'session-a', until: first });
  const released = releaseDue(snoozed, first + 1);
  assert.ok('session-a' in released.released);
  const again = reduce(released, { op: 'snooze', sessionId: 'session-a', until: first + 99999 });
  assert.equal(again.released['session-a'], undefined);
  assert.deepEqual(again.snoozes, { 'session-a': first + 99999 });
});
