import { statSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ID = /^session-[0-9a-f-]{36}$/i;

/**
 * 会话口径（见 README「会话口径」）：
 * 算进角标与按标签视图的会话，必须同时满足
 *   1) 目录里有会话日志
 *   2) 绑定到已注册工作区（workspace.json 的 tables.workspaces[*].sessionIds）
 *   3) 不在 global.archivedSessionIds 里
 *   4) 不是子智能体（identity.delegationDepth = 0 且 origin ≠ subagent）
 *   5) 有标题
 * 工作区已注销的孤儿会话、空会话、子智能体会话一律不算。
 *
 * 性能：候选集合从 workspace.json 直接取（不再全盘扫 sessions 目录），
 * 会话元数据走带 mtime 校验的进程内缓存；一次刷新通常只有个位数次磁盘读。
 */
const metaCache = new Map();

function cachePath(home, id) {
  return join(home, 'storages', 'session_projcache', 'sessions', id + '.json');
}

function meta(home, id) {
  const path = cachePath(home, id);
  let stamp;
  try { stamp = statSync(path); } catch { return undefined; }
  const hit = metaCache.get(path);
  if (hit && hit.mtimeMs === stamp.mtimeMs && hit.size === stamp.size) return hit;
  let value;
  try { value = JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
  const record = value?.record ?? {};
  const rows = record.rows ?? {};
  const identity = record.identity ?? {};
  const title = typeof rows.title?.val === 'string' ? rows.title.val : '';
  const subagent = (identity.delegationDepth || 0) > 0 || identity.origin === 'subagent';
  const updatedAt = Number(rows.sessionListMetadata?.val?.lastPromptAt || identity.createdAt || 0);
  const entry = { mtimeMs: stamp.mtimeMs, size: stamp.size, title, subagent, updatedAt };
  if (metaCache.size > 4096) metaCache.clear();
  metaCache.set(path, entry);
  return entry;
}

// sessions 目录按工作区分组，逐组试路径太贵（几百次 stat）；建一次 id → 目录的索引复用。
let dirIndex = { at: 0, home: '', map: null };
function sessionIndex(home) {
  const now = Date.now();
  if (dirIndex.map && dirIndex.home === home && now - dirIndex.at < 5000) return dirIndex.map;
  const map = new Map();
  let groups = [];
  try { groups = readdirSync(join(home, 'sessions'), { withFileTypes: true }); } catch { groups = []; }
  for (const group of groups) {
    if (!group.isDirectory()) continue;
    let entries = [];
    try { entries = readdirSync(join(home, 'sessions', group.name), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!map.has(entry.name)) map.set(entry.name, join(home, 'sessions', group.name, entry.name));
    }
  }
  dirIndex = { at: now, home, map };
  return map;
}

// 「有没有日志」几乎不变，缓存 30 秒：每次刷新省掉一两百次 stat（这块盘 stat 一次约 2ms）。
const logCache = new Map();
function hasLog(home, id) {
  const now = Date.now();
  const hit = logCache.get(id);
  if (hit && now - hit.at < 30000) return hit.value;
  const dir = sessionIndex(home).get(id);
  const value = dir === undefined ? false
    : existsSync(join(dir, 'session.v4.jsonl.zstd')) || existsSync(join(dir, 'session.jsonl'));
  if (logCache.size > 4096) logCache.clear();
  logCache.set(id, { at: now, value });
  return value;
}

/** workspace.json 的指纹：新会话、改名、归档、置顶都会动它。读一次 stat 约 0.04ms。 */
export function catalogStamp(home) {
  try {
    const stamp = statSync(join(home, 'storages', 'workspace.json'));
    return stamp.mtimeMs + ':' + stamp.size;
  } catch { return ''; }
}

/**
 * 目录缓存：打标签只动 assignments，跟会话目录无关，不该为此重读几百个元数据。
 * workspace.json 一变（新会话 / 改名 / 归档 / 置顶）立刻失效；另外最多 3 秒兜底一次，
 * 让标题、最近更新这类元数据不会永久陈旧。
 */
const catalogCache = new Map();
export function cachedCatalog(home, ttl = 3000) {
  const stamp = catalogStamp(home);
  const hit = catalogCache.get(home);
  if (hit && stamp && hit.stamp === stamp && Date.now() - hit.at < ttl) return hit.value;
  const value = catalog(home);
  catalogCache.set(home, { stamp, at: Date.now(), value });
  if (catalogCache.size > 4) catalogCache.clear();
  return value;
}

export function catalog(home) {
  const book = readWorkspaceBook(home);
  const archived = new Set(book.archived);
  const pinned = new Set(book.pinned);
  const workspaces = book.titles;
  const visible = [];
  for (const id of workspaces.keys()) {
    if (!ID.test(id) || archived.has(id)) continue;
    const entry = meta(home, id);
    if (!entry || entry.subagent || entry.title === '') continue;
    if (!hasLog(home, id)) continue;
    visible.push(id);
  }
  // 「整理」视图要按工作区写手动顺序：归属必须覆盖**所有**挂在工作区上的会话，
  // 不能只给 visible——漏掉的那些会被宿主按时间追加到末尾，顺序就错了。
  const workspaceOf = {};
  for (const [id, workspaceId] of book.owner) workspaceOf[id] = workspaceId;
  return {
    ready: true,
    archived: [...archived],
    pinned: [...pinned],
    workspaceOf,
    // 每个文件夹（工作区）叫什么、在哪：给命令行和系统提示认文件夹用。顺序就是宿主里的文件夹顺序。
    workspaces: Object.fromEntries([...book.folders].map(([id, folder]) => [id, folder])),
    total: visible.length,
    visible,
    // 每个可见会话都带上明细：排序要覆盖没打标签的会话，不能只给有标签记录的。
    items: visible.map(id => {
      const entry = meta(home, id);
      return {
        sessionId: id,
        title: entry?.title ?? '',
        updatedAt: entry?.updatedAt ?? 0,
        workspace: workspaces.get(id) || '',
        exists: true,
      };
    }),
  };
}

// workspace.json 一次读完：归档集合、置顶集合、会话→工作区归属、工作区标题和路径。
// 之前这里读了两次同一个文件（每次刷新多一次 IPA/解析），合成一次。
function readWorkspaceBook(home) {
  const book = { archived: [], pinned: [], owner: new Map(), titles: new Map(), folders: new Map() };
  let value;
  try { value = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')); }
  catch { return book; }
  const global = value.global ?? {};
  if (Array.isArray(global.archivedSessionIds)) book.archived = global.archivedSessionIds;
  if (Array.isArray(global.pinnedSessionIds)) book.pinned = global.pinnedSessionIds;
  const tables = value.tables?.workspaces ?? {};
  for (const [workspaceId, workspace] of Object.entries(tables)) {
    const path = String(workspace.path || workspace.cwd || '');
    // 没起名字的文件夹用目录名：和侧栏里显示的一致
    const base = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    book.folders.set(workspaceId, { title: workspace.title || base || workspaceId, path });
    for (const id of workspace.sessionIds || []) {
      if (!book.owner.has(id)) book.owner.set(id, workspaceId);
      book.titles.set(id, workspace.title || '');
    }
  }
  return book;
}