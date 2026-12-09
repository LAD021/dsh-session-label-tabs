#!/usr/bin/env node
/**
 * 重构第 2 步（2026-12-09）：删掉「等待中」「自动跑」两个标签。
 *
 * 为什么：等待中被雪藏取代（第 1 步已把 19 个会话改成永久雪藏），自动跑也不要了。
 *
 * 做法：调 op:'remove'，插件会连同所有会话关联一起删掉（store 的 remove 分支）。
 *       **不动别的标签、不动雪藏、不动颜色。**
 *
 * 回滚：sqlite 备份在 ~/.dsh/backups/session-labels/step2-remove-waiting-autorun-*。
 *
 * 用法：node scripts/migrate/step2-remove-waiting-and-autorun.mjs [--dry]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DRY = process.argv.includes('--dry');
const NAMES = ['等待中', '自动跑'];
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

const before = await call();
const plan = NAMES.map(name => {
  const tag = before.tags.find(item => item.name === name);
  if (!tag) return { name, tag: null, members: 0 };
  return { name, tag, members: Object.values(before.assignments).filter(ids => ids.includes(tag.id)).length };
});
for (const item of plan) console.log(item.name, item.tag ? ('存在，关联 ' + item.members + ' 个会话') : '已不存在');
if (DRY) process.exit(0);

for (const item of plan) {
  if (!item.tag) continue;
  await call({ op: 'remove', id: item.tag.id });
}
const after = await call();
const left = NAMES.filter(name => after.tags.some(tag => tag.name === name));
console.log('剩余待删标签:', left.length ? left.join('、') : '无');
console.log('标签总数', before.tags.length, '→', after.tags.length);
const orphaned = Object.entries(after.assignments).filter(([, ids]) => !ids.length).length;
console.log('空关联条目（应为 0）:', orphaned);
if (left.length) process.exit(1);
