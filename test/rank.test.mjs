// 排序规则模块（lib/rank.js）的行为测试，以及「客户端内联的那份 == 这个文件」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankSessions, rankPinned, runningIds, RUNNING_GRACE_MS, activeSnoozes, nextUnlock, unlockLabel, FOREVER, countable, sessionBand, rankFolders,
  folderState, folderHeldUntil, folderManualTags, withFolderSnoozes, effectiveSnoozes, folderTagIds, sessionTagIds,
  isWaiting, tagKind, isGroupTag, showInSidebar, showColor, isGroupId, hasGroupTag, sessionOverridden, applyTagAssignment,
  PROGRESS_SCOPES, DEFAULT_PROGRESS } from '../lib/rank.js';

const item = (sessionId, updatedAt, blank = false) => ({ sessionId, updatedAt, blank });
const NOW = 1_000_000;

test('单列表：没在跑的（旧→新）→ 正在跑 → 被雪藏（先解锁在前）→ 等待中（旧→新）；置顶与空会话不排', () => {
  const items = [
    item('pin', 9), item('blank', 9, true),
    item('rest-new', 800), item('rest-old', 100), item('spin', 700), item('me', 600),
    item('hold-late', 500), item('hold-early', 900), item('wait-new', 400), item('wait-old', 50),
  ];
  const out = rankSessions({ items, pinned: ['pin'], waiting: new Set(['wait-new', 'wait-old']),
    snoozes: { 'hold-early': NOW + 1000, 'hold-late': NOW + 5000 }, running: new Set(['spin']), now: NOW });
  // hold-early 最新但先解锁，所以排在 hold-late 前：被雪藏的按解锁时间，不按活跃时间。
  // 正在跑的（spin）沉到普通段末尾：一旦在运行就往下排。
  assert.deepEqual(out, ['rest-old', 'me', 'rest-new', 'spin', 'hold-early', 'hold-late', 'wait-old', 'wait-new']);
});

test('永久压制：显示「永久」，不参与定时解锁，但仍沉在雪藏段', () => {
  assert.equal(unlockLabel(FOREVER), '（永久雪藏）');
  assert.equal(nextUnlock({ a: FOREVER }, 1), 0, '永久压制不该定时唤醒');
  assert.equal(nextUnlock({ a: FOREVER, b: 5 }, 1), 5);
  const out = rankSessions({ items: [item('a', 100), item('b', 200)], snoozes: { a: FOREVER }, now: 1 });
  assert.deepEqual(out, ['b', 'a'], '被压制的沉到雪藏段');
});

test('被压制的会话不进进度条统计，但仍在侧栏里', () => {
  const visible = ['a', 'b', 'c'];
  const kept = [...countable(visible, { b: NOW + 1000, c: FOREVER }, NOW)];
  assert.deepEqual(kept, ['a'], '定时的和永久的都排除');
  assert.deepEqual([...countable(visible, {}, NOW)], ['a', 'b', 'c'], '没压制的一个都不少');
  assert.deepEqual([...countable(visible, { b: NOW - 1 }, NOW)], ['a', 'b', 'c'], '过期的不再排除');
});

test('段内越久没动越靠上；停在等你回答上的会话不置顶、照常按时间排；回合进行中算正在跑（沉底）', () => {
  const items = [item('a', 300), item('b', 100), item('c', 200), item('d', 50), item('e', 20)];
  const out = rankSessions({ items, running: runningIds({ d: { pendingInteraction: 'x' }, e: { running: true } }, undefined, NOW), now: NOW });
  // d（等你回答）、b、c、a 都没在跑，按旧→新；e 正在跑排最后
  assert.deepEqual(out, ['d', 'b', 'c', 'a', 'e']);
});

test('正在跑只看回合是否在飞：目标 active 但没在跑的会话，照上次发言时间排', () => {
  // 用户 2026-11-27：「如果目标停下来，他的排序还是按照他侧边写的上次 touch 时间」；
  // 当晚的截图：目标 active、四小时没动的「数字后端学习」被夹在两个「刚刚」中间。
  const T = NOW + 5 * 3600_000;
  const items = [item('收集箱', T - 20_000), item('数字后端学习', T - 4 * 3600_000), item('版图领域调研', T - 30_000)];
  // 都没在飞：全是「没在跑的」，四小时前那行排在两个「刚刚」上面
  assert.deepEqual(rankSessions({ items, now: T }), ['数字后端学习', '版图领域调研', '收集箱']);
  // 版图领域调研的回合在飞：沉到最后；数字后端学习不因为在目标模式里而跟着下去
  assert.deepEqual(rankSessions({ items, running: runningIds({ 版图领域调研: { running: true } }, undefined, T), now: T }), ['数字后端学习', '收集箱', '版图领域调研']);
});

