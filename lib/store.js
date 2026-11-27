import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const emptyState = () => ({ version: 1, revision: 0, tags: [], assignments: {}, snoozes: {}, released: {}, appearance: 'tint' });

/**
 * 到期的压制搬进 released（记的是原定解锁时刻）。没有到期项就原样返回，不产生写入。
 * 压制到期靠这里生效：不想等宿主清扫的客户端可以自己按 until 过滤。
 */
export function releaseDue(state, now = Date.now()) {
  const due = Object.entries(state.snoozes ?? {}).filter(([, until]) => !(Number(until) > now));
  if (!due.length) return state;
  const snoozes = { ...(state.snoozes ?? {}) };
  const released = { ...(state.released ?? {}) };
  for (const [id, until] of due) {
    delete snoozes[id];
    released[id] = until;
  }
  return { ...state, snoozes, released, revision: state.revision + 1 };
}

/**
 * 用户在这个会话里说了一句话。只认真人发言（source.kind === 'user'）；
 * 每步都会注入的 <system-reminder>、时间快照、模型切换提示等不算。
 */
export function isUserPrompt(event) {
  return event?.type === 'user/message' && event.data?.source?.kind === 'user';
}

/**
 * 把置顶块排成想要的样子（前 → 后）。宿主的置顶顺序是「最近置顶在前」，手动账本管不到置顶块，
 * 所以只能请宿主重新置顶：新置顶会排到最前，于是把需要挪动的会话从后往前逐个「取消置顶再置顶」。
 * 已经按相对顺序排在后面的那一段不动，所以只写必须动的。顺序已经一致时不写。
 * @param controller 宿主 workspaceController（pinSession / unpinSession）
 * @param current    宿主当前的置顶顺序
 * @param order      想要的顺序；不是置顶的 id 忽略，没提到的置顶保持原相对顺序排在最后
 * @returns 是否动了。宿主操作连着失败时在此中断并抛出，已动的部分保留；下一轮快照按新现状再排
 */
export async function arrangePins(controller, current, order) {
  const pinned = new Set(current);
  const wanted = order.filter(id => pinned.has(id));
  const target = [...wanted, ...current.filter(id => !wanted.includes(id))];
  // target 从 keep 起的这一段，在 current 里已经是这个相对顺序：不用动
  const inRelativeOrder = tail => {
    let at = 0;
    for (const id of current) if (id === tail[at]) at += 1;
    return at === tail.length;
  };
  let keep = target.length;
  while (keep > 0 && inRelativeOrder(target.slice(keep - 1))) keep -= 1;
  if (keep === 0) return false;
  for (const id of target.slice(0, keep).reverse()) {
    await controller.unpinSession({ sessionId: id });
    // 取消置顶成功而置顶失败，这个会话会掉出置顶块：再试一次
    await controller.pinSession({ sessionId: id }).catch(() => controller.pinSession({ sessionId: id }));
  }
  return true;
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
  return id;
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
export function reduce(state, command, idFactory = randomUUID) {
  if (!command || typeof command !== 'object' || Array.isArray(command)) throw invalid('请求须为对象');
  const next = structuredClone(state);
  switch (command.op) {
    case 'create': {
      if (next.tags.length >= 256) throw invalid('最多创建 256 个标签');
      const tag = { id: idFactory(), name: tagName(next, command.name), color: color(command.color), icon: icon(command.icon) };
      next.tags.push(tag);
      if (command.sessionId !== undefined) {
        const id = sessionId(command.sessionId);
        next.assignments[id] = [...(own(next.assignments, id) ? next.assignments[id] : []), tag.id];
      }
      break;
    }
    case 'update': {
      const tag = findTag(next, command.id);
      // A stale editor must not overwrite another window's rename/recolor.
      if (command.expected && (tag.name !== command.expected.name || tag.color !== command.expected.color)) throw invalid('标签已在其他窗口修改，请刷新后再保存', 409);
      tag.name = tagName(next, command.name, tag.id);
      tag.color = color(command.color);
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
      break;
    }
    case 'assign': {
      findTag(next, command.id);
      const id = sessionId(command.sessionId);
      if (typeof command.enabled !== 'boolean') throw invalid('enabled 须为布尔值');
      const tags = new Set(own(next.assignments, id) ? next.assignments[id] : []);
      if (command.enabled) tags.add(command.id); else tags.delete(command.id);
      if (tags.size) next.assignments[id] = [...tags]; else delete next.assignments[id];
      break;
    }
    case 'clear': delete next.assignments[sessionId(command.sessionId)]; break;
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
    // 「压制」：AI 专用，没有界面入口。snoozed 会话沉到「等待中」上面一层，
    // 直到 until（毫秒时间戳）为止；解锁时间一到自然回到正常分组。
    case 'snooze': {
      const id = sessionId(command.sessionId);
      const until = Number(command.until);
      if (!Number.isFinite(until) || until <= Date.now()) throw invalid('until 须为将来的毫秒时间戳');
      if (!next.snoozes || typeof next.snoozes !== 'object') next.snoozes = {};
      next.snoozes[id] = Math.round(until);
      // 重新压制时清掉「刚解锁」标记。
      if (next.released) delete next.released[id];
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
    case 'config': {
      if (typeof command.hash !== 'string' || !command.hash) throw invalid('hash 须为非空字符串');
      next.config = { hash: command.hash, at: Date.now() };
      break;
    }
    case 'appearance':
      if (!['tint', 'marks'].includes(command.value)) throw invalid('无效显示方式');
      next.appearance = command.value; break;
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
    for (const tag of current.tags) if (String(tag.color).toUpperCase() === '#8E8E93') { tag.color = '#6E6E73'; changed = true; }
    if (changed) put.run(JSON.stringify(current));
  }
  return {
    snapshot,
    // 出快照前把到期的压制落库。平时没有到期项，不开写事务。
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
