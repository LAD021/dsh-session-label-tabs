// 命令行脚本用的纯函数：找服务地址、按关键词挑会话、排输出、认文件夹。scripts/labels.mjs 只做参数分发。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { folderTagIds, folderManualTags, folderHeldUntil, sessionTagIds } from './rank.js';

/**
 * 服务地址的候选，按优先级排好。
 * --url 或环境变量 DSH_WEB_URL（dsh 会话里的工具自带）直接给一个；
 * 否则读宿主落盘的 <home>/session-labels/web-<profile>.json：指定了 profile 就只看它，
 * 没指定优先 desktop（桌面版），其余按写入时间从新到旧。
 * @returns {string[]} 形如 http://127.0.0.1:3080
 */
export function candidateUrls({ flagUrl, env, home, profile }) {
  const explicit = flagUrl || env.DSH_WEB_URL;
  if (explicit) return [explicit.replace(/\/+$/, '')];
  const dir = join(home, 'session-labels');
  let files;
  try { files = readdirSync(dir); } catch { return []; }
  const found = [];
  for (const name of files) {
    const match = /^web-(.+)\.json$/.exec(name);
    if (!match || (profile && match[1] !== profile)) continue;
    try {
      const data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (typeof data.url === 'string') found.push({ url: data.url.replace(/\/+$/, ''), profile: match[1], at: Number(data.at) || 0 });
    } catch { /* 坏文件跳过 */ }
  }
  found.sort((left, right) => Number(right.profile === 'desktop') - Number(left.profile === 'desktop') || right.at - left.at);
  return found.map(item => item.url);
}

/** 标题里含关键词的会话（不分大小写）；不给关键词就全部。只看有标题的。 */
export function pickSessions(items, keyword) {
  const needle = String(keyword ?? '').trim().toLocaleLowerCase();
  return items.filter(item => item.title && (!needle || String(item.title).toLocaleLowerCase().includes(needle)));
}

const isGroupTag = tag => tag?.name === '等待中' || tag?.showInSidebar !== false;

/**
 * find 的输出行：会话本身、有效标签名、雪藏到几点（会话自己的，或所在文件夹雪藏摊下来的，取晚的）。
 * 有效标签和侧栏是同一条规则（rank.js 的 sessionTagIds）：会话自己改过分组（overrides）就以会话自己的为准；
 * 否则所在文件夹手动设过标签就以文件夹为准（+ 会话自己的颜色标签）；收着的和有效的不一样时另给 ownTags，
 * 免得 AI 看到的和用户在侧栏里看到的不一致。
 */
export function sessionRows(state, items, now = Date.now()) {
  const names = new Map(state.tags.map(tag => [tag.id, tag.name]));
  const groups = new Set(state.tags.filter(isGroupTag).map(tag => tag.id));
  const nameOf = ids => (ids || []).map(id => names.get(id)).filter(Boolean);
  const snoozedUntil = item => {
    // 会话自己的照实写（到期的出快照时就被清扫掉了）；文件夹的只算还没到期的
    const folder = folderHeldUntil(state.folders, state.sessions?.workspaceOf?.[item.sessionId], now);
    return Math.max(Number(state.snoozes?.[item.sessionId]) || 0, folder) || null;
  };
  return items.map(item => {
    const tags = nameOf(sessionTagIds({ folders: state.folders, assignments: state.assignments, overrides: state.overrides,
      sessionId: item.sessionId, workspaceId: state.sessions?.workspaceOf?.[item.sessionId], isGroup: id => groups.has(id) }));
    const own = nameOf(state.assignments?.[item.sessionId]);
    return {
      sessionId: item.sessionId,
      title: item.title,
      updatedAt: item.updatedAt,
      tags,
      ...(JSON.stringify(own) === JSON.stringify(tags) ? {} : { ownTags: own }),
      ...(state.overrides?.[item.sessionId] === true ? { overridden: true } : {}),
      snoozedUntil: snoozedUntil(item),
    };
  });
}

export function ago(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return minutes + '分钟前';
  const hours = Math.round(minutes / 60);
  return hours < 48 ? hours + '小时前' : Math.round(hours / 24) + '天前';
}

