// 会话排序规则——唯一的一份实现。
// 宿主直接 import；客户端由 scripts/build-client.mjs 把本文件内联进 client.js 的
// /* RANK_MODULE_START */ … /* RANK_MODULE_END */ 之间（test/rank.test.mjs 校验两边一致）。
//
// 智能排序（用户 2026-11-27：「一旦一个东西在运行，它就应该往下排，没有运行的还在上面」；
// 「如果目标停下来，他的排序还是按照他侧边写的上次 touch 时间」）：
//   置顶块（同一套规则，见 rankPinned）
//   → 没在跑的（目标停了、受阻了、在等你回答，都不另算，一律按越久没动越靠上）
//   → 正在跑（回合正在进行，或刚停不到 3 秒——不用盯着，沉到末尾）
//   → 被雪藏（先解锁的在前）
//   → 等待中
// 每一段内部都按「越久没动越靠上」排。到点的雪藏不算雪藏，会话立刻回到它该在的段。
// 「正在跑」只看回合是否在飞，不看目标状态：目标 active 只说明目标启用着，停下、重启后都还是 active。

/** 还没到期的雪藏：会话 id → 解锁毫秒时间戳。 */
export function activeSnoozes(snoozes, now = Date.now()) {
  const map = new Map();
  for (const [sessionId, until] of Object.entries(snoozes || {})) {
    if (Number(until) > now) map.set(sessionId, Number(until));
  }
  return map;
}

/** 最近一个解锁时刻；没有雪藏中的会话返回 0。用来定时重算。 */
/**
 * 进统计的会话：被雪藏（定时／永久）的不算，它们只是先放着。
 * 侧栏照样显示它们，只是不进进度条的分母。
 */
export function countable(visible, snoozes, now = Date.now()) {
  const held = activeSnoozes(snoozes, now);
  return [...visible].filter(id => !held.has(id));
}

/** 永久雪藏的标记时刻：与 store 的 FOREVER 一致（2145 年才到，等同永不自动解除）。 */
export const FOREVER = 4102444800000;
export const isForever = until => Number(until) >= FOREVER;

export function nextUnlock(snoozes, now = Date.now()) {
  let at = 0;
  for (const until of activeSnoozes(snoozes, now).values()) if (!isForever(until) && (!at || until < at)) at = until;
  return at;
}

/** 解锁时间的两段：当天 day 为空串，跨天是「M/D 」；time 是 HH:MM。行上的胶囊分开渲染这两段。 */
export function unlockParts(until) {
  if (isForever(until)) return { day: '', time: '永久', forever: true };
  const when = new Date(until), pad = value => String(value).padStart(2, '0');
  const now = new Date();
  const sameDay = when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
  return { day: sameDay ? '' : `${when.getMonth() + 1}/${when.getDate()} `, time: `${pad(when.getHours())}:${pad(when.getMinutes())}` };
}

/** 解封时间的文字形式（提示、无障碍标签用）：当天「（HH:MM 解锁）」，跨天「（M/D HH:MM 解锁）」。 */
export function unlockLabel(until) {
  if (isForever(until)) return '（永久雪藏）';
  const { day, time } = unlockParts(until);
  return `（${day}${time} 解锁）`;
}

/**
 * 回合结束后多久之内还算在跑：只用来跨过「目标一轮接一轮」的空档（近 7 天实测，这种空档不到 1 秒）。
 * 再长就是停了（用户 2026-11-27：「只要是正在跑，你就把它压下去……出了问题，它弹回来，然后它又跑起来，那不就又弹下去了吗」）。
 */
export const RUNNING_GRACE_MS = 3000;

/**
 * 正在跑的会话集合：回合在飞的，加上 RUNNING_GRACE_MS 内跑过的。
 * @param live   { 会话 id: { running } }，侧栏的实时会话状态，可不给
 * @param ranAt  每个会话最后一次在飞的毫秒时间戳，可不给
 */
export function runningIds(live, ranAt, now = Date.now()) {
  const out = new Set();
  for (const [id, state] of Object.entries(live || {})) if (state?.running === true) out.add(id);
  for (const [id, at] of ranAt || []) if (now - at < RUNNING_GRACE_MS) out.add(id);
  return out;
}

/**
 * 一批会话的顺序，置顶块和其余会话共用这一份：
 *   没在跑的（越久没动越靠上）→ 正在跑（越久没动越靠上）→ 被雪藏（先解锁的在前）→ 等待中（越久没动越靠上）
 * 空白会话不参与。
 */
