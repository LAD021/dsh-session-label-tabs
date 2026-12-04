#!/usr/bin/env node
/**
 * 本地脚本通道：用 ~/.dsh/session-labels/local.token 直接读写会话的标签、标题、归档、雪藏。
 * 用法：
 *   node scripts/labels.mjs find [关键词] [--json]     按标题找会话、拿 sessionId；不给关键词就列全部
 *   node scripts/labels.mjs list
 *   node scripts/labels.mjs tag   <sessionId|this> <标签名> [标签名...]
 *   node scripts/labels.mjs untag <sessionId|this> <标签名> [标签名...]
 *   node scripts/labels.mjs create <标签名> [--color '#RRGGBB'] [--icon '🧪']
 *   node scripts/labels.mjs remove <标签名>
 *   node scripts/labels.mjs rename <sessionId|this> <新标题>
 *   node scripts/labels.mjs archive|unarchive <sessionId|this>
 *   node scripts/labels.mjs snooze <sessionId|this> <+2h | HH:MM | ISO>
 *   node scripts/labels.mjs unsnooze <sessionId|this>
 * 找服务：--url > 环境变量 DSH_WEB_URL（dsh 会话里的工具自带）> 宿主落盘的
 * ~/.dsh/session-labels/web-<profile>.json（--profile 指定；默认优先 desktop）。
 * this 取环境变量 DSH_SESSION_ID。出错只打一行「错误：…」，退出码 1。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { candidateUrls, pickSessions, sessionRows, formatRows } from '../lib/cli.js';

const home = process.env.DSH_HOME || join(homedir(), '.dsh');
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const bool = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const json = bool('--json');
const color = flag('--color'), icon = flag('--icon'), note = flag('--note');
const forever = bool('--forever');
const candidates = candidateUrls({ flagUrl: flag('--url'), env: process.env, home, profile: flag('--profile') });

function token() {
  try { return readFileSync(join(home, 'session-labels', 'local.token'), 'utf8').trim(); }
  catch { throw new Error('读不到 ' + join(home, 'session-labels', 'local.token') + '：插件还没跑过或通道被关掉'); }
}

let origin = '';
async function call(method, body) {
  const res = await fetch(origin + '/youxia-session-labels/api', {
    method,
    headers: { 'X-DSH-Local-Token': token(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { error: text }; }
  if (!res.ok) throw new Error(res.status + ' ' + (data.error || text.slice(0, 200)));
  return data;
}

/** 逐个候选地址读到第一份快照，之后都用这个地址。 */
async function connect() {
  let last = '没有候选地址';
  for (const base of candidates) {
    origin = base;
    try { return await call('GET'); } catch (error) { last = error.message; }
  }
  throw new Error((candidates.length ? '连不上 dsh：' + last : '找不到正在运行的 dsh：没有 ' + join(home, 'session-labels', 'web-<profile>.json'))
    + '。用 --url http://127.0.0.1:<端口> 指定');
}

const FOREVER = 4102444800000;
const sid = value => value === 'this' ? (process.env.DSH_SESSION_ID || (() => { throw new Error('DSH_SESSION_ID 未设置'); })()) : value;
const byName = (state, name) => {
  const hit = state.tags.find(tag => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (!hit) throw new Error('没有标签「' + name + '」，现有：' + state.tags.map(t => t.name).join('、'));
  return hit;
};

/** 解析「多久之后」：+90m / +2h / +3d / 14:00 / ISO。 */
function parseWhen(text) {
  const raw = String(text).trim();
  const relative = /^\+(\d+(?:\.\d+)?)\s*([mhd])$/i.exec(raw);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const ms = unit === 'm' ? amount * 60000 : unit === 'h' ? amount * 3600000 : amount * 86400000;
    return Date.now() + ms;
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (clock) {
    const now = new Date();
    const when = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(clock[1]), Number(clock[2]), 0, 0);
    if (when.getTime() <= now.getTime()) when.setDate(when.getDate() + 1);
    return when.getTime();
  }
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return parsed;
  throw new Error('看不懂的时间：' + raw + '（支持 +90m / +2h / +3d / 14:00 / ISO）');
}

