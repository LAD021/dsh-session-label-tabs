import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWhen, nextCutoff, businessStart, DAY_CUTOFF_HOUR, FOREVER } from '../lib/when.js';

// 固定一个「深夜」时刻：23:55，业务日还是今天。
const LATE = new Date(2026, 11, 6, 23, 55, 0, 0).getTime();
// 固定一个「凌晨」时刻：02:00，按 4 点分界还算昨天。
const EARLY = new Date(2026, 11, 7, 2, 0, 0, 0).getTime();

test('默认分界线是凌晨 4 点', () => {
  assert.equal(DAY_CUTOFF_HOUR, 4);
  assert.equal(new Date(nextCutoff(LATE)).getHours(), 4, '23:55 之后的下一个 04:00');
  assert.equal(new Date(nextCutoff(EARLY)).getHours(), 4, '02:00 还没过今天的 04:00');
  assert.equal(nextCutoff(LATE), new Date(2026, 11, 7, 4, 0, 0, 0).getTime());
  assert.equal(nextCutoff(EARLY), new Date(2026, 11, 7, 4, 0, 0, 0).getTime(), '凌晨两点仍算昨天，压到今天 04:00');
});

test('不给时间就压到下一个 04:00', () => {
  // 2026-12-14 用户口径：没说时间就是永久雪藏，不再默认压到下一个 04:00。
  assert.equal(parseWhen('', LATE), FOREVER, '不给时间 = 永久');
  assert.equal(parseWhen('   ', EARLY), FOREVER, '只给空格也算不给时间');
  assert.equal(new Date(FOREVER).getFullYear(), 2100, '永久标记是个到不了的未来时刻（2100 年）');
});

test('明天 / 后天按 4 点分界算', () => {
  assert.equal(parseWhen('明天', LATE), new Date(2026, 11, 7, 4, 0, 0, 0).getTime());
  assert.equal(parseWhen('明天', EARLY), new Date(2026, 11, 7, 4, 0, 0, 0).getTime(), '凌晨两点说「明天」= 今天 04:00');
  assert.equal(parseWhen('后天', LATE), new Date(2026, 11, 8, 4, 0, 0, 0).getTime());
  assert.equal(parseWhen('明天 14:00', LATE), new Date(2026, 11, 7, 14, 0, 0, 0).getTime());
  assert.equal(parseWhen('后天 09:30', LATE), new Date(2026, 11, 8, 9, 30, 0, 0).getTime());
});

test('相对时间与时刻仍然照旧', () => {
  assert.equal(parseWhen('+2h', LATE), LATE + 7200000);
  assert.equal(parseWhen('+90m', LATE), LATE + 5400000);
  assert.equal(parseWhen('14:00', LATE), new Date(2026, 11, 7, 14, 0, 0, 0).getTime(), '已过就顺延到明天');
  assert.throws(() => parseWhen('胡说', LATE), /看不懂/);
});

test('业务日起点：四点之前算前一天', () => {
  assert.equal(businessStart(LATE).getTime(), new Date(2026, 11, 6, 4, 0, 0, 0).getTime());
  assert.equal(businessStart(EARLY).getTime(), new Date(2026, 11, 6, 4, 0, 0, 0).getTime());
});