test('runningIds：回合在飞的，加上刚停不到 3 秒的（跨过目标一轮接一轮的空档）；过了就不算', () => {
  const ranAt = new Map([['just-stopped', NOW - 2000], ['stopped', NOW - 5000], ['spin', NOW - 1000]]);
  assert.deepEqual([...runningIds({}, ranAt, NOW)], ['just-stopped', 'spin'], '刚停的还在正在跑里，不闪');
  // 用户 2026-11-27：正在跑的一组、不在跑的一组；停了就弹回来，再跑再压下去，不留长余量
  assert.deepEqual([...runningIds({}, ranAt, NOW + 3000)], [], '过了余量就不算在跑');
  assert.deepEqual([...runningIds({ live: { running: true }, off: { running: false } }, ranAt, NOW + 3000)], ['live'], '在飞的算');
  assert.deepEqual([...runningIds()], []);
});

test('到点的雪藏不算雪藏：回普通段原位；压着的按解锁时间先后', () => {
  const items = [item('old', 100), item('mid', 300), item('x', 200), item('y', 250)];
  const snoozes = { x: NOW + 10_000, y: NOW + 30_000 };
  // 都压着：x 先解锁，排在 y 前
  assert.deepEqual(rankSessions({ items, snoozes, now: NOW }), ['old', 'mid', 'x', 'y']);
  // x 到点：回普通段（比 mid 旧，所以排在 mid 前）；y 还压着
  assert.deepEqual(rankSessions({ items, snoozes, now: NOW + 10_000 }), ['old', 'x', 'mid', 'y']);
  // 都到点：全部按活跃时间
  assert.deepEqual(rankSessions({ items, snoozes, now: NOW + 30_000 }), ['old', 'x', 'y', 'mid']);
});

test('activeSnoozes / nextUnlock：只看没到期的', () => {
  const snoozes = { live: NOW + 5000, due: NOW - 1, junk: 'abc' };
  assert.deepEqual([...activeSnoozes(snoozes, NOW)], [['live', NOW + 5000]]);
  assert.equal(nextUnlock(snoozes, NOW), NOW + 5000);
  assert.equal(nextUnlock({ due: NOW - 1 }, NOW), 0);
  assert.equal(nextUnlock(undefined, NOW), 0);
});

test('unlockLabel：当天只写时分，跨天写 月/日 时分', () => {
  const today = new Date(); today.setHours(15, 30, 0, 0);
  assert.equal(unlockLabel(today.getTime()), '（15:30 解锁）');
  const other = new Date(today); other.setDate(other.getDate() + 1); other.setHours(9, 5, 0, 0);
  assert.equal(unlockLabel(other.getTime()), `（${other.getMonth() + 1}/${other.getDate()} 09:05 解锁）`);
});

test('按工作区分组：每个工作区各排各的，没归属的跳过', () => {
  const items = [item('a1', 300), item('a2', 100), item('b1', 50), item('lost', 9)];
  const out = rankSessions({ items, now: NOW, byWorkspace: { a1: 'wa', a2: 'wa', b1: 'wb' } });
  assert.deepEqual(out, { wa: ['a2', 'a1'], wb: ['b1'] });
});

