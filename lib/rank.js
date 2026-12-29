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
//
// 文件夹（工作区）和会话走同一条阶梯（rankFolders）。文件夹自己还有一层手动状态——标签、雪藏、置顶
// （state.folders）——有效雪藏、有效标签怎么算，都在下面「文件夹自己的那一层」那一段。

// ── 标签类别与有效标签：唯一规则 ───────────────────────────────────────────────
// 分组和标签是两样东西：分组进左侧栏、用来归类筛选、不带颜色；标签只上色、不进左侧栏。
// 判别口径只改这一处：showInSidebar === false 的是标签，其余是分组（「等待中」固定算分组）。
export function isWaiting(tag) {
  return tag?.name === '等待中';
}
export function tagKind(tag) {
  return isWaiting(tag) || tag?.showInSidebar !== false ? 'group' : 'label';
}
export function isGroupTag(tag) {
  return tagKind(tag) === 'group';
}
export function showInSidebar(tag) {
  return isGroupTag(tag);
}
// 分组永远不带颜色（库里残留的 showColor 一概不算）；标签默认上色，配置文件里可单独关掉。
export function showColor(tag) {
  return isWaiting(tag) || (tagKind(tag) === 'label' && tag?.showColor !== false);
}
/** 标签 id 是不是分组。 */
export function isGroupId(tags, id) {
  const tag = (tags || []).find(item => item.id === id);
  return !!tag && isGroupTag(tag);
}
/** 有效标签里有没有分组（「无分组」自动分组 = 一个分组标签都没有；只带颜色标签也算无分组）。 */
export function hasGroupTag(tags, ids) {
  return (ids || []).some(id => isGroupId(tags, id));
}
/** 会话自己改过分组（覆盖所在文件夹的手动标签）。 */
export function sessionOverridden(overrides, sessionId) {
  return overrides?.[sessionId] === true;
}
/** 进度条统计范围：置顶会话（默认）/ 未雪藏会话 / 全部会话。 */
export const PROGRESS_SCOPES = ['pinned', 'active', 'all'];
export const DEFAULT_PROGRESS = 'pinned';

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

// ── 文件夹（工作区）自己的那一层：手动标签、雪藏、置顶 ──────────────────────────
// 用户 2026-12-17：「我们把会话和文件夹用同样的逻辑来管理」；上午对另一个会话说的
// 「你先让他们继承标签，然后我来修改」「如果里面有任务，那么就用和那个任务那个对话同款的标签」。

/** 文件夹自己的那一层（state.folders[工作区 id]）；没有就返回 undefined。 */
export function folderState(folders, workspaceId) {
  const folder = folders?.[workspaceId];
  return folder && typeof folder === 'object' ? folder : undefined;
}

/** 文件夹被雪藏且还没到期：返回解锁时刻；否则 0。 */
export function folderHeldUntil(folders, workspaceId, now = Date.now()) {
  const until = Number(folderState(folders, workspaceId)?.snooze);
  return Number.isFinite(until) && until > now ? until : 0;
}

/** 文件夹手动设的标签列表；没手动设过（自动汇总）返回 null。空数组是「手动、一个都不要」。 */
export function folderManualTags(folders, workspaceId) {
  const tags = folderState(folders, workspaceId)?.tags;
  return Array.isArray(tags) ? tags : null;
}

/**
 * 把文件夹的雪藏摊到它里面的会话上：会话取「自己的」和「所在文件夹的」里面晚的那个。
 * 只做加法、不看时间（到没到期由用的人按 now 判断），过期条目留着，和会话雪藏一个口径。
 * 没有任何文件夹雪藏时原样返回传入的 snoozes。
 * @param byWorkspace { 会话 id: 工作区 id }
 */
export function withFolderSnoozes(snoozes, folders, byWorkspace) {
  if (!folders || !byWorkspace) return snoozes;
  let out;
  for (const [sessionId, key] of Object.entries(byWorkspace)) {
    const until = folderHeldUntil(folders, key, 0);
    if (!until || Number(snoozes?.[sessionId]) >= until) continue;
    out ??= { ...snoozes };
    out[sessionId] = until;
  }
  return out ?? snoozes;
}

