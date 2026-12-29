// 默认配置 + 配置文件应用逻辑的测试：不需要 DSH，也不碰真实数据库。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyState, reduce } from '../lib/store.js';
import { applyConfig } from '../index.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test('仓库里带着默认配置，且是合法 JSON', async () => {
  const raw = await readFile(join(root, 'labels.config.default.json'), 'utf8');
  const config = JSON.parse(raw);
  assert.ok(Array.isArray(config.order), 'order 应为数组');
  assert.equal(typeof config.style, 'object');
  for (const [, spec] of Object.entries(config.style)) {
    assert.match(String(spec.color), /^#[0-9A-F]{6}$/i, '颜色必须是 #RRGGBB');
  }
});

test('包清单里带上了默认配置文件', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('labels.config.default.json'), 'files 里要包含默认配置，否则发出去没有它');
});

function fakeStore() {
  let state = {
    ...emptyState(),
    tags: [
      { id: 't1', name: '等待中', color: '#E5CECD', icon: '' },
      { id: 't2', name: '小任务', color: '#34C759', icon: '' },
      { id: 't3', name: '实验主线', color: '#AF52DE', icon: '' },
    ],
    assignments: {},
  };
  return {
    snapshot: () => structuredClone(state),
    mutate(command) { state = reduce(state, command); return structuredClone(state); },
    read: () => state,
  };
}

test('applyConfig 按默认配置改顺序、颜色、图标，并记下指纹', async () => {
  const store = fakeStore();
  const dir2 = await mkdtemp(join(tmpdir(), 'labels-config-'));
  const file = join(dir2, 'labels.config.json');
  await writeFile(file, await readFile(join(root, 'labels.config.default.json'), 'utf8'), 'utf8');

  const config = JSON.parse(await readFile(join(root, 'labels.config.default.json'), 'utf8'));
  const applied = applyConfig(store, file);
  assert.equal(applied, true, '首次应用应返回 true');
  const state = store.read();
  // 期望值从默认配置推出来，改色板/顺序时不需要再改测试。
  const present = new Set(state.tags.map(tag => tag.name));
  const expected = [
    ...config.order.filter(name => present.has(name)),
    ...['等待中', '小任务', '实验主线'].filter(name => !config.order.includes(name)),
  ];
  assert.deepEqual(state.tags.map(tag => tag.name), expected, '顺序应按 order 重排，未列出的留在后面');
  for (const tag of state.tags) {
    const want = config.style?.[tag.name];
    if (want?.icon !== undefined) assert.equal(tag.icon, want.icon, tag.name + ' 的图标应来自默认配置');
    if (want?.color) assert.equal(tag.color, want.color.toUpperCase(), tag.name + ' 的颜色应来自默认配置');
  }
  assert.ok(state.config?.hash, '应记下配置指纹');
});

test('同样的配置内容只应用一次', async () => {
  const store = fakeStore();
  const dir2 = await mkdtemp(join(tmpdir(), 'labels-config-'));
  const file = join(dir2, 'l.json');
  await writeFile(file, JSON.stringify({ order: ['小任务'], style: { '等待中': { icon: '⏳' } } }), 'utf8');
  assert.equal(applyConfig(store, file), true);
  assert.equal(applyConfig(store, file), false, '同一内容不应重复应用');
});

test('旧版本读过的配置仍能应用新开关，等待中不受影响', async () => {
  const store = fakeStore();
  const file = join(await mkdtemp(join(tmpdir(), 'labels-config-')), 'labels.config.json');
  const raw = JSON.stringify({ style: {
    '等待中': { showColor: false, showInSidebar: false },
    '小任务': { showColor: false, showInSidebar: true },
    '实验主线': { showInSidebar: false, showColor: true },
  } });
  const { createHash } = await import('node:crypto');
  store.mutate({ op: 'config', hash: createHash('sha1').update(raw).digest('hex') });
  await writeFile(file, raw, 'utf8');
  assert.equal(applyConfig(store, file), true);
  const [waiting, group, colored] = store.read().tags;
  assert.deepEqual([waiting.showInSidebar, waiting.showColor], [undefined, undefined]);
  assert.deepEqual([group.showInSidebar, group.showColor], [true, false]);
  assert.deepEqual([colored.showInSidebar, colored.showColor], [false, true]);
  assert.equal(applyConfig(store, file), false);
});

test('配置里的坏颜色不会打断其它项', async () => {
  const store = fakeStore();
  const dir2 = await mkdtemp(join(tmpdir(), 'labels-config-'));
  const file = join(dir2, 'l.json');
  await writeFile(file, JSON.stringify({ style: { '等待中': { color: 'not-a-color', icon: '⏳' }, '小任务': { color: '#112233' } } }), 'utf8');
  applyConfig(store, file);
  const state = store.read();
  assert.equal(state.tags.find(tag => tag.name === '等待中').icon, '⏳', '坏颜色不该连累图标');
  assert.equal(state.tags.find(tag => tag.name === '小任务').color, '#112233');
});

test('配置可以带 progress（进度条统计范围），非法值忽略', async () => {
  const store = fakeStore();
  const file = join(await mkdtemp(join(tmpdir(), 'labels-config-')), 'labels.config.json');
  await writeFile(file, JSON.stringify({ progress: 'pinned' }), 'utf8');
  assert.equal(applyConfig(store, file), true);
  assert.equal(store.read().progress, 'pinned');
  await writeFile(file, JSON.stringify({ progress: 'nope' }), 'utf8');
  applyConfig(store, file);
  assert.equal(store.read().progress, 'pinned', '非法值不改现状');
});