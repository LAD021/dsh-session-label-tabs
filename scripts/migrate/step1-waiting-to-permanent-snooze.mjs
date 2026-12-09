#!/usr/bin/env node
/**
 * 重构第 1 步（2026-12-09）：把「等待中」的会话全部改成永久雪藏。
 *
 * 为什么：等待中这个标签被雪藏取代了（用户 2026-12-09：「等待中被雪藏取代了」）。
 * 雪藏本来就有「沉到后面、不占进度条、看板另记原因」的语义，标签达不到。
 *
 * 做法：只给这些会话写 snoozes[id] = FOREVER（4102444800000），
 *       **不动标签关联、不动颜色、不动其它会话**。删标签是后续单独一步。
 *
 * 回滚：sqlite 备份在 ~/.dsh/backups/session-labels/step1-waiting-to-snooze-*，
 *       或对这些 id 调 op:'unsnooze'。
 *
 * 用法：node scripts/migrate/step1-waiting-to-permanent-snooze.mjs [--dry]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const FOREVER = 4102444800000;
const DRY = process.argv.includes('--dry');
const home = process.env.DSH_HOME || join(homedir(), '.dsh');
const dir = join(home, 'session-labels');
const token = readFileSync(join(dir, 'local.token'), 'utf8').trim();
const endpoint = JSON.parse(readFileSync(join(dir, 'web-desktop.json'), 'utf8'));

async function call(body) {
  const res = await fetch(endpoint.url.replace(/\/$/, '') + '/youxia-session-labels/api', {
    method: body ? 'POST' : 'GET',
    headers: { 'X-DSH-Local-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
  return json;
}

const state = await call();
const waiting = state.tags.find(tag => tag.name === '等待中');
if (!waiting) { console.log('没有「等待中」标签，无需迁移'); process.exit(0); }
const targets = Object.entries(state.assignments).filter(([, ids]) => ids.includes(waiting.id)).map(([id]) => id);
const already = targets.filter(id => state.snoozes?.[id] === FOREVER);
console.log('等待中会话', targets.length, '｜已是永久雪藏', already.length);
if (DRY) { console.log(targets.join('\n')); process.exit(0); }

for (const sessionId of targets) await call({ op: 'snooze', sessionId, until: FOREVER });
const after = await call();
const done = targets.filter(id => after.snoozes?.[id] === FOREVER);
console.log('已永久雪藏', done.length, '/', targets.length);
if (done.length !== targets.length) { console.error('有会话没写进去'); process.exit(1); }
