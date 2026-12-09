#!/usr/bin/env node
/**
 * 重构第 6 步（2026-12-09）：删掉遗留的 9 个旧颜色标签。
 *
 * 用户 2026-12-09：「去掉所有的颜色相关的标签先」「我发现你没有把老的标签去掉。」
 *
 * 判定依据：重构前的 showColor 快照（step3 备份）。原 showColor:true 的 9 个就是旧颜色标签：
 *   浏览器自动化、指挥使、总体规划、生活管理、快速小任务、小科研、小调研、长线任务、运维
 * 原 showColor:false 的三个（一直跑 118、深度思考 20、维护 18）是分组，**保留**。
 *
 * 影响：连同 57 条关联一起删除；颜色由新的四个颜色标签（紧急/人类思考/人类决策/自动）承担。
 * 回滚：sqlite 备份在 ~/.dsh/backups/session-labels/step6-drop-legacy-color-tags-*。
 *
 * 用法：node scripts/migrate/step6-drop-legacy-color-tags.mjs [--dry]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DRY = process.argv.includes('--dry');
const LEGACY = ['浏览器自动化', '指挥使', '总体规划', '生活管理', '快速小任务', '小科研', '小调研', '长线任务', '运维'];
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
const targets = before.tags.filter(tag => LEGACY.includes(tag.name));
let links = 0;
for (const tag of targets) links += Object.values(before.assignments).filter(ids => ids.includes(tag.id)).length;
console.log('待删', targets.length, '个，关联', links, '条:', targets.map(t => t.name).join('、'));
if (DRY) process.exit(0);

for (const tag of targets) await call({ op: 'remove', id: tag.id });
const after = await call();
const left = after.tags.filter(tag => LEGACY.includes(tag.name)).map(tag => tag.name);
console.log('剩余旧标签:', left.length ? left.join('、') : '无');
console.log('标签', before.tags.length, '→', after.tags.length);
console.log('现在:', after.tags.map(t => t.name).join('、'));
if (left.length) process.exit(1);
