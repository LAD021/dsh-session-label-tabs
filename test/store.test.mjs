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

// ── 文件夹（工作区）自己的那一层：标签、雪藏、置顶（v1.4.0）──────────────────────────
// 工作区 id 是 UUID（36 位），和会话 id 一样不收短的
const WA = 'ws-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', WB = 'ws-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('文件夹标签：folderTags 写手动列表（空列表也是手动）；folderAuto 改回自动汇总；清空的文件夹不留空壳', () => {
  const initial = base();
  assert.equal('folders' in initial, false, '老库没有 folders 这一块');
  const manual = reduce(initial, { op: 'folderTags', workspaceId: WA, tagIds: ['t2', 't1', 't2'] });
  assert.deepEqual(manual.folders, { [WA]: { tags: ['t2', 't1'] } });
  assert.equal('folders' in initial, false, '不改写传入的旧状态');
  const empty = reduce(manual, { op: 'folderTags', workspaceId: WB, tagIds: [] });
  assert.deepEqual(empty.folders[WB], { tags: [] }, '空列表 = 手动设成「一个都不要」，不是自动汇总');
  const back = reduce(empty, { op: 'folderAuto', workspaceId: WA });
  assert.deepEqual(back.folders, { [WB]: { tags: [] } }, 'WA 改回自动汇总后清掉；WB 仍是手动空列表');
  const none = reduce(back, { op: 'folderAuto', workspaceId: WB });
  assert.equal('folders' in none, false, '都清空后不留 folders 空对象');
  // 校验：标签必须存在、tagIds 必须是数组、工作区 id 不收短的
  assert.throws(() => reduce(initial, { op: 'folderTags', workspaceId: WA, tagIds: ['nope'] }));
  assert.throws(() => reduce(initial, { op: 'folderTags', workspaceId: WA, tagIds: 't1' }), /tagIds/);
  assert.throws(() => reduce(initial, { op: 'folderTags', workspaceId: 'ws-short', tagIds: [] }), /工作区 ID/);
});

test('删除标签时，文件夹手动列表里的它一并摘掉', () => {
  const manual = reduce(base(), { op: 'folderTags', workspaceId: WA, tagIds: ['t1', 't2'] });
  const removed = reduce(manual, { op: 'remove', id: 't1' });
  assert.deepEqual(removed.folders[WA], { tags: ['t2'] });
  assert.equal(removed.tags.some(tag => tag.id === 't1'), false);
});

test('文件夹雪藏：folderSnooze / folderUnsnooze；到期在 releaseDue 里直接清掉（文件夹不挂「刚解除」标记）', () => {
  const now = Date.now(), until = now + 3600000;
  const held = reduce(base(), { op: 'folderSnooze', workspaceId: WA, until, note: '  等评审  ' });
  assert.deepEqual(held.folders[WA], { snooze: until, note: '等评审' });
  const forever = reduce(held, { op: 'folderSnooze', workspaceId: WB, until: FOREVER + 12345 });
  assert.equal(forever.folders[WB].snooze, FOREVER, '超过 FOREVER 的一律记成 FOREVER');
  assert.equal(forever.folders[WA].note, '等评审');
  const cleared = reduce(forever, { op: 'folderUnsnooze', workspaceId: WA });
  assert.deepEqual(cleared.folders, { [WB]: { snooze: FOREVER } }, '解除时连同原因清掉，空壳不留');
  // 到期：会话的搬进 released，文件夹的直接清；没到期的不动
  assert.equal(releaseDue(forever, until - 1), forever);
  const swept = releaseDue(forever, until);
  assert.deepEqual(swept.folders, { [WB]: { snooze: FOREVER } });
  assert.deepEqual(swept.released, {}, '没有到期的会话雪藏时不往 released 里搬');
  assert.equal(swept.revision, forever.revision + 1);
  // 校验：过去的时间不收、原因太长截到 200、原因必须是字符串
  assert.throws(() => reduce(base(), { op: 'folderSnooze', workspaceId: WA, until: 1 }), /将来/);
  assert.equal(reduce(base(), { op: 'folderSnooze', workspaceId: WA, until, note: '长'.repeat(300) }).folders[WA].note.length, 200);
  assert.throws(() => reduce(base(), { op: 'folderSnooze', workspaceId: WA, until, note: 5 }), /note/);
});

test('文件夹置顶：folderPin 写 / 撤；和标签、雪藏存在同一个文件夹条目里', () => {
  const pinned = reduce(base(), { op: 'folderPin', workspaceId: WA, pinned: true });
  assert.deepEqual(pinned.folders, { [WA]: { pinned: true } });
  const both = reduce(reduce(pinned, { op: 'folderTags', workspaceId: WA, tagIds: ['t1'] }), { op: 'folderPin', workspaceId: WA, pinned: false });
  assert.deepEqual(both.folders[WA], { tags: ['t1'] }, '取消置顶不动标签');
  assert.equal('folders' in reduce(pinned, { op: 'folderPin', workspaceId: WA, pinned: false }), false);
  assert.throws(() => reduce(base(), { op: 'folderPin', workspaceId: WA, pinned: 'yes' }), /布尔/);
});