test('客户端内联的排序模块与 lib/rank.js 一致（改了 lib/rank.js 要跑 scripts/build-client.mjs）', () => {
  // 换行符归一：克隆可能按 CRLF 检出，比较前两边都换成 LF。
  const source = readFileSync(new URL('../lib/rank.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const inlined = /\/\* RANK_MODULE_START[^\n]*\n([\s\S]*?)\n *\/\* RANK_MODULE_END \*\//.exec(client);
  assert.ok(inlined, 'client.js 里没有 RANK_MODULE 标记区');
  const expected = source.trimEnd().replace(/^export (function|const) /gm, '$1 ').split('\n').map(line => (line ? `    ${line}` : line)).join('\n');
  assert.equal(inlined[1], expected);
});

test('rankPinned：置顶块按同一套规则排（没在跑的旧→新 → 正在跑 → 被雪藏 → 等待中）；不在可见名单里的置顶排最后', () => {
  const items = [item('fresh', 900), item('old', 100), item('spin', 700), item('hold', 500), item('wait', 50), item('mid', 300)];
  // 宿主当前的置顶顺序（最近置顶在前）；ghost 不在可见名单里
  const pinned = ['spin', 'wait', 'hold', 'fresh', 'ghost', 'old', 'mid'];
  const out = rankPinned({ items, pinned, waiting: new Set(['wait']), snoozes: { hold: NOW + 5000 }, running: new Set(['spin']), now: NOW });
  assert.deepEqual(out, ['old', 'mid', 'fresh', 'spin', 'hold', 'wait', 'ghost']);
});

test('sessionBand：置顶 0 → 没在跑 1 → 正在跑 2 → 被雪藏 3 → 等待中 4；空白会话不参与', () => {
  const rule = { pinned: ['pin'], waiting: new Set(['wait']), snoozes: { hold: NOW + 5000, due: NOW - 1 }, running: new Set(['spin']), now: NOW };
  assert.equal(sessionBand(item('pin', 1), rule), 0);
  assert.equal(sessionBand(item('idle', 1), rule), 1);
  assert.equal(sessionBand(item('spin', 1), rule), 2);
  assert.equal(sessionBand(item('hold', 1), rule), 3);
  assert.equal(sessionBand(item('due', 1), rule), 1, '到期的雪藏不算雪藏');
  assert.equal(sessionBand(item('wait', 1), rule), 4);
  assert.equal(sessionBand(item('blank', 1, true), rule), undefined);
});

test('rankFolders：文件夹落在它里面最靠前的一段（置顶 → 没在跑 → 在跑 → 雪藏 → 等待中 → 空）；空文件夹保持原顺序沉底', () => {
  const items = [item('p', 900), item('idle-old', 100), item('idle-new', 950), item('spin', 700), item('hold', 500), item('wait', 50), item('blank', 9, true)];
  const byWorkspace = { p: 'w-pin', 'idle-old': 'w-idle', 'idle-new': 'w-idle', spin: 'w-run', hold: 'w-hold', wait: 'w-wait', blank: 'w-empty' };
  const order = ['w-empty', 'w-hold', 'w-run', 'w-wait', 'w-idle', 'w-pin'];
  const out = rankFolders({ items, byWorkspace, order, pinned: ['p'], waiting: new Set(['wait']), snoozes: { hold: FOREVER }, running: new Set(['spin']), now: NOW });
  assert.deepEqual(out.order, ['w-pin', 'w-idle', 'w-run', 'w-hold', 'w-wait', 'w-empty']);
  assert.deepEqual(out.bands, { 'w-pin': 0, 'w-idle': 1, 'w-run': 2, 'w-hold': 3, 'w-wait': 4, 'w-empty': 9 });
  assert.deepEqual(order, ['w-empty', 'w-hold', 'w-run', 'w-wait', 'w-idle', 'w-pin'], '不改动传入的原顺序');
});

test('rankFolders：同一段里，按落在这一段里的会话中越久没动的在前；文件夹里有没在跑的就按没在跑的那段排', () => {
  const items = [
    item('a-old', 100), item('a-spin', 990),   // w-a：没在跑的旧会话决定位置
    item('b-mid', 300),                        // w-b
    item('c-spin-old', 200), item('c-spin-new', 900), // w-c：只有在跑的，按最旧的那个排
    item('d-spin', 800),
  ];
  const byWorkspace = Object.fromEntries(items.map(entry => [entry.sessionId, entry.sessionId[0] === 'a' ? 'w-a' : 'w-' + entry.sessionId[0]]));
  const out = rankFolders({ items, byWorkspace, order: ['w-c', 'w-d', 'w-b', 'w-a'], running: new Set(['a-spin', 'c-spin-old', 'c-spin-new', 'd-spin']), now: NOW });
  assert.deepEqual(out.order, ['w-a', 'w-b', 'w-c', 'w-d']);
});

test('rankFolders：没有可见会话的文件夹都在最后、保持原顺序；order 之外的工作区不出现', () => {
  const out = rankFolders({ items: [item('x', 5)], byWorkspace: { x: 'w-x', y: 'w-not-listed' }, order: ['w-2', 'w-x', 'w-1'] });
  assert.deepEqual(out.order, ['w-x', 'w-2', 'w-1']);
});

// ── 文件夹自己的那一层（v1.4.0）──────────────────────────────────────────────────

test('有效雪藏：会话自己的和所在文件夹的取晚的；到期的文件夹雪藏不算；没有文件夹雪藏时原样返回', () => {
  const byWorkspace = { a1: 'w-a', a2: 'w-a', b1: 'w-b' };
  const folders = { 'w-a': { snooze: NOW + 5000 }, 'w-b': { snooze: NOW - 1 } };
  const own = { a1: NOW + 1000, b1: FOREVER };
  const snoozes = withFolderSnoozes(own, folders, byWorkspace);
  assert.deepEqual(snoozes, { a1: NOW + 5000, a2: NOW + 5000, b1: FOREVER }, 'a1 取晚的（文件夹的）；a2 从文件夹摊下来；b1 所在文件夹的已到期，只剩自己的永久');
  assert.equal(withFolderSnoozes(own, {}, byWorkspace), own, '没有文件夹雪藏时不产生新对象');
  assert.equal(withFolderSnoozes(own, undefined, undefined), own);
  assert.equal(folderHeldUntil(folders, 'w-a', NOW), NOW + 5000);
  assert.equal(folderHeldUntil(folders, 'w-b', NOW), 0, '到期的返回 0');
  assert.equal(folderHeldUntil(folders, 'w-none', NOW), 0);
  assert.equal(folderHeldUntil(undefined, 'w-a', NOW), 0);
  assert.equal(folderState(folders, 'w-b'), folders['w-b']);
  assert.equal(folderState(folders, 'w-none'), undefined);
  assert.deepEqual(Object.fromEntries(effectiveSnoozes(own, folders, byWorkspace, NOW)), { a1: NOW + 5000, a2: NOW + 5000, b1: FOREVER });
});

test('文件夹雪藏摊到会话上：会话沉到「雪藏」段（先解锁的在前），到期回原位；不进进度统计', () => {
  const items = [item('old', 100), item('new', 800), item('hold', 500)];
  const byWorkspace = { old: 'w-a', new: 'w-b', hold: 'w-b' };
  const folders = { 'w-a': { snooze: NOW + 3000 } };
  const snoozes = withFolderSnoozes({ hold: FOREVER }, folders, byWorkspace);
  assert.deepEqual(rankSessions({ items, snoozes, now: NOW }), ['new', 'old', 'hold']);
  assert.deepEqual(rankSessions({ items, snoozes, now: NOW + 3000 }), ['old', 'new', 'hold'], '到点回原位');
  assert.deepEqual(countable(['old', 'new', 'hold'], snoozes, NOW), ['new']);
  assert.equal(sessionBand(item('old', 100), { snoozes, now: NOW }), 3);
  assert.equal(sessionBand(item('old', 100), { snoozes, now: NOW + 3000 }), 1);
});

test('有效标签：文件夹 = 手动设的，否则里面会话标签的并集；会话 = 分组看覆盖/文件夹/自己（颜色标签永远用会话自己的）', () => {
  const tags = [
    { id: 't1', name: '一', showInSidebar: true },
    { id: 't2', name: '二', showInSidebar: true },
    { id: 't3', name: '三', showInSidebar: true },
    { id: 'c1', name: '色', showInSidebar: false, showColor: true },
  ];
  const assignments = { a1: ['t1', 't2'], a2: ['t2'], a3: [] };
  assert.deepEqual(folderTagIds({ folders: {}, assignments, workspaceId: 'w-a', sessionIds: ['a1', 'a2', 'a3'] }), ['t1', 't2'], '自动汇总：并集、去重');
  assert.deepEqual(folderTagIds({ folders: { 'w-a': { tags: ['t3', 't1'] } }, assignments, workspaceId: 'w-a', sessionIds: ['a1'] }), ['t3', 't1'], '手动设过就用手动的，不再看会话');
  assert.deepEqual(folderTagIds({ folders: { 'w-a': { tags: [] } }, assignments, workspaceId: 'w-a', sessionIds: ['a1'] }), [], '手动设成空 = 一个都不要');
  assert.equal(folderManualTags({}, 'w-a'), null);
  assert.deepEqual(folderManualTags({ 'w-a': { tags: [] } }, 'w-a'), []);
  assert.deepEqual(sessionTagIds({ tags, folders: {}, assignments, sessionId: 'a1', workspaceId: 'w-a' }), ['t1', 't2'], '文件夹自动汇总时是会话自己的');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3', 't2'] } }, assignments, sessionId: 'a1', workspaceId: 'w-a' }), ['t3', 't2'], '文件夹手动设过：就是文件夹的列表，会话自己多的（t1）不生效');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments, sessionId: 'a3', workspaceId: 'w-a' }), ['t3'], '会话自己没有标签，跟着文件夹的');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: [] } }, assignments, sessionId: 'a1', workspaceId: 'w-a' }), [], '文件夹手动清空：里面的会话算没有标签（用户 2026-12-18：「拿掉分组了怎么还在分组」）');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments, sessionId: 'a1', workspaceId: 'w-b' }), ['t1', 't2'], '别的文件夹的标签不相干');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments, sessionId: 'a1' }), ['t1', 't2'], '不知道所在文件夹就只看自己的');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3', 't3'] } }, assignments, sessionId: 'a1', workspaceId: 'w-a' }), ['t3'], '去重');
  assert.deepEqual(sessionTagIds({ tags, assignments, sessionId: 'none', workspaceId: 'w-a' }), []);
  // 改回自动汇总（folders 里不再是数组）：会话自己的标签回来，数据一直都在
  assert.deepEqual(assignments.a1, ['t1', 't2'], '收着的标签没被改');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': {} }, assignments, sessionId: 'a1', workspaceId: 'w-a' }), ['t1', 't2'], '改回自动汇总后回来');
  // 会话自己改过分组（overrides 里为 true）：以会话自己为准，覆盖所在文件夹的手动标签（用户 2026-12-30）
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments, overrides: { a1: true }, sessionId: 'a1', workspaceId: 'w-a' }), ['t1', 't2'], '会话有覆盖：不看文件夹的手动标签');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: [] } }, assignments, overrides: { a1: true }, sessionId: 'a1', workspaceId: 'w-a' }), ['t1', 't2'], '文件夹手动清空也一样被会话覆盖');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments, overrides: { a2: true }, sessionId: 'a2', workspaceId: 'w-a' }), ['t2'], '覆盖的会话只到它自己，别的会话照旧跟着文件夹');
  // 文件夹手动设过时，会话自己的颜色标签永远生效、叠加在文件夹的标签后面
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments: { a4: ['t1', 'c1'] }, sessionId: 'a4', workspaceId: 'w-a' }), ['t3', 'c1'], '文件夹的分组 + 自己的颜色标签 c1');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: [] } }, assignments: { a4: ['t1', 'c1'] }, sessionId: 'a4', workspaceId: 'w-a' }), ['c1'], '文件夹清空分组，颜色标签还在');
  assert.deepEqual(sessionTagIds({ tags, folders: { 'w-a': { tags: ['t3'] } }, assignments: { a4: ['t1', 'c1'] }, overrides: { a4: true }, sessionId: 'a4', workspaceId: 'w-a' }), ['t1', 'c1'], '有覆盖时全按自己的（分组 + 颜色标签）');
});

