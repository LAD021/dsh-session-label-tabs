import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ID = /^session-[0-9a-f-]{36}$/i;

/**
 * 会话口径（见 README「会话口径」/ palette.md 同款规矩）：
 * 算进角标与按标签视图的会话，必须同时满足
 *   1) 目录里有会话日志
 *   2) 绑定到已注册工作区（workspace.json 的 tables.workspaces[*].sessionIds）
 *   3) 不在 global.archivedSessionIds 里
 *   4) 不是子智能体（identity.delegationDepth = 0 且 origin ≠ subagent）
 *   5) 有标题
 * 工作区已注销的孤儿会话、空会话、子智能体会话一律不算——侧栏里本来就看不到它们，
 * 把它们算进数字只会让人怀疑统计。
 */
export function catalog(home, ids) {
  const wanted = new Set(ids.filter(id => ID.test(id)));
  const archived = new Set(readArchived(home));
  const workspaces = readWorkspaces(home);
  const found = new Map();
  const visible = [];
  let groups = [];
  try { groups = readdirSync(join(home, 'sessions'), { withFileTypes: true }).filter(entry => entry.isDirectory()); }
  catch { groups = []; }
  for (const group of groups) {
    let names = [];
    const dir = join(home, 'sessions', group.name);
    try { names = readdirSync(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of names) {
      if (!entry.isDirectory()) continue;
      const id = entry.name;
      const record = join(dir, id);
      const hasLog = existsSync(join(record, 'session.v4.jsonl.zstd')) || existsSync(join(record, 'session.jsonl'));
      if (!hasLog) continue;
      const counts = ID.test(id)
        && workspaces.has(id)
        && !archived.has(id)
        && !isSubagent(home, id)
        && titleOf(home, id) !== '';
      if (counts) visible.push(id);
      if (!wanted.has(id)) continue;
      found.set(id, {
        sessionId: id,
        title: titleOf(home, id),
        updatedAt: updatedAt(home, id),
        workspace: workspaces.get(id) || '',
      });
    }
  }
  return {
    ready: true,
    archived: [...archived],
    // total / visible 都是"按口径算出来的"，客户端只用这两个，不再自己数。
    total: visible.length,
    visible,
    items: [...wanted].map(id => ({
      sessionId: id,
      title: titleOf(home, id),
      updatedAt: updatedAt(home, id),
      workspace: workspaces.get(id) || '',
      exists: found.has(id),
    })),
  };
}

function isSubagent(home, id) {
  try {
    const identity = cache(home, id).record?.identity || {};
    return (identity.delegationDepth || 0) > 0 || identity.origin === 'subagent';
  } catch { return false; }
}

function readArchived(home) {
  try {
    const value = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'));
    return Array.isArray(value.global?.archivedSessionIds) ? value.global.archivedSessionIds : [];
  } catch { return []; }
}

function readWorkspaces(home) {
  const map = new Map();
  try {
    const tables = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).tables?.workspaces || {};
    for (const workspace of Object.values(tables)) {
      for (const id of workspace.sessionIds || []) map.set(id, workspace.title || '');
    }
  } catch { /* workspace names are optional */ }
  return map;
}

function cache(home, id) {
  return JSON.parse(readFileSync(join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`), 'utf8'));
}

function titleOf(home, id) {
  try {
    const title = cache(home, id).record?.rows?.title?.val;
    return typeof title === 'string' ? title : '';
  } catch { return ''; }
}

function updatedAt(home, id) {
  try {
    const value = cache(home, id);
    return Number(value.record?.rows?.sessionListMetadata?.val?.lastPromptAt || value.record?.identity?.createdAt || 0);
  } catch { return 0; }
}
