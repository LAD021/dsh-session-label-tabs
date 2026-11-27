// 会话排序规则——唯一的一份实现。
// 宿主直接 import；客户端由 scripts/build-client.mjs 把本文件内联进 client.js 的
// /* RANK_MODULE_START */ … /* RANK_MODULE_END */ 之间（test/rank.test.mjs 校验两边一致）。
//
// 智能排序（用户 2026-11-27：「一旦一个东西在运行，它就应该往下排，没有运行的还在上面」；
// 「如果目标停下来，他的排序还是按照他侧边写的上次 touch 时间」）：
//   置顶块（同一套规则，见 rankPinned；由宿主重新置顶来落实）
//   → 没在跑的（目标停了、受阻了、在等你回答，都不另算，一律按越久没动越靠上）
//   → 正在跑（目标在转圈，或回合进行中——不用盯着，沉到末尾）
//   → 被压制（先解锁的在前）
//   → 等待中
// 每一段内部都按「越久没动越靠上」排。到点的压制不算压制，会话立刻回到它该在的段。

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

/** 解锁时间的两段：当天 day 为空串，跨天是「M/D 」；time 是 HH:MM。行上的胶囊分开渲染这两段。 */
export function unlockParts(until) {
  const when = new Date(until), pad = value => String(value).padStart(2, '0');
  const now = new Date();
  const sameDay = when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
  return { day: sameDay ? '' : `${when.getMonth() + 1}/${when.getDate()} `, time: `${pad(when.getHours())}:${pad(when.getMinutes())}` };
}

/** 解封时间的文字形式（提示、无障碍标签用）：当天「（HH:MM 解锁）」，跨天「（M/D HH:MM 解锁）」。 */
export function unlockLabel(until) {
  const { day, time } = unlockParts(until);
  return `（${day}${time} 解锁）`;
}

/** 正在跑：目标在转圈，或回合进行中。 */
export function isRunning(id, goals, live) {
  return goals[id] === 'active' || live?.[id]?.running === true;
}

/**
 * 一批会话的顺序，置顶块和其余会话共用这一份：
 *   没在跑的（越久没动越靠上）→ 正在跑 → 被压制（先解锁的在前）→ 等待中（越久没动越靠上）
 * 空白会话不参与。
 */
function orderOf(items, { waiting, snoozes, goals, live, now }) {
  const held = activeSnoozes(snoozes, now);
  const stale = (left, right) => left.at - right.at || (left.id < right.id ? -1 : 1);
  const out = { idle: [], running: [], held: [], waiting: [] };
  for (const item of items) {
    if (item.blank) continue;
    const id = item.sessionId;
    const entry = { id, at: Number(item.updatedAt) || 0 };
    if (waiting.has(id)) out.waiting.push(entry);
    else if (held.has(id)) out.held.push({ ...entry, until: held.get(id) });
    else if (isRunning(id, goals, live)) out.running.push(entry);
    else out.idle.push(entry);
  }
  const ids = list => list.sort(stale).map(item => item.id);
  return [
    ...ids(out.idle),
    ...ids(out.running),
    ...out.held.sort((left, right) => left.until - right.until || stale(left, right)).map(item => item.id),
    ...ids(out.waiting),
  ];
}

/**
 * 置顶块的顺序：置顶的会话按同一套规则排。不在可见名单里的置顶（比如空会话）保持原相对顺序排在最后。
 * @param items   侧栏可见的会话
 * @param pinned  宿主当前的置顶顺序（前 → 后）
 * @returns 想要的置顶顺序（前 → 后），与 pinned 是同一组 id
 */
export function rankPinned({ items, pinned = [], waiting = new Set(), snoozes = {}, goals = {}, live, now = Date.now() }) {
  const set = new Set(pinned);
  const ordered = orderOf(items.filter(item => set.has(item.sessionId)), { waiting, snoozes, goals, live, now });
  const placed = new Set(ordered);
  return [...ordered, ...pinned.filter(id => !placed.has(id))];
}

/**
 * 排非置顶的会话。每次都用当前的 now 现算，不存结果。
 * @param items      [{ sessionId, updatedAt, blank }]，侧栏可见的会话
 * @param pinned     置顶的会话 id（置顶块见 rankPinned，这里跳过）
 * @param waiting    带「等待中」标签的会话 id 集合
 * @param snoozes    { 会话 id: 解锁毫秒时间戳 }，原样传入，到期的这里会滤掉
 * @param goals      { 会话 id: 目标状态 }，来自宿主快照
 * @param live       { 会话 id: { pendingInteraction, running } }，侧栏的实时会话状态，可不给
 * @param byWorkspace { 会话 id: 工作区 id }；给了就按工作区分组排，不给就排成一条
 * @returns 单列表时是会话 id 数组；按工作区分组时是 { 工作区 id: 会话 id 数组 }
 */
export function rankSessions({ items, pinned = [], waiting = new Set(), snoozes = {}, goals = {}, live, now = Date.now(), byWorkspace }) {
  const pinnedIds = new Set(pinned);
  const rest = items.filter(item => !pinnedIds.has(item.sessionId));
  const rule = { waiting, snoozes, goals, live, now };
  if (!byWorkspace) return orderOf(rest, rule);
  const groups = new Map();
  for (const item of rest) {
    const key = byWorkspace[item.sessionId];
    if (typeof key !== 'string' || key === '') continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return Object.fromEntries([...groups].map(([key, group]) => [key, orderOf(group, rule)]));
}
