#!/usr/bin/env node
/**
 * 重构第 4 步（2026-12-09）：建四个颜色标签。
 *
 * 用户口径：「颜色标签红色是紧急，黄色是人类思考，蓝色是人类决策，绿色是自动。」
 * 名字直接用这四个词，不给任何会话打标（用户自己标）。
 *
 * 属性：showInSidebar:false（不进左侧栏，左侧栏只放分组）、showColor:true（就是它负责颜色）。
 * 幂等：同名已存在就跳过，不会重复建。
 *
 * 回滚：sqlite 备份在 ~/.dsh/backups/session-labels/step4-color-tags-*；或 op:'remove' 四个 id。
 *
 * 用法：node scripts/migrate/step4-create-color-tags.mjs [--dry]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DRY = process.argv.includes('--dry');
const TAGS = [
  { name: '紧急', color: '#F87171' },
  { name: '人类思考', color: '#FBBF24' },
  { name: '人类决策', color: '#60A5FA' },
  { name: '自动', color: '#4ADE80' },
];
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
const existing = new Set(before.tags.map(tag => tag.name));
const plan = TAGS.filter(tag => !existing.has(tag.name));
console.log('已有标签', before.tags.length, '｜待建', plan.map(t => t.name).join('、') || '无');
if (DRY) process.exit(0);

for (const tag of plan) {
  await call({ op: 'create', name: tag.name, color: tag.color, showInSidebar: false, showColor: true });
}
const after = await call();
for (const tag of TAGS) {
  const hit = after.tags.find(item => item.name === tag.name);
  const members = hit ? Object.values(after.assignments).filter(ids => ids.includes(hit.id)).length : -1;
  console.log(tag.name, hit ? ('颜色 ' + hit.color + '｜侧栏 ' + (hit.showInSidebar !== false) + '｜上色 ' + (hit.showColor !== false) + '｜关联 ' + members) : '未建成');
}
console.log('标签总数', before.tags.length, '→', after.tags.length);
