// 标签存储的纯函数测试：不需要 DSH、不需要 SQLite。
import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, emptyState, releaseDue, isUserPrompt, arrangePins } from '../lib/store.js';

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

function fakeHost(initial) {
  // 模拟宿主：新置顶排最前
  const host = { pinned: initial.slice(), calls: [] };
  host.controller = {
    async unpinSession({ sessionId }) { host.calls.push('unpin:' + sessionId); host.pinned = host.pinned.filter(id => id !== sessionId); },
    async pinSession({ sessionId }) { host.calls.push('pin:' + sessionId); host.pinned = [sessionId, ...host.pinned]; },
  };
  return host;
}

test('arrangePins：已经是想要的顺序就不写', async () => {
  const host = fakeHost(['a', 'b', 'c']);
  assert.equal(await arrangePins(host.controller, host.pinned, ['a', 'b', 'c']), false);
  assert.deepEqual(host.calls, []);
});

test('arrangePins：只把必须挪动的会话从后往前逐个「取消置顶再置顶」', async () => {
  // 「等待中」的 w1 要沉底：w1 本来就在最前且没有别的可保留 → 整块都要重排，从目标的末尾开始
  const host = fakeHost(['w1', 'a', 'b', 'c']);
  assert.equal(await arrangePins(host.controller, host.pinned, ['a', 'b', 'c', 'w1']), true);
  assert.deepEqual(host.calls, ['unpin:c', 'pin:c', 'unpin:b', 'pin:b', 'unpin:a', 'pin:a']);
  assert.deepEqual(host.pinned, ['a', 'b', 'c', 'w1']);

  // 只换了上面两个：c、d 在下面已经是这个相对顺序，不动
  const other = fakeHost(['a', 'b', 'c', 'd']);
  assert.equal(await arrangePins(other.controller, other.pinned, ['b', 'a', 'c', 'd']), true);
  assert.deepEqual(other.calls, ['unpin:b', 'pin:b'], '只需把 b 重新置顶');
  assert.deepEqual(other.pinned, ['b', 'a', 'c', 'd']);

  // 两个互换：只需把要到最前的那个重新置顶
  const two = fakeHost(['a', 'b']);
  await arrangePins(two.controller, two.pinned, ['b', 'a']);
  assert.deepEqual(two.calls, ['unpin:b', 'pin:b']);
  assert.deepEqual(two.pinned, ['b', 'a']);
});

test('arrangePins：order 里不是置顶的 id 忽略；没提到的置顶保持原相对顺序排在最后', async () => {
  const host = fakeHost(['x', 'y', 'z']);
  await arrangePins(host.controller, host.pinned, ['nope', 'z', 'x']);
  assert.deepEqual(host.pinned, ['z', 'x', 'y']);
});

test('arrangePins：取消置顶后置顶失败会再试一次；连着失败就抛出，不悄悄吞掉', async () => {
  const host = fakeHost(['a', 'b']);
  const pin = host.controller.pinSession;
  let fails = 1;
  host.controller.pinSession = async args => { if (fails-- > 0) throw new Error('disk'); return pin(args); };
  await arrangePins(host.controller, host.pinned, ['b', 'a']);
  assert.deepEqual(host.pinned, ['b', 'a'], '第一次置顶失败、重试成功，b 没有掉出置顶块');

  const stubborn = fakeHost(['a', 'b']);
  stubborn.controller.pinSession = async () => { throw new Error('disk'); };
  await assert.rejects(arrangePins(stubborn.controller, stubborn.pinned, ['b', 'a']), /disk/);
  assert.deepEqual(stubborn.pinned, ['a'], '两次都失败：b 已取消置顶，错误抛给调用方');
});
