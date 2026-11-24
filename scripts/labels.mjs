#!/usr/bin/env node
/**
 * 本地脚本通道：用 ~/.dsh/session-labels/local.token 直接读写会话标签。
 * 用法：
 *   node scripts/labels.mjs list
 *   node scripts/labels.mjs tag   <sessionId|this> <标签名> [标签名...]
 *   node scripts/labels.mjs untag <sessionId|this> <标签名> [标签名...]
 *   node scripts/labels.mjs create <标签名> [--color '#RRGGBB'] [--icon '🧪']
 *   node scripts/labels.mjs remove <标签名>
 * 环境：DSH_WEB_URL（默认取 http://127.0.0.1:61531 时用参数 --url 覆盖）、DSH_SESSION_ID（this 用）。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.DSH_HOME || join(homedir(), '.dsh');
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const url = (flag('--url') || process.env.DSH_WEB_URL || 'http://127.0.0.1:61531').replace(/\/+$/, '');
const color = flag('--color');
const icon = flag('--icon');

function token() {
  try { return readFileSync(join(home, 'session-labels', 'local.token'), 'utf8').trim(); }
  catch { throw new Error('读不到 ' + join(home, 'session-labels', 'local.token') + '：插件还没跑过或通道被关掉'); }
}

async function call(method, body) {
  const res = await fetch(url + '/youxia-session-labels/api', {
    method,
    headers: { 'X-DSH-Local-Token': token(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { error: text }; }
  if (!res.ok) throw new Error(res.status + ' ' + (data.error || text.slice(0, 200)));
  return data;
}

const sid = value => value === 'this' ? (process.env.DSH_SESSION_ID || (() => { throw new Error('DSH_SESSION_ID 未设置'); })()) : value;
const byName = (state, name) => {
  const hit = state.tags.find(tag => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (!hit) throw new Error('没有标签「' + name + '」，现有：' + state.tags.map(t => t.name).join('、'));
  return hit;
};

const [cmd, ...rest] = args;
if (cmd === 'list') {
  const state = await call('GET');
  const count = sessionId => (state.assignments[sessionId] || []).length;
  console.log('标签：' + state.tags.map(t => t.name).join('、') + '｜显示方式：' + state.appearance);
  for (const [sessionId, ids] of Object.entries(state.assignments)) {
    const names = ids.map(id => state.tags.find(t => t.id === id)?.name).filter(Boolean);
    if (names.length) console.log('  ' + sessionId + ' -> ' + names.join('、'));
  }
} else if (cmd === 'tag' || cmd === 'untag') {
  const [target, ...names] = rest;
  if (!target || names.length === 0) throw new Error('用法：' + cmd + ' <sessionId|this> <标签名...>');
  const sessionId = sid(target);
  let state = await call('GET');
  for (const name of names) {
    const tag = byName(state, name);
    state = await call('POST', { op: 'assign', id: tag.id, sessionId, enabled: cmd === 'tag' });
    console.log((cmd === 'tag' ? '已打标 ' : '已取消 ') + sessionId + ' <- ' + name);
  }
} else if (cmd === 'create') {
  const [name] = rest;
  if (!name) throw new Error('用法：create <标签名> [--color #RRGGBB] [--icon 🧪]');
  await call('POST', { op: 'create', name, color: color || '#34C759', ...(icon ? { icon } : {}) });
  console.log('已新建标签 ' + name);
} else if (cmd === 'rename') {
  // 会话标题由 Host 自己记（append 到会话事件流），插件只做转发。
  const [target, ...words] = rest;
  if (!target || words.length === 0) throw new Error('用法：rename <sessionId|this> <新标题>');
  const r = await call('POST', { op: 'title', sessionId: sid(target), title: words.join(' ') });
  console.log('已改名：' + r.title);
} else if (cmd === 'archive' || cmd === 'unarchive') {
  const [target] = rest;
  if (!target) throw new Error('用法：' + cmd + ' <sessionId|this>');
  const archived = cmd === 'archive';
  const r = await call('POST', { op: 'archive', sessionId: sid(target), archived });
  console.log((archived ? '已归档 ' : '已取消归档 ') + sid(target) + '（当前归档总数 ' + (r.archivedSessionIds?.length ?? '?') + '）');
} else if (cmd === 'remove') {
  const [name] = rest;
  if (!name) throw new Error('用法：remove <标签名>');
  const state = await call('GET');
  await call('POST', { op: 'remove', id: byName(state, name).id });
  console.log('已删除标签 ' + name);
} else {
  console.log('用法：list | tag <sessionId|this> <标签名...> | untag <sessionId|this> <标签名...> | create <名> [--color] [--icon] | remove <名> | rename <sessionId|this> <新标题> | archive <sessionId|this> | unarchive <sessionId|this>');
}