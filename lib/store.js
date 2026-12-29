import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROGRESS_SCOPES, DEFAULT_PROGRESS, applyTagAssignment, isGroupTag } from './rank.js';

/**
 * 永久压制用一个永远到不了的时刻表示：UTCN 上限，2145 年才到。
 * 这样 snoozes 的数据形状不变，老的读写路径、排序、到期清扫都不用改。
 */
export const FOREVER = 4102444800000;
export const isForever = until => Number(until) >= FOREVER;

export const emptyState = () => ({ version: 1, revision: 0, tags: [], assignments: {}, snoozes: {}, released: {}, notes: {}, appearance: 'tint', progress: DEFAULT_PROGRESS });

/**
 * 到期的雪藏搬进 released（记的是原定解锁时刻）。没有到期项就原样返回，不产生写入。
 * 雪藏到期靠这里生效：不想等宿主清扫的客户端可以自己按 until 过滤。
 */
// 文件夹（工作区）到期的雪藏：直接清掉，连同原因。文件夹不挂「刚解除」图标，所以不进 released。
function releaseDueFolders(state, now) {
  const folders = state.folders;
  if (!folders || typeof folders !== 'object') return null;
  const due = Object.entries(folders).filter(([, folder]) => folder && typeof folder === 'object' && folder.snooze !== undefined && !(Number(folder.snooze) > now));
  if (!due.length) return null;
  const next = { ...folders };
  for (const [id] of due) {
    const folder = { ...next[id] };
    delete folder.snooze;
    delete folder.note;
    if (Object.keys(folder).length) next[id] = folder; else delete next[id];
  }
  return next;
}
export function releaseDue(state, now = Date.now()) {
  const due = Object.entries(state.snoozes ?? {}).filter(([, until]) => !(Number(until) > now));
  const folders = releaseDueFolders(state, now);
  if (!due.length && !folders) return state;
  const snoozes = { ...(state.snoozes ?? {}) };
  const released = { ...(state.released ?? {}) };
  for (const [id, until] of due) {
    delete snoozes[id];
    released[id] = until;
  }
  return { ...state, snoozes, released, ...(folders ? { folders } : {}), revision: state.revision + 1 };
}

/**
 * 用户在这个会话里说了一句话。只认真人发言（source.kind === 'user'）；
 * 每步都会注入的 <system-reminder>、时间快照、模型切换提示等不算。
 */