test('标签类别规则只有一份：tagKind / isGroupTag / showColor / isGroupId / hasGroupTag / sessionOverridden', () => {
  const group = { id: 'g', name: '分组', showInSidebar: true, showColor: true };
  const label = { id: 'l', name: '标签', showInSidebar: false, showColor: true };
  const waiting = { id: 'w', name: '等待中', showInSidebar: false };
  assert.equal(tagKind(group), 'group');
  assert.equal(tagKind(label), 'label');
  assert.equal(tagKind(waiting), 'group', '「等待中」固定算分组');
  assert.equal(showInSidebar(group), true);
  assert.equal(showInSidebar(label), false);
  assert.equal(showColor(group), false, '分组不带颜色（库里残留 showColor 不算）');
  assert.equal(showColor(label), true);
  assert.equal(showColor({ ...label, showColor: false }), false);
  assert.equal(isGroupTag(group), true);
  assert.equal(isGroupTag(label), false);
  assert.equal(isGroupId([group, label], 'g'), true);
  assert.equal(isGroupId([group, label], 'l'), false);
  assert.equal(isGroupId([group], 'nope'), false);
  assert.equal(hasGroupTag([group, label], ['g', 'l']), true);
  assert.equal(hasGroupTag([group, label], ['l']), false);
  assert.equal(sessionOverridden({ a: true }, 'a'), true);
  assert.equal(sessionOverridden(undefined, 'a'), false);
  assert.deepEqual(PROGRESS_SCOPES, ['pinned', 'active', 'all']);
  assert.equal(DEFAULT_PROGRESS, 'pinned', '进度条默认只统计置顶会话');
});

