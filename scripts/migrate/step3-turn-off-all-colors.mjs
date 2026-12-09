#!/usr/bin/env node
/**
 * 重构第 3 步（2026-12-09）：把现有全部标签的 showColor 关掉。
 *
 * 为什么：颜色要改由专门的「颜色标签」表达（红=紧急、黄=人类思考、蓝=人类决策、绿=自动），
 * 现在这 12 个标签是分组，不该再染标题色。先全部关掉，为第 4 步建颜色标签让位。
 *
 * 做法：调 op:'style' 逐个设 showColor:false；**不动颜色值、图标、关联、雪藏**。
 * 回滚：sqlite 备份在 ~/.dsh/backups/session-labels/step3-colors-off-*，或把这些标签设回 showColor:true。
 *
 * 用法：node scripts/migrate/step3-turn-off-all-colors.mjs [--dry]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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

const before = await call();
const colored = before.tags.filter(tag => tag.showColor !== false);
console.log('标签', before.tags.length, '｜还开着颜色的', colored.length);
if (DRY) { console.log(colored.map(tag => tag.name).join('、')); process.exit(0); }
for (const tag of colored) await call({ op: 'style', id: tag.id, showColor: false });
const after = await call();
const left = after.tags.filter(tag => tag.showColor !== false);
console.log('关掉后仍开着颜色的:', left.length);
console.log('保留的颜色值（只是不再上色）:', after.tags.filter(t => t.color).length);
if (left.length) process.exit(1);