const clock = until => { const when = new Date(until); return String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0'); };

/** 每行：id · 标题 · 多久没动 · 有效标签 ·（收着的自己的标签）· 雪藏到几点。 */
export function formatRows(rows) {
  return rows.map(row => [
    row.sessionId, row.title, ago(row.updatedAt), row.tags.join('、'),
    row.ownTags ? `自己的标签 ${row.ownTags.join('、') || '无'} 暂不生效（跟着所在文件夹的手动标签；在会话里改分组可覆盖）` : '',
    row.snoozedUntil ? '雪藏到 ' + clock(row.snoozedUntil) : '',
  ].filter(Boolean).join(' · '));
}

const slash = value => String(value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * 按文件夹认工作区：先认完整的 id，再认名字（不分大小写），最后认路径（整条相等，或者尾巴相等——
 * `--folder 标签插件dsh` 就能认到 `E:\WORK2027-longterm\标签插件dsh`）。认不到返回 null。
 * @param sessions 接口返回里的 sessions（宿主的会话目录，带 workspaces）
 */
export function findWorkspace(sessions, query) {
  const needle = String(query ?? '').trim();
  if (!needle) return null;
  const folders = Object.entries(sessions?.workspaces || {});
  const byId = folders.find(([id]) => id === needle);
  if (byId) return { workspaceId: byId[0], ...byId[1] };
  const lower = needle.toLowerCase();
  const byName = folders.filter(([, folder]) => String(folder.title || '').toLowerCase() === lower);
  if (byName.length === 1) return { workspaceId: byName[0][0], ...byName[0][1] };
  if (byName.length > 1) return { ambiguous: byName.map(([id, folder]) => folder.title + '（' + folder.path + '）') };
  const path = slash(needle);
  const byPath = folders.filter(([, folder]) => { const full = slash(folder.path); return full && (full === path || full.endsWith('/' + path)); });
  if (byPath.length === 1) return { workspaceId: byPath[0][0], ...byPath[0][1] };
  if (byPath.length > 1) return { ambiguous: byPath.map(([id, folder]) => folder.title + '（' + folder.path + '）') };
  return null;
}

/**
 * 每个文件夹（工作区）一行的现状：有效标签、是不是手动设的、雪藏、置顶、里面有几个可见会话。
 * 有效标签的口径和侧栏一致（lib/rank.js 的 folderTagIds）：手动设过就用手动的，否则是里面会话标签的并集。
 * 顺序就是宿主里的文件夹顺序。
 */
export function folderRows(state, sessions, now = Date.now()) {
  const names = new Map(state.tags.map(tag => [tag.id, tag.name]));
  const members = {};
  for (const [sessionId, workspaceId] of Object.entries(sessions?.workspaceOf || {})) (members[workspaceId] ??= []).push(sessionId);
  return Object.entries(sessions?.workspaces || {}).map(([workspaceId, folder]) => {
    const manual = folderManualTags(state.folders, workspaceId);
    const tags = folderTagIds({ folders: state.folders, assignments: state.assignments, workspaceId, sessionIds: members[workspaceId] || [] });
    const until = folderHeldUntil(state.folders, workspaceId, now);
    return {
      workspaceId, title: folder.title || workspaceId, path: folder.path || '',
      tags: tags.map(id => names.get(id)).filter(Boolean), manual: manual !== null,
      snoozedUntil: until || null, note: until ? String(state.folders?.[workspaceId]?.note || '') : '',
      pinned: state.folders?.[workspaceId]?.pinned === true,
      total: (sessions.items || []).filter(item => sessions.workspaceOf?.[item.sessionId] === workspaceId).length,
    };
  });
}

/** folderRows 的文字行：标题 · 标签（手动 / 自动）· 雪藏 · 置顶 · 会话数。 */
export function formatFolderRows(rows) {
  return rows.map(row => [
    row.title,
    row.tags.length ? '标签：' + row.tags.join('、') + (row.manual ? '（手动）' : '（自动汇总）') : '没有标签' + (row.manual ? '（手动）' : ''),
    row.snoozedUntil ? (row.snoozedUntil >= 4102444800000 ? '永久雪藏' : '雪藏到 ' + row.snoozedUntil) : '',
    row.pinned ? '已置顶' : '',
    row.total + ' 个会话',
  ].filter(Boolean).join(' · '));
}