export function isUserPrompt(event) {
  return event?.type === 'user/message' && event.data?.source?.kind === 'user';
}
export function invalid(message, status = 400) { return Object.assign(new Error(message), { status }); }
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
function text(value, label, max = 64) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/u.test(value)) throw invalid(`${label}须为 1–${max} 个有效字符`);
  return value.trim();
}
function sessionId(value) {
  const id = text(value, '会话 ID', 256);
  if (['__proto__', 'constructor', 'prototype'].includes(id)) throw invalid('无效会话 ID');
  // 真实的会话 id 是 UUID（36 位）或 "session-" + UUID（44 位）。更短的多半是被截坏的
  //（2026-12-13 实测库里有 "s"、"2"、"session-1" 这种键），不收。
  if (id.length < 20) throw invalid('会话 ID 太短，不像完整的会话 ID');
  return id;
}
// 文件夹（工作区）的 ID：宿主给的也是 UUID（36 位），和会话 ID 一样不收短的。
function workspaceKey(value) {
  const id = text(value, '工作区 ID', 256);
  if (['__proto__', 'constructor', 'prototype'].includes(id) || id.length < 20) throw invalid('无效工作区 ID');
  return id;
}
// 文件夹自己的那一层（手动标签 / 雪藏 / 置顶）放在 state.folders 里，用到时才建；
// 老库没有这个键，读出来当空的，不为了补一个空对象去改写整库。
function touchFolder(state, id) {
  if (!state.folders || typeof state.folders !== 'object') state.folders = {};
  return Object.prototype.hasOwnProperty.call(state.folders, id) && state.folders[id] && typeof state.folders[id] === 'object'
    ? state.folders[id] : (state.folders[id] = {});
}
function pruneFolder(state, id) {
  const folder = state.folders?.[id];
  if (folder && !Object.keys(folder).length) delete state.folders[id];
  if (state.folders && !Object.keys(state.folders).length) delete state.folders;
}
// 会话级覆盖（state.overrides）：这些会话以自己打的标签为准，不看所在文件夹的手动标签。
// 只在会话自己改动分组标签时置位；「跟随文件夹」（followFolder）或 clear 时撤掉。用到时才建，不留空对象。
function setOverride(state, id) {
  if (!state.overrides || typeof state.overrides !== 'object') state.overrides = {};
  state.overrides[id] = true;
}
function dropOverride(state, id) {
  if (!state.overrides || typeof state.overrides !== 'object') return;
  delete state.overrides[id];
  if (!Object.keys(state.overrides).length) delete state.overrides;
}
function color(value) {
  if (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value)) throw invalid('颜色须为 #RRGGBB');
  return value.toUpperCase();
}
function icon(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw invalid('图标须为字符串');
  const trimmed = value.trim();
  if (trimmed.length > 8 || /[\u0000-\u001f\u007f]/u.test(trimmed)) throw invalid('图标须为不超过 8 个可见字符');
  return trimmed;
}
function tagName(state, value, except) {
  const name = text(value, '标签名称');
  if (state.tags.some(tag => tag.id !== except && tag.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw invalid('已有同名标签', 409);
  return name;
}
function findTag(state, id) {
  const tag = state.tags.find(tag => tag.id === id);
  if (!tag) throw invalid('标签已不存在，请刷新后重试', 404);
  return tag;
}
const displayKeys = ['showInSidebar', 'showColor'];
function setDisplay(tag, command) {
  for (const key of displayKeys) {
    if (!own(command, key)) continue;
    if (tag.name === '等待中') throw invalid('等待中使用固定显示规则');
    if (typeof command[key] !== 'boolean') throw invalid(key + ' 须为布尔值');
    tag[key] = command[key];
  }
}
export function reduce(state, command, idFactory = randomUUID) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) throw invalid('请求须为对象');
  const next = structuredClone(state);
  switch (command.op) {
    case 'create': {
      if (next.tags.length >= 256) throw invalid('最多创建 256 个标签');
      const tag = { id: idFactory(), name: tagName(next, command.name), color: color(command.color), icon: icon(command.icon) };
      setDisplay(tag, command);
      next.tags.push(tag);
      if (command.sessionId !== undefined) {
        const id = sessionId(command.sessionId);
        next.assignments[id] = [...(own(next.assignments, id) ? next.assignments[id] : []), tag.id];
        // 在会话上新建并打标：打的是分组时，这个会话以自己为准（覆盖所在文件夹的手动标签）。
        if (isGroupTag(tag)) setOverride(next, id);
      }
      break;
    }
    case 'update': {
      const tag = findTag(next, command.id);
      // A stale editor must not overwrite another window's display changes.
      const expected = command.expected;
      if (expected && (tag.name !== expected.name || tag.color !== expected.color || displayKeys.some(key => own(expected, key) && expected[key] !== (tag[key] !== false)))) throw invalid('标签已在其他窗口修改，请刷新后再保存', 409);
      const name = tagName(next, command.name, tag.id);
      if (tag.name === '等待中' && name !== tag.name) throw invalid('等待中是特殊标签，不可改名');
      tag.name = name;
      tag.color = color(command.color);
      setDisplay(tag, command);
      break;
    }
    case 'remove': {
      findTag(next, command.id);
      next.tags = next.tags.filter(tag => tag.id !== command.id);
      for (const [id, tags] of Object.entries(next.assignments)) {
        const kept = tags.filter(tag => tag !== command.id);
        if (kept.length) next.assignments[id] = kept;
        else delete next.assignments[id];
      }
      // 文件夹手动打的标签里也去掉它。去掉后成了空的手动列表：保持「手动、一个都没有」，不改回自动汇总。
      for (const [id, folder] of Object.entries(next.folders ?? {})) {
        if (!Array.isArray(folder?.tags) || !folder.tags.includes(command.id)) continue;
        folder.tags = folder.tags.filter(tag => tag !== command.id);
        pruneFolder(next, id);
      }
      // 删掉的标签是某个会话唯一的自定义分组时，这个会话的覆盖标记也跟着撤掉（回到跟随文件夹）。
      for (const id of Object.keys(next.overrides ?? {})) {
        const groupTags = (next.assignments[id] ?? []).filter(assigned => isGroupTag(next.tags.find(tag => tag.id === assigned)));
        if (!groupTags.length) dropOverride(next, id);
      }
      break;
    }
    case 'assign': {
      const tag = findTag(next, command.id);
      const id = sessionId(command.sessionId);
      if (typeof command.enabled !== 'boolean') throw invalid('enabled 须为布尔值');
      const assigned = applyTagAssignment({ tags: next.tags, assignments: next.assignments, overrides: next.overrides }, id, tag.id, command.enabled);
      next.assignments = assigned.assignments;
      if (assigned.overrides) next.overrides = assigned.overrides;
      break;
    }
    case 'clear': {
      const id = sessionId(command.sessionId);
      delete next.assignments[id];
      dropOverride(next, id);
      break;
    }
    // 会话改回跟随所在文件夹：撤掉会话自己的覆盖标记，有效标签又由文件夹手动标签决定。
    case 'followFolder': {
      dropOverride(next, sessionId(command.sessionId));
      break;
    }
    case 'move': {
      const index = next.tags.findIndex(tag => tag.id === command.id);
      if (index < 0) throw invalid('标签已不存在，请刷新后重试', 404);
      const target = index + (command.direction === 'up' ? -1 : command.direction === 'down' ? 1 : NaN);
      if (!Number.isInteger(target) || target < 0 || target >= next.tags.length) throw invalid('标签已在边界，无法继续移动', 409);
      [next.tags[index], next.tags[target]] = [next.tags[target], next.tags[index]];
      break;
    }
    // 配置文件的入口：按 id 或 name 定位标签，只改样式，不动关联。
    case 'style': {
      const tag = command.id
        ? findTag(next, command.id)
        : next.tags.find(item => item.name.toLocaleLowerCase() === String(command.name ?? '').trim().toLocaleLowerCase());
      if (!tag) throw invalid('标签不存在，请刷新后重试', 404);
      if (command.color !== undefined) tag.color = color(command.color);
      if (command.icon !== undefined) tag.icon = icon(command.icon);
      setDisplay(tag, command);
      break;
    }
    // 整条排序：只给想要靠前的 id，其余保持原有相对顺序排在后面。
    case 'reorder': {
      if (!Array.isArray(command.ids)) throw invalid('ids 须为数组');
      const byId = new Map(next.tags.map(tag => [tag.id, tag]));
      const ordered = [];
      for (const id of command.ids) {
        const tag = byId.get(id);
        if (tag && !ordered.includes(tag)) ordered.push(tag);
      }
      for (const tag of next.tags) if (!ordered.includes(tag)) ordered.push(tag);
      next.tags = ordered;
      break;
    }
    // 记下已应用过的配置文件指纹，避免每次启动都覆盖用户手动改过的样式。
    // 「雪藏」：AI 专用，没有界面入口。snoozed 会话沉到「等待中」上面一层，
    // 直到 until（毫秒时间戳）为止；解锁时间一到自然回到正常分组。
    // until = FOREVER 表示永久压制：不自动解除，只能手动取消或被用户回话解除。
    case 'snooze': {
      const id = sessionId(command.sessionId);
      const until = Number(command.until);
      if (!Number.isFinite(until) || until <= Date.now()) throw invalid('until 须为将来的毫秒时间戳');
      if (!next.snoozes || typeof next.snoozes !== 'object') next.snoozes = {};
      next.snoozes[id] = until >= FOREVER ? FOREVER : Math.round(until);
      // 重新雪藏时清掉「刚解锁」标记。
      if (next.released) delete next.released[id];
      break;
    }
    // 压制的原因：一句话，作者是 AI，界面上只做悬浮显示，不参与排序。
    case 'note': {
      const id = sessionId(command.sessionId);
      if (!next.notes || typeof next.notes !== 'object') next.notes = {};
      if (command.text === undefined || command.text === null || command.text === '') delete next.notes[id];
      else if (typeof command.text !== 'string') throw invalid('text 须为字符串');
      else next.notes[id] = command.text.slice(0, 200);
      break;
    }
    case 'unsnooze': {
      const id = sessionId(command.sessionId);
      if (next.snoozes) delete next.snoozes[id];
      // 记下解锁时刻：到用户真正回话（会话有新活动）之前，行上挂一个小图标。
      // 用户一回话就解除的那种（responded）本来就已经回话了，不挂。
      if (command.responded === true) { if (next.released) delete next.released[id]; break; }
      if (!next.released || typeof next.released !== 'object') next.released = {};
      next.released[id] = Date.now();
      break;
    }
    // ── 文件夹（工作区）自己的那一层 ────────────────────────────────────────────
    // 和会话同一套逻辑：标签、雪藏、置顶。键是工作区 ID，和会话的键分开放（state.folders）。
    // 文件夹的标签：给了列表就是「手动设的」，从此不再汇总里面会话的标签；空列表也算手动（一个都不要）。
    // 要回到自动汇总用 folderAuto。
    case 'folderTags': {
      if (!Array.isArray(command.tagIds)) throw invalid('tagIds 须为数组');
      const ids = [...new Set(command.tagIds)];
      for (const id of ids) findTag(next, id);
      const key = workspaceKey(command.workspaceId);
      touchFolder(next, key).tags = ids;
      break;
    }
    // 改回自动汇总：文件夹的标签 = 里面会话标签的并集。
    case 'folderAuto': {
      const key = workspaceKey(command.workspaceId), folder = next.folders?.[key];
      if (folder) { delete folder.tags; pruneFolder(next, key); }
      break;
    }
    // 整个文件夹雪藏：里面的会话都算雪藏（取会话自己的和文件夹的里面晚的那个）。不给时间由命令行折成永久。
    case 'folderSnooze': {
      const key = workspaceKey(command.workspaceId);
      const until = Number(command.until);
      if (!Number.isFinite(until) || until <= Date.now()) throw invalid('until 须为将来的毫秒时间戳');
      const folder = touchFolder(next, key);
      folder.snooze = until >= FOREVER ? FOREVER : Math.round(until);
      if (command.note !== undefined && command.note !== null && command.note !== '') {
        if (typeof command.note !== 'string') throw invalid('note 须为字符串');
        folder.note = command.note.trim().slice(0, 200);
      }
      break;
    }
    case 'folderUnsnooze': {
      const key = workspaceKey(command.workspaceId), folder = next.folders?.[key];
      if (folder) { delete folder.snooze; delete folder.note; pruneFolder(next, key); }
      break;
    }
    case 'folderPin': {
      if (typeof command.pinned !== 'boolean') throw invalid('pinned 须为布尔值');
      const key = workspaceKey(command.workspaceId);
      if (command.pinned) touchFolder(next, key).pinned = true;
      else if (next.folders?.[key]) { delete next.folders[key].pinned; pruneFolder(next, key); }
      break;
    }
    case 'config': {
      if (typeof command.hash !== 'string' || !command.hash) throw invalid('hash 须为非空字符串');
      next.config = { hash: command.hash, at: Date.now() };
      break;
    }
    case 'appearance':
      if (!['tint', 'marks'].includes(command.value)) throw invalid('无效显示方式');
      next.appearance = command.value; break;
    // 进度条统计范围：置顶会话 / 未雪藏会话（默认）/ 全部会话。
    case 'progress':
      if (!PROGRESS_SCOPES.includes(command.value)) throw invalid('无效进度条统计范围');
      next.progress = command.value; break;
    default: throw invalid('未知操作');
  }
  next.revision++;
  return next;
}