// ── 会话级覆盖（overrides）：会话自己改过分组就以自己为准，覆盖所在文件夹的手动标签（v1.7.11）──
test('会话自己改分组：assign 分组时置覆盖标记；颜色标签不动；clear / followFolder 撤掉', () => {
  const S = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const s2 = { ...base(), tags: [...base().tags, { id: 't4', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true }] };
  const grouped = reduce(s2, { op: 'assign', id: 't2', sessionId: S, enabled: true });
  assert.deepEqual(grouped.overrides, { [S]: true }, '打分组：这个会话以自己为准');
  assert.deepEqual(grouped.assignments[S], ['t1', 't2']);
  // 颜色标签（showInSidebar:false）不算分组：不置覆盖
  const s3 = { ...s2, assignments: {} };
  const colored = reduce(s3, { op: 'assign', id: 't4', sessionId: S, enabled: true });
  assert.equal('overrides' in colored, false, '颜色标签不置覆盖');
  assert.deepEqual(colored.assignments[S], ['t4']);
  // 取掉分组也算「会话自己改过」：仍然置覆盖
  const ungrouped = reduce(grouped, { op: 'assign', id: 't2', sessionId: S, enabled: false });
  assert.deepEqual(ungrouped.overrides, { [S]: true }, '去掉分组也是会话自己的决定');
  // followFolder：撤掉覆盖；没有覆盖了不留空对象
  const followed = reduce(grouped, { op: 'followFolder', sessionId: S });
  assert.equal('overrides' in followed, false, '改回跟随文件夹，不留空 overrides');
  assert.deepEqual(followed.assignments[S], ['t1', 't2'], '自己的标签本身不删');
  // clear：清掉自己的标签，覆盖也一并撤掉
  const cleared = reduce(grouped, { op: 'clear', sessionId: S });
  assert.equal('overrides' in cleared, false);
  assert.equal(S in cleared.assignments, false);
  // 校验：会话 id 太短不收
  assert.throws(() => reduce(base(), { op: 'followFolder', sessionId: 'session-1' }), /会话 ID 太短/);
});

test('删除标签：删掉的是某个会话唯一的分组时，它的覆盖标记一并撤掉；还有别的分组就保留', () => {
  const S = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const only = reduce({ ...base(), assignments: { [S]: [] } }, { op: 'assign', id: 't2', sessionId: S, enabled: true });
  assert.deepEqual(only.overrides, { [S]: true });
  const gone = reduce(only, { op: 'remove', id: 't2' });
  assert.equal('overrides' in gone, false, '唯一的分组被删了：覆盖标记撤掉，回到跟随文件夹');
  assert.equal(S in gone.assignments, false);
  // 会话还有别的分组（t1）：删掉 t2 后覆盖还在
  const both = reduce({ ...base(), assignments: { [S]: [] } }, { op: 'assign', id: 't1', sessionId: S, enabled: true });
  const more = reduce(both, { op: 'assign', id: 't2', sessionId: S, enabled: true });
  const kept = reduce(more, { op: 'remove', id: 't2' });
  assert.deepEqual(kept.overrides, { [S]: true }, '还留着自己的分组 t1：覆盖保留');
  assert.deepEqual(kept.assignments[S], ['t1']);
});

test('在会话上新建分组并打标：置覆盖标记；新建颜色标签不置', () => {
  const S = 'session-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const made = reduce(base(), { op: 'create', name: '新分组', color: '#60A5FA', showInSidebar: true, showColor: false, sessionId: S }, () => 't9');
  assert.deepEqual(made.overrides, { [S]: true });
  const label = reduce(base(), { op: 'create', name: '新标签', color: '#FF3B30', showInSidebar: false, showColor: true, sessionId: S }, () => 't9');
  assert.equal('overrides' in label, false);
});

test('进度条统计范围：默认 pinned（只统计置顶会话），可设 active / all，拒绝非法值', () => {
  assert.equal(emptyState().progress, 'pinned');
  assert.equal(reduce(base(), { op: 'progress', value: 'all' }).progress, 'all');
  assert.equal(reduce(base(), { op: 'progress', value: 'active' }).progress, 'active');
  assert.equal(reduce(base(), { op: 'progress', value: 'pinned' }).progress, 'pinned');
  assert.throws(() => reduce(base(), { op: 'progress', value: 'nope' }), /进度条统计范围/);
  assert.throws(() => reduce(base(), { op: 'progress', value: 1 }), /进度条统计范围/);
});