test('applyTagAssignment：打 / 去分组置会话级覆盖；颜色标签不动覆盖；不改原对象；不产生空 overrides', () => {
  const tags = [
    { id: 'g', name: '分组', showInSidebar: true },
    { id: 'c', name: '标签', showInSidebar: false, showColor: true },
  ];
  const base = { tags, assignments: { s1: ['c'] }, overrides: {} };
  const grouped = applyTagAssignment(base, 's1', 'g', true);
  assert.deepEqual(grouped.assignments.s1, ['c', 'g']);
  assert.deepEqual(grouped.overrides, { s1: true });
  assert.deepEqual(base.assignments, { s1: ['c'] }, '原对象不被改');
  assert.equal('overrides' in applyTagAssignment(base, 's1', 'c', true), false, '颜色标签不置覆盖，也不留空 overrides');
  assert.deepEqual(applyTagAssignment(base, 's1', 'c', false).assignments, {}, '去掉最后一个标签后不留空键');
  assert.deepEqual(applyTagAssignment(grouped, 's1', 'g', false).overrides, { s1: true }, '去掉分组也是会话自己的决定，覆盖保留');
});

test('rankFolders：文件夹自己置顶的排在所有文件夹前面；自己雪藏的落在「雪藏」段，里面的会话不再决定它在哪一段', () => {
  const items = [item('p', 900), item('x', 100), item('y', 800), item('z', 50)];
  const byWorkspace = { p: 'w-pin-session', x: 'w-held', y: 'w-pinned', z: 'w-run' };
  const order = ['w-held', 'w-pin-session', 'w-pinned', 'w-run', 'w-held-forever', 'w-empty'];
  const folders = { 'w-pinned': { pinned: true }, 'w-held': { snooze: NOW + 2000 }, 'w-held-forever': { snooze: FOREVER }, 'w-run': { pinned: true } };
  const out = rankFolders({ items, byWorkspace, order, pinned: ['p'], running: new Set(['z']), now: NOW, folders });
  // 「雪藏」段里和别的段一样按越久没动越靠上（不按解锁时间）：没有会话的 w-held-forever 排最前，有 x（100）的 w-held 随后
  assert.deepEqual(out.order, ['w-pinned', 'w-run', 'w-pin-session', 'w-held-forever', 'w-held', 'w-empty']);
  assert.deepEqual(out.bands, { 'w-pinned': 0, 'w-run': 0, 'w-pin-session': 0, 'w-held': 3, 'w-held-forever': 3, 'w-empty': 9 });
  // 自己的雪藏到期：回到按里面的会话排（x 是久没动的 → 没在跑的段，排在有置顶会话的后面）
  const due = rankFolders({ items, byWorkspace, order, pinned: ['p'], running: new Set(['z']), now: NOW, folders: { 'w-held': { snooze: NOW - 1 } } });
  assert.deepEqual(due.order, ['w-pin-session', 'w-held', 'w-pinned', 'w-run', 'w-held-forever', 'w-empty']);
  // 没有文件夹那一层时和以前一样（y 只是个久没动的会话，w-pinned 不再置顶）
  assert.deepEqual(rankFolders({ items, byWorkspace, order, pinned: ['p'], running: new Set(['z']), now: NOW }).order, ['w-pin-session', 'w-held', 'w-pinned', 'w-run', 'w-held-forever', 'w-empty']);
});