async function main() {
  const [cmd, ...rest] = args;
  if (cmd === 'find') {
    const state = await connect();
    const rows = sessionRows(state, pickSessions(state.sessions?.items || [], rest.join(' ')));
    if (json) console.log(JSON.stringify(rows, null, 2));
    else if (!rows.length) console.log(rest.length ? '没有标题含「' + rest.join(' ') + '」的会话' : '没有可见会话');
    else console.log(formatRows(rows).join('\n'));
  } else if (cmd === 'list') {
    const state = await connect();
    console.log('标签：' + state.tags.map(t => t.name).join('、') + '｜显示方式：' + state.appearance);
    for (const [sessionId, ids] of Object.entries(state.assignments)) {
      const names = ids.map(id => state.tags.find(t => t.id === id)?.name).filter(Boolean);
      if (names.length) console.log('  ' + sessionId + ' -> ' + names.join('、'));
    }
  } else if (cmd === 'tag' || cmd === 'untag') {
    const [target, ...names] = rest;
    if (!target || names.length === 0) throw new Error('用法：' + cmd + ' <sessionId|this> <标签名...>');
    const sessionId = sid(target);
    let state = await connect();
    for (const name of names) {
      const tag = byName(state, name);
      state = await call('POST', { op: 'assign', id: tag.id, sessionId, enabled: cmd === 'tag' });
      console.log((cmd === 'tag' ? '已打标 ' : '已取消 ') + sessionId + ' <- ' + name);
    }
  } else if (cmd === 'create') {
    const [name] = rest;
    if (!name) throw new Error('用法：create <标签名> [--color #RRGGBB] [--icon 🧪]');
    await connect();
    await call('POST', { op: 'create', name, color: color || '#34C759', ...(icon ? { icon } : {}) });
    console.log('已新建标签 ' + name);
  } else if (cmd === 'rename') {
    // 会话标题由 Host 自己记（append 到会话事件流），插件只做转发。
    const [target, ...words] = rest;
    if (!target || words.length === 0) throw new Error('用法：rename <sessionId|this> <新标题>');
    await connect();
    const r = await call('POST', { op: 'title', sessionId: sid(target), title: words.join(' ') });
    console.log('已改名：' + r.title);
  } else if (cmd === 'archive' || cmd === 'unarchive') {
    const [target] = rest;
    if (!target) throw new Error('用法：' + cmd + ' <sessionId|this>');
    await connect();
    const archived = cmd === 'archive';
    const r = await call('POST', { op: 'archive', sessionId: sid(target), archived });
    console.log((archived ? '已归档 ' : '已取消归档 ') + sid(target) + '（当前归档总数 ' + (r.archivedSessionIds?.length ?? '?') + '）');
  } else if (cmd === 'snooze') {
    // 「雪藏」：AI 专用。把会话压到某个时间之后再回到正常分组。
    // 支持 +90m / +2h / +3d、当天 14:00（已过则顺延到明天）、ISO 时间。
    const [target, ...when] = rest;
    if (!target || (!forever && when.length === 0)) throw new Error('用法：snooze <sessionId|this> <+2h | HH:MM | ISO> [--note 原因] | snooze <sessionId|this> --forever [--note 原因]');
    const sessionId = sid(target);
    const until = forever ? FOREVER : parseWhen(when.join(' '));
    await connect();
    const r = await call('POST', { op: 'snooze', sessionId, until });
    if (note) await call('POST', { op: 'note', sessionId, text: note });
    console.log(forever ? '已永久压制 ' + sessionId : '已雪藏到 ' + new Date(r.snoozes[sessionId]).toLocaleString('zh-CN', { hour12: false }));
  } else if (cmd === 'unsnooze') {
    const [target] = rest;
    if (!target) throw new Error('用法：unsnooze <sessionId|this>');
    await connect();
    await call('POST', { op: 'unsnooze', sessionId: sid(target) });
    console.log('已解除雪藏 ' + sid(target));
  } else if (cmd === 'remove') {
    const [name] = rest;
    if (!name) throw new Error('用法：remove <标签名>');
    const state = await connect();
    await call('POST', { op: 'remove', id: byName(state, name).id });
    console.log('已删除标签 ' + name);
  } else {
    console.log('用法：find [关键词] [--json] | list | tag <sessionId|this> <标签名...> | untag <sessionId|this> <标签名...> | create <名> [--color] [--icon] | remove <名> | rename <sessionId|this> <新标题> | archive <sessionId|this> | unarchive <sessionId|this> | snooze <sessionId|this> <+2h | HH:MM | ISO> | unsnooze <sessionId|this>');
  }
}

main().catch(error => { console.error('错误：' + (error?.message || error)); process.exitCode = 1; });
