#!/usr/bin/env node
/**
 * 本地脚本通道：用 ~/.dsh/session-labels/local.token 直接读写会话的标签、标题、归档、雪藏。
 * 用法：
 *   node scripts/labels.mjs find [关键词] [--json]     按标题找会话、拿 sessionId；不给关键词就列全部
 *   node scripts/labels.mjs list
 *   node scripts/labels.mjs tag   <sessionId|this> <标签名> [标签名...]      打分组：会话以自己为准（覆盖所在文件夹的手动标签）
 *   node scripts/labels.mjs untag <sessionId|this> <标签名> [标签名...]      去分组：同样以会话自己为准
 *   node scripts/labels.mjs follow <sessionId|this>                         改回跟随所在文件夹的手动标签
 *   node scripts/labels.mjs create <标签名> [--group] [--color '#RRGGBB'] [--icon '🧪']
 *         不给 --group 建的是颜色标签（只上色、不进左侧栏）；给 --group 建的是分组（进左侧栏、不带颜色）
 *   node scripts/labels.mjs remove <标签名>
 *   node scripts/labels.mjs rename <sessionId|this> <新标题>
 *   node scripts/labels.mjs archive|unarchive <sessionId|this>
 *   node scripts/labels.mjs snooze <sessionId|this> [<明天 | 明天 14:00 | +2h | HH:MM | ISO>]
 *   node scripts/labels.mjs unsnooze <sessionId|this>
 *   node scripts/labels.mjs log [行数]                                   看操作日志末尾（~/.dsh/session-labels/labels.log）
 *
 * 文件夹（工作区）和会话同一套逻辑。文件夹写 id、名字或路径都行（路径尾巴相等即可）：
 *   node scripts/labels.mjs tag|untag --folder <文件夹> <标签名> [标签名...]
 *         文件夹的标签默认是里面会话标签的并集（自动汇总）；改一下就改成手动的，之后里面的会话跟着文件夹走
 *         （自己在会话上改过分组的会话除外；会话自己的标签收着不删，改回自动汇总或 follow 才回来；清空也是手动 = 整个文件夹都算没有标签）。
 *   node scripts/labels.mjs autotags <文件夹>                 改回自动汇总
 *   node scripts/labels.mjs snooze --folder <文件夹> [<时间>] [--note 原因]   整个文件夹雪藏，里面的会话都算雪藏
 *   node scripts/labels.mjs unsnooze --folder <文件夹>
 *   node scripts/labels.mjs pin|unpin --folder <文件夹>        文件夹排到最前
 *   node scripts/labels.mjs folders [关键词] [--json]          每个文件夹一行：标签、雪藏、置顶、会话数
 *
 * 找服务：--url > 环境变量 DSH_WEB_URL（dsh 会话里的工具自带）> 宿主落盘的
 * ~/.dsh/session-labels/web-<profile>.json（--profile 指定；默认优先 desktop）。
 * this 取环境变量 DSH_SESSION_ID。出错只打一行「错误：…」，退出码 1。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { candidateUrls, pickSessions, sessionRows, formatRows, findWorkspace, folderRows, formatFolderRows } from '../lib/cli.js';
import { folderTagIds } from '../lib/rank.js';
import { readLogTail } from '../lib/log.js';
import { parseWhen, nextCutoff, DAY_CUTOFF_HOUR, FOREVER } from '../lib/when.js';

const home = process.env.DSH_HOME || join(homedir(), '.dsh');
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const bool = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const json = bool('--json');
const color = flag('--color'), icon = flag('--icon'), note = flag('--note');
const forever = bool('--forever');
const asGroup = bool('--group');
const folderQuery = flag('--folder');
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

/**
 * 凌晨 4 点分界只由插件内部记住（lib/when.js），不写进会话的雪藏原因——
 * 原因那一栏留给真正要说明的事，不塞例行规则。
 */
