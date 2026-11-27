// 命令行脚本用的纯函数：找服务地址、按关键词挑会话、排输出。scripts/labels.mjs 只做参数分发。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

/** find 的输出行：会话本身、标签名、压制到几点。 */
export function sessionRows(state, items) {
  const names = new Map(state.tags.map(tag => [tag.id, tag.name]));
  return items.map(item => ({
    sessionId: item.sessionId,
    title: item.title,
    updatedAt: item.updatedAt,
    tags: (state.assignments?.[item.sessionId] || []).map(id => names.get(id)).filter(Boolean),
    snoozedUntil: state.snoozes?.[item.sessionId] ?? null,
  }));
}

export function ago(at, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 60) return minutes + '分钟前';
  const hours = Math.round(minutes / 60);
  return hours < 48 ? hours + '小时前' : Math.round(hours / 24) + '天前';
}

const clock = until => { const when = new Date(until); return String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0'); };

/** 每行：id · 标题 · 多久没动 · 标签 · 压制到几点。 */
export function formatRows(rows) {
  return rows.map(row => [
    row.sessionId, row.title, ago(row.updatedAt), row.tags.join('、'),
    row.snoozedUntil ? '压制到 ' + clock(row.snoozedUntil) + ' 解锁' : '',
  ].filter(Boolean).join(' · '));
}