/** SQLite transaction serializes independent Host instances; no read/modify/write JSON race. */
export function openStore(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS labels (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO labels VALUES (1, ?)').run(JSON.stringify(emptyState()));
  const get = db.prepare('SELECT value FROM labels WHERE id=1');
  const put = db.prepare('UPDATE labels SET value=? WHERE id=1');
  function snapshot() {
    const value = JSON.parse(get.get().value);
    if (value.version !== 1 || !Array.isArray(value.tags) || !value.assignments) throw new Error('标签数据库版本不受支持；未覆盖原数据');
    return value;
  }
  {
    const current = snapshot();
    let changed = false;
    if (current.appearance === 'both' || !['tint', 'marks'].includes(current.appearance)) {
      current.appearance = 'tint';
      delete current.appearanceMigrated;
      changed = true;
    }
    if (!PROGRESS_SCOPES.includes(current.progress)) {
      current.progress = DEFAULT_PROGRESS;
      changed = true;
    }
    for (const tag of current.tags) if (String(tag.color).toUpperCase() === '#8E8E93') { tag.color = '#6E6E73'; changed = true; }
    if (changed) put.run(JSON.stringify(current));
  }
  return {
    snapshot,
    // 出快照前把到期的雪藏落库。平时没有到期项，不开写事务。
    sweep(now = Date.now()) {
      const current = snapshot();
      if (releaseDue(current, now) === current) return current;
      db.exec('BEGIN IMMEDIATE');
      try {
        const locked = snapshot();
        const state = releaseDue(locked, now);
        if (state !== locked) put.run(JSON.stringify(state));
        db.exec('COMMIT');
        return state;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    mutate(command) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const state = reduce(snapshot(), command);
        put.run(JSON.stringify(state));
        db.exec('COMMIT');
        return state;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close() { db.close(); }
  };
}