/** 还没到期的雪藏（含文件夹摊下来的）：会话 id → 解锁时刻。 */
export function effectiveSnoozes(snoozes, folders, byWorkspace, now = Date.now()) {
  return activeSnoozes(withFolderSnoozes(snoozes, folders, byWorkspace), now);
}

/**
 * 文件夹的有效标签：手动设过就用手动的，否则是里面会话标签的并集。
 * 手动设过之后，里面没单独改过分组的会话有效标签也是这个列表（见 sessionTagIds / overrides）。
 * @param sessionIds 这个文件夹里的会话
 * @returns 标签 id 数组（去重）；一个都没有返回空数组
 */
export function folderTagIds({ folders, assignments = {}, workspaceId, sessionIds = [] }) {
  const manual = folderManualTags(folders, workspaceId);
  if (manual) return [...manual];
  const out = new Set();
  for (const id of sessionIds) for (const tag of assignments[id] ?? []) out.add(tag);
  return [...out];
}

/**
 * 会话的有效标签（唯一规则）：
 *   - 分组：会话自己改过分组（overrides）→ 自己的分组；否则所在文件夹手动设过标签（空数组也算）→ 文件夹的；
 *     否则 → 自己的。
 *   - 颜色标签：永远用会话自己的，叠加在分组后面（文件夹手动时也不收走）。
 *   用户 2026-12-18：「异步算法我已经拿掉分组了怎么还在分组」——在文件夹上拿掉的，里面的会话不该还留在那个分组里。
 *   会话自己的分组标签不删，改回自动汇总（folders 里不再是数组）或「改回跟随文件夹」就回来。
 * @returns 标签 id 数组（去重）
 */
export function sessionTagIds({ tags, folders, assignments = {}, overrides = {}, sessionId, workspaceId }) {
  const own = assignments[sessionId] ?? [];
  const manual = folderManualTags(folders, workspaceId);
  if (manual && !sessionOverridden(overrides, sessionId)) {
    return [...new Set([...manual, ...own.filter(id => !isGroupId(tags, id))])];
  }
  return [...new Set(own)];
}

/**
 * 给会话打 / 去一个标签后的 assignments + overrides（唯一规则；宿主 reduce 和客户端乐观叠加共用）。
 * 改的是分组标签时置会话级覆盖（这个会话以自己为准，不再跟所在文件夹的手动标签）；颜色标签不动覆盖。
 */