const sid = value => value === 'this' ? (process.env.DSH_SESSION_ID || (() => { throw new Error('DSH_SESSION_ID 未设置'); })()) : value;
const byName = (state, name) => {
  const hit = state.tags.find(tag => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (!hit) throw new Error('没有标签「' + name + '」，现有：' + state.tags.map(t => t.name).join('、'));
  return hit;
};
/** 按 id、名字或路径认出文件夹；认不到或有歧义就直接报错。宿主半边还是旧版（快照里没有 folders）时提示重启 / 重载。 */
function needFolder(state, query) {
  if (!state.sessions?.workspaces) throw new Error('宿主还不支持文件夹操作（接口没带文件夹目录）：重启 DSH 或重载本插件后生效');
  const found = findWorkspace(state.sessions, query);
  if (!found) throw new Error('认不到文件夹「' + query + '」：可写 id、名字或路径');
  if (found.ambiguous) throw new Error('「' + query + '」对上好几个文件夹：' + found.ambiguous.join('；'));
  return found;
}
// 文件夹当前的（手动或自动汇总的）标签：在这个基础上加减，结果作为手动列表写回去。
const folderTagsNow = (state, workspaceId) => folderTagIds({ folders: state.folders, assignments: state.assignments, workspaceId,
  sessionIds: Object.entries(state.sessions?.workspaceOf || {}).filter(([, key]) => key === workspaceId).map(([id]) => id) });


async function main() {
  const [cmd, ...rest] = args;
  if (cmd === 'log') {
    const lines = Number(rest[0]) > 0 ? Math.min(1000, Math.floor(Number(rest[0]))) : 50;
    const tail = readLogTail(join(home, 'session-labels', 'labels.log'), lines);
    if (!tail.length) console.log('还没有操作日志（' + join(home, 'session-labels', 'labels.log') + '）');
    else console.log(tail.join('\n'));
  } else if (cmd === 'find') {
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
    if (!target || names.length === 0) throw new Error('用法：' + cmd + ' <sessionId|this> <标签名...>  或  ' + cmd + ' --folder <文件夹> <标签名...>');
    let state = await connect();
    if (folderQuery !== undefined) {
      const folder = needFolder(state, folderQuery);
      const current = folderTagsNow(state, folder.workspaceId);
      const next = [...new Set(names.map(name => byName(state, name).id).reduce((ids, id) => cmd === 'tag' ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter(item => item !== id), current))];
      state = await call('POST', { op: 'folderTags', workspaceId: folder.workspaceId, tagIds: next });
      console.log((cmd === 'tag' ? '已给文件夹打标 ' : '已取消文件夹标签 ') + folder.title + ' <- ' + names.join('、') + '（现在是手动维护，里面的会话都算带上；单独改过分组的会话除外；要改回自动汇总用 autotags）');
      return;
    }
    const sessionId = sid(target);
    for (const name of names) {
      const tag = byName(state, name);
      state = await call('POST', { op: 'assign', id: tag.id, sessionId, enabled: cmd === 'tag' });
      const group = tag?.name === '等待中' || tag?.showInSidebar !== false;
      console.log((cmd === 'tag' ? '已打标 ' : '已取消 ') + sessionId + ' <- ' + name + (group ? '（分组：这个会话以自己为准，覆盖所在文件夹的手动标签；follow 可改回跟随）' : ''));
    }
  } else if (cmd === 'follow') {
    const [target] = rest;
    if (!target) throw new Error('用法：follow <sessionId|this>');
    await connect();
    await call('POST', { op: 'followFolder', sessionId: sid(target) });
    console.log('已改回跟随文件夹 ' + sid(target));
  } else if (cmd === 'folders') {
    const state = await connect();
    if (!state.sessions?.workspaces) throw new Error('宿主还不支持文件夹操作（接口没带文件夹目录）：重启 DSH 或重载本插件后生效');
    const needle = rest.join(' ').trim().toLowerCase();
    const rows = folderRows(state, state.sessions).filter(row => !needle || row.title.toLowerCase().includes(needle) || row.path.toLowerCase().includes(needle));
    if (json) console.log(JSON.stringify(rows, null, 2));
    else if (!rows.length) console.log(needle ? '没有名字或路径含「' + needle + '」的文件夹' : '没有文件夹');
    else console.log(formatFolderRows(rows).join('\n'));
  } else if (cmd === 'autotags') {
    const [target] = rest;
    if (!target) throw new Error('用法：autotags <文件夹>');
    const state = await connect();
    const folder = needFolder(state, target);
    await call('POST', { op: 'folderAuto', workspaceId: folder.workspaceId });
    console.log('「' + folder.title + '」的标签改回自动汇总（= 里面会话标签的并集）');
  } else if (cmd === 'pin' || cmd === 'unpin') {
    const target = folderQuery ?? rest[0];
    if (!target) throw new Error('用法：' + cmd + ' --folder <文件夹>');
    const state = await connect();
    const folder = needFolder(state, target);
    await call('POST', { op: 'folderPin', workspaceId: folder.workspaceId, pinned: cmd === 'pin' });
    console.log((cmd === 'pin' ? '已置顶文件夹 ' : '已取消文件夹置顶 ') + folder.title);
  } else if (cmd === 'create') {
    const [name] = rest;
    if (!name) throw new Error('用法：create <名称> [--group] [--color #RRGGBB] [--icon 🧪]（给 --group 建分组：进左侧栏、不带颜色；不给就是颜色标签）');
    await connect();
    const kind = asGroup ? { showInSidebar: true, showColor: false } : { showInSidebar: false, showColor: true };
    await call('POST', { op: 'create', name, color: color || (asGroup ? '#6E6E73' : '#34C759'), ...kind, ...(icon ? { icon } : {}) });
    console.log((asGroup ? '已新建分组 ' : '已新建标签 ') + name);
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
    // **不给时间就是永久雪藏**（用户 2026-12-14）；给了时间才按每天 04:00 的分界算。
    // 也认 明天 / 后天 / 明天 14:00 / +90m / +2h / +3d / 14:00 / ISO。
    const [target, ...when] = rest;
    if (!target && folderQuery === undefined) throw new Error('用法：snooze <sessionId|this> [明天 | 明天 14:00 | +2h | HH:MM | ISO] [--note 原因] | snooze <sessionId|this> --forever [--note 原因] | snooze --folder <文件夹> [时间] [--note 原因]');
    const spoken = when.join(' ').trim();
    const until = forever || !spoken ? FOREVER : parseWhen(spoken);
    const state = await connect();
    if (folderQuery !== undefined) {
      const folder = needFolder(state, folderQuery);
      const r = await call('POST', { op: 'folderSnooze', workspaceId: folder.workspaceId, until, ...(note ? { note } : {}) });
      if (until === FOREVER) console.log('已永久雪藏文件夹 ' + folder.title + '（里面的会话都算雪藏；要定时请写明「明天」「+2h」等）');
      else console.log('已把文件夹 ' + folder.title + ' 雪藏到 ' + new Date(r.folders[folder.workspaceId].snooze).toLocaleString('zh-CN', { hour12: false }) + '（里面的会话都算雪藏）');
      return;
    }
    const sessionId = sid(target);
    const r = await call('POST', { op: 'snooze', sessionId, until });
    // 只有明确给了 --note 才写原因；分界规则不落盘。旧宿主没有 note 操作时只警告，不让雪藏失败。
    if (note) {
      try { await call('POST', { op: 'note', sessionId, text: note }); }
      catch { console.warn('（原因未写入：宿主还不支持 note，重启 DSH 后生效）'); }
    }
    if (until === FOREVER) console.log('已永久雪藏 ' + sessionId + '（没给时间就是永久，要定时请写明「明天」「+2h」等）');
    else {
      const at = new Date(r.snoozes[sessionId]);
      console.log('已雪藏到 ' + at.toLocaleString('zh-CN', { hour12: false }) + '（分界每天 ' + DAY_CUTOFF_HOUR + ':00，下一个分界 ' + new Date(nextCutoff()).toLocaleString('zh-CN', { hour12: false }) + '）');
    }
  } else if (cmd === 'unsnooze') {
    const [target] = rest;
    if (!target && folderQuery === undefined) throw new Error('用法：unsnooze <sessionId|this> | unsnooze --folder <文件夹>');
    const state = await connect();
    if (folderQuery !== undefined) {
      const folder = needFolder(state, folderQuery);
      await call('POST', { op: 'folderUnsnooze', workspaceId: folder.workspaceId });
      console.log('已解除文件夹雪藏 ' + folder.title);
      return;
    }
    await call('POST', { op: 'unsnooze', sessionId: sid(target) });
    console.log('已解除雪藏 ' + sid(target));
  } else if (cmd === 'remove') {
    const [name] = rest;
    if (!name) throw new Error('用法：remove <标签名>');
    const state = await connect();
    await call('POST', { op: 'remove', id: byName(state, name).id });
    console.log('已删除标签 ' + name);
  } else {
    console.log('用法：find [关键词] [--json] | list | tag <sessionId|this> <标签名...> | untag <sessionId|this> <标签名...> | follow <sessionId|this> | create <名> [--group] [--color] [--icon] | remove <名> | rename <sessionId|this> <新标题> | archive <sessionId|this> | unarchive <sessionId|this> | snooze <sessionId|this> [明天 | 明天 14:00 | +2h | HH:MM | ISO] [--forever] [--note 原因]（不给时间 = 永久雪藏） | unsnooze <sessionId|this> | log [行数]');
    console.log('文件夹（和会话同一套逻辑，<文件夹> 可写 id、名字或路径）：tag|untag --folder <文件夹> <标签名...> | autotags <文件夹> | snooze --folder <文件夹> [时间] [--note 原因] | unsnooze --folder <文件夹> | pin|unpin --folder <文件夹> | folders [关键词] [--json]');
  }
}

main().catch(error => { console.error('错误：' + (error?.message || error)); process.exitCode = 1; });