// 会话排序规则——唯一的一份实现。
// 宿主直接 import；客户端由 scripts/build-client.mjs 把本文件内联进 client.js 的
// /* RANK_MODULE_START */ … /* RANK_MODULE_END */ 之间（test/rank.test.mjs 校验两边一致）。
//
// 智能排序：
//   置顶块（宿主自己排；带「等待中」的置顶由 settlePins 沉到置顶块末尾）
//   → 需要我反馈（目标受阻 / 暂停，或会话停在等你回答）
//   → 正在跑（目标在转圈，或回合进行中）
//   → 其余
//   → 被压制（先解锁的在前）
//   → 等待中
// 每一段内部都按「越久没动越靠上」排。到点的压制不算压制，会话立刻回到它该在的段。
// 按工作区分组时，每个工作区各自排各自的。

/** 还没到期的压制：会话 id → 解锁毫秒时间戳。 */
export function activeSnoozes(snoozes, now = Date.now()) {
  const map = new Map();
  for (const [sessionId, until] of Object.entries(snoozes || {})) {
    if (Number(until) > now) map.set(sessionId, Number(until));
  }
  return map;
}

/** 最近一个解锁时刻；没有压制中的会话返回 0。用来定时重算。 */
export function nextUnlock(snoozes, now = Date.now()) {
  let at = 0;
  for (const until of activeSnoozes(snoozes, now).values()) if (!at || until < at) at = until;
  return at;
}

/** 行上的解封时间：当天只写 HH:MM，跨天写 M/D HH:MM。 */
export function unlockLabel(until) {
  const when = new Date(until), pad = value => String(value).padStart(2, '0');
  const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
  const now = new Date();
  const sameDay = when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
  return `（${sameDay ? '' : `${when.getMonth() + 1}/${when.getDate()} `}${time} 解锁）`;
}

/** 需要我反馈：目标受阻 / 暂停，或会话停在等你回答上。 */
export function needsMe(id, goals, live) {
  return goals[id] === 'blocked' || goals[id] === 'paused' || live?.[id]?.pendingInteraction !== undefined;
}

/** 正在跑：目标在转圈，或回合进行中。 */
export function isRunning(id, goals, live) {
  return goals[id] === 'active' || live?.[id]?.running === true;
}

/**
 * 排会话。每次都用当前的 now 现算，不存结果。
 * @param items      [{ sessionId, updatedAt, blank }]，侧栏可见的会话
 * @param pinned     置顶的会话 id（置顶块由宿主排，这里跳过）
 * @param waiting    带「等待中」标签的会话 id 集合
 * @param snoozes    { 会话 id: 解锁毫秒时间戳 }，原样传入，到期的这里会滤掉
 * @param goals      { 会话 id: 目标状态 }，来自宿主快照
 * @param live       { 会话 id: { pendingInteraction, running } }，侧栏的实时会话状态，可不给
 * @param byWorkspace { 会话 id: 工作区 id }；给了就按工作区分组排，不给就排成一条
 * @returns 单列表时是会话 id 数组；按工作区分组时是 { 工作区 id: 会话 id 数组 }
 */
export function rankSessions({ items, pinned = [], waiting = new Set(), snoozes = {}, goals = {}, live, now = Date.now(), byWorkspace }) {
  const pinnedIds = new Set(pinned);
  const held = activeSnoozes(snoozes, now);
  const stale = (left, right) => left.at - right.at || (left.id < right.id ? -1 : 1);
  const buckets = new Map();
  for (const item of items) {
    const id = item.sessionId;
    if (item.blank || pinnedIds.has(id)) continue;
    const key = byWorkspace ? byWorkspace[id] : '';
    if (typeof key !== 'string' || (byWorkspace && key === '')) continue;
    if (!buckets.has(key)) buckets.set(key, { live: [], held: [], waiting: [] });
    const bucket = buckets.get(key);
    const entry = { id, at: Number(item.updatedAt) || 0 };
    if (waiting.has(id)) bucket.waiting.push(entry);
    else if (held.has(id)) bucket.held.push({ ...entry, until: held.get(id) });
    else bucket.live.push({ ...entry, rank: needsMe(id, goals, live) ? 0 : isRunning(id, goals, live) ? 1 : 2 });
  }
  const ordered = {};
  for (const [key, bucket] of buckets) {
    ordered[key] = [
      ...bucket.live.sort((left, right) => left.rank - right.rank || stale(left, right)),
      ...bucket.held.sort((left, right) => left.until - right.until || stale(left, right)),
      ...bucket.waiting.sort(stale),
    ].map(entry => entry.id);
  }
  return byWorkspace ? ordered : (ordered[''] || []);
}