function orderOf(items, { waiting, snoozes, running, now }) {
  const held = activeSnoozes(snoozes, now);
  const stale = (left, right) => left.at - right.at || (left.id < right.id ? -1 : 1);
  const out = { idle: [], running: [], held: [], waiting: [] };
  for (const item of items) {
    if (item.blank) continue;
    const id = item.sessionId;
    const entry = { id, at: Number(item.updatedAt) || 0 };
    if (waiting.has(id)) out.waiting.push(entry);
    else if (held.has(id)) out.held.push({ ...entry, until: held.get(id) });
    else if (running.has(id)) out.running.push(entry);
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
export function rankPinned({ items, pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
  const set = new Set(pinned);
  const ordered = orderOf(items.filter(item => set.has(item.sessionId)), { waiting, snoozes, running, now });
  const placed = new Set(ordered);
  return [...ordered, ...pinned.filter(id => !placed.has(id))];
}

/**
 * 排非置顶的会话。每次都用当前的 now 现算，不存结果。
 * @param items      [{ sessionId, updatedAt, blank }]，侧栏可见的会话
 * @param pinned     置顶的会话 id（置顶块见 rankPinned，这里跳过）
 * @param waiting    带「等待中」标签的会话 id 集合
 * @param snoozes    { 会话 id: 解锁毫秒时间戳 }，原样传入，到期的这里会滤掉
 * @param running    正在跑的会话 id 集合，见 runningIds
 * @param byWorkspace { 会话 id: 工作区 id }；给了就按工作区分组排，不给就排成一条
 * @returns 单列表时是会话 id 数组；按工作区分组时是 { 工作区 id: 会话 id 数组 }
 */
export function rankSessions({ items, pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now(), byWorkspace }) {
  const pinnedIds = new Set(pinned);
  const rest = items.filter(item => !pinnedIds.has(item.sessionId));
  const rule = { waiting, snoozes, running, now };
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

/**
 * 一个会话现在落在哪一段，分法与 orderOf 相同：
 *   0 置顶 → 1 没在跑的 → 2 正在跑 → 3 被雪藏 → 4 等待中。空白会话不参与，返回 undefined。
 * @param item    { sessionId, updatedAt, blank }
 * @param pinned  置顶的会话 id
 */
export function sessionBand(item, { pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
  if (!item || item.blank) return undefined;
  const id = item.sessionId;
  // pinned 可以是数组，也可以是集合（客户端里置顶是 Set）。不写 instanceof：客户端和测试不在同一个 realm，跨域的 Set 认不出来。
  const isPinned = typeof pinned?.has === 'function' ? pinned.has(id) : Array.isArray(pinned) ? pinned.includes(id) : false;
  if (isPinned) return 0;
  if (waiting.has(id)) return 4;
  if (activeSnoozes(snoozes, now).has(id)) return 3;
  if (running.has(id)) return 2;
  return 1;
}

/**
 * 文件夹（工作区）的顺序，和会话走同一条阶梯：
 *   有置顶会话的 → 里面有没在跑的 → 里面只有在跑的 → 里面的会话全被雪藏 → 里面只有等待中的 → 空文件夹。
 * 文件夹落在它里面最靠前的那一段；同一段里按「落在这一段里的会话中越久没动的」排（越久没动越靠上）。
 * 空文件夹保持原来的相对顺序，沉在最后。
 * @param items       侧栏可见的会话
 * @param byWorkspace { 会话 id: 工作区 id }
 * @param order       文件夹原来的顺序（工作区 id，前 → 后）
 * @returns { order: 工作区 id 的新顺序（与 order 是同一组 id）, bands: { 工作区 id: 段号 } }
 */
export function rankFolders({ items, byWorkspace, order = [], pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
  const rule = { pinned, waiting, snoozes, running, now };
  const slots = new Map(order.map((id, index) => [id, { id, index, band: 9, at: 0 }]));
  for (const item of items) {
    const key = byWorkspace?.[item.sessionId];
    const slot = typeof key === 'string' ? slots.get(key) : undefined;
    if (!slot) continue;
    const band = sessionBand(item, rule);
    if (band === undefined) continue;
    const at = Number(item.updatedAt) || 0;
    if (band < slot.band || (band === slot.band && at < slot.at)) { slot.band = band; slot.at = at; }
  }
  const ranked = [...slots.values()].sort((left, right) => left.band - right.band || (left.band === 9 ? 0 : left.at - right.at) || left.index - right.index);
  return { order: ranked.map(slot => slot.id), bands: Object.fromEntries(ranked.map(slot => [slot.id, slot.band])) };
}
