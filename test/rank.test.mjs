// 排序规则模块（lib/rank.js）的行为测试，以及「客户端内联的那份 == 这个文件」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankSessions, rankPinned, runningIds, RUNNING_GRACE_MS, activeSnoozes, nextUnlock, unlockLabel } from '../lib/rank.js';

const item = (sessionId, updatedAt, blank = false) => ({ sessionId, updatedAt, blank });
const NOW = 1_000_000;

test('单列表：没在跑的（旧→新）→ 正在跑 → 被压制（先解锁在前）→ 等待中（旧→新）；置顶与空会话不排', () => {
  const items = [
    item('pin', 9), item('blank', 9, true),
    item('rest-new', 800), item('rest-old', 100), item('spin', 700), item('me', 600),
    item('hold-late', 500), item('hold-early', 900), item('wait-new', 400), item('wait-old', 50),
  ];
  const out = rankSessions({ items, pinned: ['pin'], waiting: new Set(['wait-new', 'wait-old']),
    snoozes: { 'hold-early': NOW + 1000, 'hold-late': NOW + 5000 }, running: new Set(['spin']), now: NOW });
  // hold-early 最新但先解锁，所以排在 hold-late 前：被压制的按解锁时间，不按活跃时间。
  // 正在跑的（spin）沉到普通段末尾：一旦在运行就往下排。
  assert.deepEqual(out, ['rest-old', 'me', 'rest-new', 'spin', 'hold-early', 'hold-late', 'wait-old', 'wait-new']);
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

test('runningIds：回合在飞的，加上余量内跑过的；过了余量就不算', () => {
  const ranAt = new Map([['fresh', NOW - 59_000], ['stale', NOW - RUNNING_GRACE_MS], ['spin', NOW - 5000]]);
  assert.deepEqual([...runningIds({}, ranAt, NOW)], ['fresh', 'spin'], '余量内还算在跑');
  // 后台任务、目标发起的轮次常隔几分钟（近两天实测中位数 9 分钟）：九分钟前跑过的还在「正在跑」里，不上下跳
  assert.deepEqual([...runningIds({}, ranAt, NOW + 9 * 60_000)], ['fresh', 'spin'], '九分钟前跑过的还算在跑');
  assert.deepEqual([...runningIds({ live: { running: true }, off: { running: false } }, ranAt, NOW + RUNNING_GRACE_MS)], ['live'], '在飞的算，没在飞的过了余量就不算');
  assert.deepEqual([...runningIds()], []);
});

test('到点的压制不算压制：回普通段原位；压着的按解锁时间先后', () => {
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

test('rankPinned：置顶块按同一套规则排（没在跑的旧→新 → 正在跑 → 被压制 → 等待中）；不在可见名单里的置顶排最后', () => {
  const items = [item('fresh', 900), item('old', 100), item('spin', 700), item('hold', 500), item('wait', 50), item('mid', 300)];
  // 宿主当前的置顶顺序（最近置顶在前）；ghost 不在可见名单里
  const pinned = ['spin', 'wait', 'hold', 'fresh', 'ghost', 'old', 'mid'];
  const out = rankPinned({ items, pinned, waiting: new Set(['wait']), snoozes: { hold: NOW + 5000 }, running: new Set(['spin']), now: NOW });
  assert.deepEqual(out, ['old', 'mid', 'fresh', 'spin', 'hold', 'wait', 'ghost']);
});
