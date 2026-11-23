// 标签存储的纯函数测试：不需要 DSH、不需要 SQLite。
import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, emptyState } from '../lib/store.js';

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