export function applyTagAssignment({ tags, assignments = {}, overrides = {} }, sessionId, tagId, enabled) {
  const ids = new Set(assignments[sessionId] ?? []);
  if (enabled) ids.add(tagId); else ids.delete(tagId);
  const nextAssignments = { ...assignments };
  if (ids.size) nextAssignments[sessionId] = [...ids]; else delete nextAssignments[sessionId];
  const nextOverrides = isGroupId(tags, tagId) ? { ...overrides, [sessionId]: true } : overrides;
  return { assignments: nextAssignments, ...(nextOverrides && Object.keys(nextOverrides).length ? { overrides: nextOverrides } : {}) };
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
 * 一个会话落在哪一段（置顶不算，由调用方先分出去）：
 *   1 没在跑的 → 2 正在跑 → 3 被雪藏 → 4 等待中。空白会话不参与，返回 undefined。
 * 判定优先级：等待中 > 雪藏 > 在跑 > 没在跑。
 * @param held 还没到期的雪藏（Map，可以含文件夹摊下来的）
 */
function bandOf(item, { waiting, running }, held) {
  if (!item || item.blank) return undefined;
  const id = item.sessionId;
  if (waiting.has(id)) return 4;
  if (held.has(id)) return 3;
  if (running.has(id)) return 2;
  return 1;
}

// pinned 可以是数组，也可以是集合（客户端里置顶是 Set）。不写 instanceof：客户端和测试不在同一个 realm，跨域的 Set 认不出来。
function isPinned(pinned, id) {
  return typeof pinned?.has === 'function' ? pinned.has(id) : Array.isArray(pinned) ? pinned.includes(id) : false;
}

/**
 * 一个会话现在落在哪一段，分法与 orderOf 相同：
 *   0 置顶 → 1 没在跑的 → 2 正在跑 → 3 被雪藏 → 4 等待中。空白会话不参与，返回 undefined。
 * @param item    { sessionId, updatedAt, blank }
 * @param pinned  置顶的会话 id
 */
export function sessionBand(item, { pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
  if (!item || item.blank) return undefined;
  if (isPinned(pinned, item.sessionId)) return 0;
  return bandOf(item, { waiting, running }, activeSnoozes(snoozes, now));
}

/**
 * 文件夹（工作区）的顺序，和会话走同一条阶梯：
 *   自己置顶的 → 有置顶会话的 → 里面有没在跑的 → 里面只有在跑的 → 雪藏的 → 里面只有等待中的 → 空文件夹。
 * 文件夹落在它里面最靠前的那一段；同一段里按「落在这一段里的会话中越久没动的」排（越久没动越靠上）。
 * 文件夹自己雪藏的落在「雪藏」段，里面的会话也都算雪藏。「雪藏」段里的先后和别的段一样看越久没动，
 * 不按解锁时间（会话才是先解锁的在前；文件夹这一层 1.3.0 起就是这么排的，没改）。
 * 空文件夹保持原来的相对顺序，沉在最后。
 * @param items       侧栏可见的会话
 * @param byWorkspace { 会话 id: 工作区 id }
 * @param order       文件夹原来的顺序（工作区 id，前 → 后）
 * @param folders     state.folders：文件夹自己的那一层
 * @returns { order: 工作区 id 的新顺序（与 order 是同一组 id）, bands: { 工作区 id: 段号 } }
 */
export function rankFolders({ items, byWorkspace, order = [], pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now(), folders = {} }) {
  const rule = { waiting, running };
  const held = effectiveSnoozes(snoozes, folders, byWorkspace, now);
  const slots = new Map(order.map((id, index) => [id, { id, index, band: 9, sub: 1, at: 0, locked: false }]));
  for (const slot of slots.values()) {
    // 自己置顶的排在所有带置顶会话的文件夹前面，彼此保持宿主给的顺序
    if (folderState(folders, slot.id)?.pinned === true) { slot.band = 0; slot.sub = 0; continue; }
    // 自己雪藏的落在「雪藏」段：里面的会话不再决定它在哪一段，只用来定这一段里的先后
    if (folderHeldUntil(folders, slot.id, now)) { slot.band = 3; slot.at = Infinity; slot.locked = true; }
  }
  for (const item of items) {
    const key = byWorkspace?.[item.sessionId];
    const slot = typeof key === 'string' ? slots.get(key) : undefined;
    // 自己置顶的文件夹不再看里面的会话
    if (!slot || slot.sub === 0 || item.blank) continue;
    const at = Number(item.updatedAt) || 0;
    if (slot.locked) { slot.at = Math.min(slot.at, at); continue; }
    const band = isPinned(pinned, item.sessionId) ? 0 : bandOf(item, rule, held);
    if (band === undefined) continue;
    if (band < slot.band || (band === slot.band && at < slot.at)) { slot.band = band; slot.at = at; }
  }
  // 自己雪藏、里面没有会话（或只有空白会话）的文件夹：排在「雪藏」段最前，彼此保持原顺序
  for (const slot of slots.values()) if (slot.at === Infinity) slot.at = 0;
  const ranked = [...slots.values()].sort((left, right) => left.band - right.band || left.sub - right.sub || (left.band === 9 ? 0 : left.at - right.at) || left.index - right.index);
  return { order: ranked.map(slot => slot.id), bands: Object.fromEntries(ranked.map(slot => [slot.id, slot.band])) };
}
