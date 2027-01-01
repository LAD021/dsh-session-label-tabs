window.__ModuleLoader__.load({
  id: 'dsh-session-label-tabs',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const NS = 'youxia-session-labels';
    const COLORS = ['#FF3B30', '#FF9500', '#C8960A', '#34C759', '#32ADE6', '#007AFF', '#AF52DE', '#FF2D55', '#A2845E', '#6E6E73'];
    const COLOR_NAMES = ['红色', '橙色', '黄色', '绿色', '青色', '蓝色', '紫色', '粉色', '棕色', '灰色'];
    const tone = color => String(color).toUpperCase() === '#8E8E93' ? '#6E6E73' : color;
    // 标签类别与有效标签的唯一规则在 lib/rank.js（内联在下面）：isWaiting / tagKind / showInSidebar /
    // showColor / isGroupId / hasGroupTag / sessionOverridden / sessionTagIds / applyTagAssignment。
    // 库里存的显示标志（缺省为 true），用于保存时的并发核对。
    const displayOf = tag => ({ showColor: tag?.showColor !== false, showInSidebar: tag?.showInSidebar !== false });
    const neutral = 'var(--dsw-alias-label-secondary,#888)';
    const tagTone = tag => showColor(tag) ? tone(tag.color) : neutral;
    // 分组不带颜色；库里仍要放一个合法的颜色值。
    const GROUP_COLOR = '#6E6E73';
    // 「智能排序」自己的图标：三条递减横线（排序）+ 右上角星（智能）。
    const SMART_SORT_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">'
      + '<path d="M3 6h11M3 12h8M3 18h5"/>'
      + '<path d="M18.5 3.2l1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1z" fill="currentColor" stroke="none"/>'
      + '</svg>';
    const EMPTY = { revision: -1, tags: [], assignments: {}, appearance: 'tint' };
    const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
    const idsFor = (state, id) => own(state.assignments, id) ? state.assignments[id] : [];
    // 会话的有效标签：规则只有一份，在 lib/rank.js 的 sessionTagIds（内联在下面）。
    function tagsOf(state, id, workspaceId) {
      return sessionTagIds({ tags: state.tags, folders: state.folders, assignments: state.assignments, overrides: state.overrides, sessionId: id, workspaceId });
    }
    // 进度条统计范围：pinned（默认）/ active / all，见 lib/rank.js 的 PROGRESS_SCOPES / DEFAULT_PROGRESS。
    const progressOf = state => PROGRESS_SCOPES.includes(state?.progress) ? state.progress : DEFAULT_PROGRESS;
    // 宿主半边支持文件夹标签 / 雪藏 / 置顶：快照里带 folders 这一块才算（旧宿主不带）。
    const foldersSupported = state => !!state && typeof state.folders === 'object' && state.folders !== null;
    function matches(state, id, filter, workspaceId) {
      const ids = tagsOf(state, id, workspaceId);
      if (filter.untagged) return !ids.length;
      // 「无分组」自动分组：有效标签里没有任何分组标签（只有颜色标签也算无分组）
      if (filter.nogroup) return !hasGroupTag(state.tags, ids);
      if (!filter.ids.length) return true;
      return filter.mode === 'all' ? filter.ids.every(tag => ids.includes(tag)) : filter.ids.some(tag => ids.includes(tag));
    }
    // 状态视图（左侧栏的「等我」「在跑」「无任务」三个入口）：和标签筛选互斥，filter.status 有值就是它在生效。
    const STATUSES = ['waiting', 'running', 'empty'];
    const statusOf = filter => (STATUSES.includes(filter?.status) ? filter.status : '');
    // 一个会话在当前筛选下留不留（纯函数）。状态视图只看会话自己的实时状态：
    //   等我 = 官方状态表里等用户处理的（审批 / 计划待审 / 提问），和会话行上的橙点是同一个来源；
    //   在跑 = 回合在飞（含 3 秒余量，见 runningIds）；
    //   无任务不看会话，一条都不留——只留没有可见会话的文件夹（见 hiddenKey），空白的新会话由 filterSnapshot 另留。
    function sessionMatches(state, id, filter, workspaceId, live = {}) {
      const status = statusOf(filter);
      if (status === 'waiting') return live.pending?.has(id) === true;
      if (status === 'running') return live.running?.has(id) === true;
      if (status === 'empty') return false;
      return matches(state, id, filter, workspaceId);
    }
    function filterSnapshot(snapshot, state, filter, workspaceOf, live = {}) {
      if (!filterActive(filter)) return snapshot;
      // 「无任务」只对文件夹有意义：单列表视图里没有文件夹行，当作没筛选
      if (statusOf(filter) === 'empty' && !live.grouped) return snapshot;
      if (!Array.isArray(snapshot?.ids) || !snapshot.byId) return snapshot;
      const ids = snapshot.ids.filter(id => snapshot.byId[id]?.blank || sessionMatches(state, id, filter, workspaceOf?.[id], live));
      return { ...snapshot, ids, byId: Object.fromEntries(ids.map(id => [id, snapshot.byId[id]])) };
    }
    const filterActive = f => f.untagged || f.nogroup === true || f.ids.length > 0 || !!statusOf(f);
    // 按会话 ID 选同色系变体：筛选、重排、重新加载都不换色。
    const rowTints = [['-20', '.83'], ['-7', '.65'], ['8', '.96'], ['20', '.76']];
    function rowTint(id) {
      let hash = 2166136261;
      for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
      return rowTints[(hash >>> 0) % rowTints.length];
    }
    const titleTag = (tags, selectedId) => tags.find(tag => tag.id === selectedId && showColor(tag)) || tags.find(showColor);
    // 新会话自动跟随当前标签：只有单标签筛选才有唯一目标；多选 / 未打标 / 无分组 / 全部不跟。
    const followTarget = filter => (!filter.untagged && !filter.nogroup && !statusOf(filter) && filter.ids.length === 1) ? filter.ids[0] : null;
    // 新会话默认带的标签，按名字找，库里没有这个标签就不打。
    // 用户 2026-12-06：「我所有的新的东西，默认给一个一直跑标签……这样子我就可以方便取消。」
    const DEFAULT_TAG = '一直跑';
    // 新会话默认打哪些标签：
    //   - 库里的默认标签「一直跑」（如果还在）；
    //   - 当前停在某个分组（筛选只有一个标签）下新建的会话，默认放进这个分组（用户 2026-12-29）。
    function autoTags(tags, currentFilter) {
      const out = tags.filter(tag => tag.name === DEFAULT_TAG);
      const follow = currentFilter ? followTarget(currentFilter) : null;
      const hit = follow ? tags.find(tag => tag.id === follow) : null;
      if (hit && !out.some(tag => tag.id === hit.id)) out.push(hit);
      return out;
    }
    // 刚被用到：更新时间在最近这段时间内。用来区分「第一次被用」和「旧的会话记录姗姗来迟」。
    const RECENT_MS = 10 * 60 * 1000;
    // 找出这一轮该打标的新会话。known 是上一轮的 { seen, blank }，null 表示还没有基准。
    //   fresh     这一轮新出现的，而且是空白的或刚建的；
    //   firstUse  上一轮还空白、这一轮第一次被用到的——点「新建」常常复用的是早就存在的空白会话，只认「新出现」会漏掉它。
    // 同时给出下一轮的 { seen, blank }。不写 instanceof Set：客户端和测试跑在不同 realm，跨域 Set 认不出来。
    function newSessions(known, ids, byId, now) {
      const blank = id => byId?.[id]?.blank === true;
      const recent = id => now - Number(byId?.[id]?.updatedAt || 0) < RECENT_MS;
      const live = new Set(ids);
      const fresh = known ? ids.filter(id => !known.seen.has(id) && (blank(id) || recent(id))) : [];
      const firstUse = known ? [...known.blank].filter(id => live.has(id) && !blank(id) && recent(id)) : [];
      return { fresh, firstUse, next: { seen: new Set(ids), blank: ids.filter(blank) } };
    }
    // 这一轮真正要去补默认标签的会话 id（字符串数组）：新出现的 + 老空白会话第一次被用到的，
    // 去掉已归档的、本客户端打过又被用户取消的、已经有默认标签的。
    // autoTagged 以前只记「这个 id 打过标」；现在记「这个 id 上次自动打的是哪一组标签」（签名），
    // 换了分组（筛选变了）就允许重新打——不然在小事下新建的会话会一直留着上次在「一线研究」打的标。
    function autoTagPlan(born, { archived, autoTagged, hasDefault, signature }) {
      const done = id => typeof autoTagged?.get === 'function'
        ? autoTagged.get(id) === signature
        : autoTagged?.has?.(id) === true;
      return [...born.fresh, ...born.firstUse].filter(id => !archived.has(id) && !done(id) && !hasDefault(id));
    }
    // 自动打标时，会话身上当前还带着的、不在目标 wanted 里的「分组」标签。
    // 用户 2027-01-01：「我在小事这一个地方添加的一个新的任务，它又给我归档到上一个标签里面去了」——
    // 空白会话先在「一线研究」下建过（自动打了 一线研究），切到「小事」复用后要换成 小事，旧分组得撤掉。
    function staleAutoGroups(tags, ids, wanted) {
      if (!wanted.some(tag => tagKind(tag) === 'group')) return [];
      const want = new Set(wanted.map(tag => tag.id));
      return (ids || []).filter(id => {
        const tag = tags.find(item => item.id === id);
        return !!tag && tagKind(tag) === 'group' && !want.has(id);
      });
    }
    /* RANK_MODULE_START（由 scripts/build-client.mjs 从 lib/rank.js 生成，不要手改） */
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
    function isWaiting(tag) {
      return tag?.name === '等待中';
    }
    function tagKind(tag) {
      return isWaiting(tag) || tag?.showInSidebar !== false ? 'group' : 'label';
    }
    function isGroupTag(tag) {
      return tagKind(tag) === 'group';
    }
    function showInSidebar(tag) {
      return isGroupTag(tag);
    }
    // 分组永远不带颜色（库里残留的 showColor 一概不算）；标签默认上色，配置文件里可单独关掉。
    function showColor(tag) {
      return isWaiting(tag) || (tagKind(tag) === 'label' && tag?.showColor !== false);
    }
    /** 标签 id 是不是分组。 */
    function isGroupId(tags, id) {
      const tag = (tags || []).find(item => item.id === id);
      return !!tag && isGroupTag(tag);
    }
    /** 有效标签里有没有分组（「无分组」自动分组 = 一个分组标签都没有；只带颜色标签也算无分组）。 */
    function hasGroupTag(tags, ids) {
      return (ids || []).some(id => isGroupId(tags, id));
    }
    /** 会话自己改过分组（覆盖所在文件夹的手动标签）。 */
    function sessionOverridden(overrides, sessionId) {
      return overrides?.[sessionId] === true;
    }
    /** 进度条统计范围：置顶会话（默认）/ 未雪藏会话 / 全部会话。 */
    const PROGRESS_SCOPES = ['pinned', 'active', 'all'];
    const DEFAULT_PROGRESS = 'pinned';

    /** 还没到期的雪藏：会话 id → 解锁毫秒时间戳。 */
    function activeSnoozes(snoozes, now = Date.now()) {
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
    function countable(visible, snoozes, now = Date.now()) {
      const held = activeSnoozes(snoozes, now);
      return [...visible].filter(id => !held.has(id));
    }

    /** 永久雪藏的标记时刻：与 store 的 FOREVER 一致（2145 年才到，等同永不自动解除）。 */
    const FOREVER = 4102444800000;
    const isForever = until => Number(until) >= FOREVER;

    function nextUnlock(snoozes, now = Date.now()) {
      let at = 0;
      for (const until of activeSnoozes(snoozes, now).values()) if (!isForever(until) && (!at || until < at)) at = until;
      return at;
    }

    /** 解锁时间的两段：当天 day 为空串，跨天是「M/D 」；time 是 HH:MM。行上的胶囊分开渲染这两段。 */
    function unlockParts(until) {
      if (isForever(until)) return { day: '', time: '永久', forever: true };
      const when = new Date(until), pad = value => String(value).padStart(2, '0');
      const now = new Date();
      const sameDay = when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
      return { day: sameDay ? '' : `${when.getMonth() + 1}/${when.getDate()} `, time: `${pad(when.getHours())}:${pad(when.getMinutes())}` };
    }

    /** 解封时间的文字形式（提示、无障碍标签用）：当天「（HH:MM 解锁）」，跨天「（M/D HH:MM 解锁）」。 */
    function unlockLabel(until) {
      if (isForever(until)) return '（永久雪藏）';
      const { day, time } = unlockParts(until);
      return `（${day}${time} 解锁）`;
    }

    // ── 文件夹（工作区）自己的那一层：手动标签、雪藏、置顶 ──────────────────────────
    // 用户 2026-12-17：「我们把会话和文件夹用同样的逻辑来管理」；上午对另一个会话说的
    // 「你先让他们继承标签，然后我来修改」「如果里面有任务，那么就用和那个任务那个对话同款的标签」。

    /** 文件夹自己的那一层（state.folders[工作区 id]）；没有就返回 undefined。 */
    function folderState(folders, workspaceId) {
      const folder = folders?.[workspaceId];
      return folder && typeof folder === 'object' ? folder : undefined;
    }

    /** 文件夹被雪藏且还没到期：返回解锁时刻；否则 0。 */
    function folderHeldUntil(folders, workspaceId, now = Date.now()) {
      const until = Number(folderState(folders, workspaceId)?.snooze);
      return Number.isFinite(until) && until > now ? until : 0;
    }

    /** 文件夹手动设的标签列表；没手动设过（自动汇总）返回 null。空数组是「手动、一个都不要」。 */
    function folderManualTags(folders, workspaceId) {
      const tags = folderState(folders, workspaceId)?.tags;
      return Array.isArray(tags) ? tags : null;
    }

    /**
     * 把文件夹的雪藏摊到它里面的会话上：会话取「自己的」和「所在文件夹的」里面晚的那个。
     * 只做加法、不看时间（到没到期由用的人按 now 判断），过期条目留着，和会话雪藏一个口径。
     * 没有任何文件夹雪藏时原样返回传入的 snoozes。
     * @param byWorkspace { 会话 id: 工作区 id }
     */
    function withFolderSnoozes(snoozes, folders, byWorkspace) {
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
    function effectiveSnoozes(snoozes, folders, byWorkspace, now = Date.now()) {
      return activeSnoozes(withFolderSnoozes(snoozes, folders, byWorkspace), now);
    }

    /**
     * 文件夹的有效标签：手动设过就用手动的，否则是里面会话标签的并集。
     * 手动设过之后，里面没单独改过分组的会话有效标签也是这个列表（见 sessionTagIds / overrides）。
     * @param sessionIds 这个文件夹里的会话
     * @returns 标签 id 数组（去重）；一个都没有返回空数组
     */
    function folderTagIds({ folders, assignments = {}, workspaceId, sessionIds = [] }) {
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
    function sessionTagIds({ tags, folders, assignments = {}, overrides = {}, sessionId, workspaceId }) {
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
    function applyTagAssignment({ tags, assignments = {}, overrides = {} }, sessionId, tagId, enabled) {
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
    const RUNNING_GRACE_MS = 3000;

    /**
     * 正在跑的会话集合：回合在飞的，加上 RUNNING_GRACE_MS 内跑过的。
     * @param live   { 会话 id: { running } }，侧栏的实时会话状态，可不给
     * @param ranAt  每个会话最后一次在飞的毫秒时间戳，可不给
     */
    function runningIds(live, ranAt, now = Date.now()) {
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
    function rankPinned({ items, pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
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
    function rankSessions({ items, pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now(), byWorkspace }) {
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
    function sessionBand(item, { pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now() }) {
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
    function rankFolders({ items, byWorkspace, order = [], pinned = [], waiting = new Set(), snoozes = {}, running = new Set(), now = Date.now(), folders = {} }) {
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
    /* RANK_MODULE_END */
    // 智能排序写进官方视图存储的自定义排序值：非「最近更新」即走手动账本，
    // 且宿主的顺序同步只在「手动排序」下运行，不会把它冲掉。
    const TIDY_ORDER = 'yxsl-smart-sort';
    // 官方 stores.ts：单一列表（flat）分组下，手动顺序账本用这个专用键。
    const FLAT_ORDER_KEY = '__flat_session_order__';
    function protectOrder(actions, f) {
      return !filterActive(f) ? actions : { ...actions, syncSessionOrders() {}, setSessionOrder() {} };
    }
    // 文件夹行上的图标（14×14 的线框图，颜色跟文字走）。和左侧入口条上的记号是同一套形状：「等你」两竖、「在跑」一环。
    const foldGlyph = inner => `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
    const FOLD_GLYPHS = {
      count: foldGlyph('<path d="M2.4 2.5h9.2a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H7l-3 2.5V9.5H2.4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"/>'),
      wait: foldGlyph('<path d="M5 3.4v7.2M9 3.4v7.2"/>'),
      run: foldGlyph('<circle cx="7" cy="7" r="4.9" stroke-dasharray="9 21" class="yxsl-fspin"/>'),
      sched: foldGlyph('<circle cx="7" cy="7" r="4.9"/><path d="M7 4.1V7l1.9 1.4"/>'),
      goal: foldGlyph('<circle cx="7" cy="7" r="4.9"/><circle cx="7" cy="7" r="1.8" fill="currentColor" stroke="none"/>'),
      held: foldGlyph('<path d="M8.2 2.1a4.7 4.7 0 0 0 5.7 5.7 5.3 5.3 0 1 1-5.7-5.7z"/>'),
      // 图钉用 24 格的原图（线条粗细和别的小图对得上）
      pin: `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/></svg>`,
    };
    /**
     * 文件夹行上画哪些图标（纯函数，便于测试）。
     * 用户 2026-12-18：「工作区内含几个会话，有没有在跑的，定时的，目标的，你用图标。而颜色留给标签。」
     * 所以行上没有状态文字、也不按状态上色，只有一排中性色的小图标。一个图标就是「有」，多于一个才带数字。
     * @param entry { total, running, waiting, held, scheduled, goal, pinned } 这个文件夹里可见会话的统计
     * @param own   文件夹自己被雪藏时 { until }：排最前面的雪藏图标，提示里带解锁时间
     * @returns [{ kind, n, label }]，kind 是 held / count / wait / run / sched / goal / pin；空文件夹、什么都没有时是 []
     */
    function folderMarks(entry, own) {
      const marks = [], total = entry?.total || 0;
      if (own?.until) {
        const { day, time } = unlockParts(own.until);
        marks.push({ kind: 'held', n: 0, label: '雪藏 · ' + day + time + (isForever(own.until) ? '' : ' 解锁') });
      }
      if (total) marks.push({ kind: 'count', n: total, label: total + ' 个会话' });
      if (entry?.waiting) marks.push({ kind: 'wait', n: entry.waiting, label: '等你处理 ' + entry.waiting + ' 个' });
      if (entry?.running) marks.push({ kind: 'run', n: entry.running, label: entry.running + ' 个在跑' });
      if (entry?.scheduled) marks.push({ kind: 'sched', n: entry.scheduled, label: entry.scheduled + ' 个定时任务' });
      if (entry?.goal) marks.push({ kind: 'goal', n: entry.goal, label: entry.goal + ' 个带目标的会话' });
      if (total && !entry.waiting && !entry.running && entry.held === total && !own?.until) marks.push({ kind: 'held', n: 0, label: '全部雪藏' });
      if (entry?.pinned) marks.push({ kind: 'pin', n: 0, label: '已置顶' });
      return marks;
    }
    /** 图标组的页面内容：每个图标一个小格子，数字跟在图标后面。内容只有这里写死的图形和数字，没有用户文字。 */
    function foldIconsHtml(marks) {
      return marks.map(mark => `<span class="yxsl-ficon">${FOLD_GLYPHS[mark.kind]}${mark.kind === 'count' || mark.n > 1 ? `<i>${mark.n}</i>` : ''}</span>`).join('');
    }
    /**
     * 定时任务目录里还在生效的任务，压成统计用的两份：投递到现有会话的（会话 id 集合）、
     * 每次投递都新建会话的（新建在哪个目录）。后者不属于任何一个会话，只看目录——那个文件夹也算「有定时」。
     * 暂停的、已结束的不算（和官方会话行上的定时记号同一个口径）。
     */
    function scheduleOf(records) {
      const sessions = new Set(), folders = new Set();
      for (const record of Array.isArray(records) ? records : []) {
        if (record?.status !== 'active' || !record?.target) continue;
        if (record.target.kind === 'session') { if (record.target.sessionId) sessions.add(record.target.sessionId); }
        else if (record.target.create?.cwd) folders.add(folderPathKey(record.target.create.cwd));
      }
      return { sessions, folders: [...folders].sort() };
    }
    /** 工作区目录的统一写法（反斜杠、大小写、结尾的斜杠都不算差别），用来对上定时任务里「新建在哪个目录」 */
    function folderPathKey(path) {
      return String(path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    }
    /** 把指定的文件夹行藏起来的样式规则。keys 是官方的分组键（工作区 id）。 */
    function folderHideRule(keys) {
      return keys.map(key => `[data-row-key="workspace:${String(key).replace(/["\\]/g, ch => '\\' + ch)}"]{display:none!important}`).join('');
    }
    /**
     * 文件夹之间的父子关系（官方「按工作区树」的规则：每个工作区挂在最近的已注册祖先目录之下）。
     * @param items 官方 workspaces 快照的 items（有 workspaceId 和 path）
     * @returns { 工作区 id: 父工作区 id }，没有父的不出现
     */
    function folderParents(items) {
      const paths = (items || []).map(item => [item.workspaceId, String(item.path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()]);
      const out = {};
      for (const [id, path] of paths) {
        let deepest = 0, parent;
        for (const [other, candidate] of paths) {
          if (other === id || !candidate || candidate.length <= deepest || !path.startsWith(candidate + '/')) continue;
          deepest = candidate.length; parent = other;
        }
        if (parent !== undefined) out[id] = parent;
      }
      return out;
    }
    /**
     * 筛选生效时要藏起来的文件夹：自己和所有后代里都没有命中会话的。
     * @param ids     全部文件夹（工作区 id）
     * @param shown   自己里面有命中会话（或当前空白新会话）的文件夹
     * @param parents folderParents 的结果；父文件夹被藏起来时它的子文件夹也跟着看不见，所以命中的子文件夹要把祖先一起留下
     */
    function hiddenFoldersOf(ids, shown, parents = {}) {
      const keep = new Set(shown);
      for (const id of shown) for (let at = parents[id]; at !== undefined && !keep.has(at); at = parents[at]) keep.add(at);
      return ids.filter(id => !keep.has(id));
    }
    // 设置页列「这个标签下的会话」：和侧栏同一个口径（有效标签）——所在文件夹手动设过标签就以文件夹为准，
    // 文件夹自动汇总的才看会话自己的标签。所以设置页的数量和侧栏页签上的数量对得上。
    function sessionRows(state, tagId, sessions, archivedIds, workspaceOf = {}) {
      const archived = new Set(archivedIds || []);
      const items = sessions || [];
      const ids = new Set(Object.keys(state.assignments || {}));
      for (const item of items) if (item?.sessionId) ids.add(item.sessionId);
      for (const [sessionId, workspaceId] of Object.entries(workspaceOf || {})) if (folderManualTags(state.folders, workspaceId) !== null) ids.add(sessionId);
      return [...ids].filter(id => tagsOf(state, id, workspaceOf[id]).includes(tagId)).map(id => {
        const session = items.find(item => item.sessionId === id);
        const gone = !session || session.exists === false;
        const workspaceId = workspaceOf[id];
        return {
          id,
          title: session?.title || (gone ? '已删除的会话' : '未命名会话'),
          updatedAt: session?.updatedAt || 0,
          workspace: session?.workspace || '',
          state: gone ? 'deleted' : archived.has(id) ? 'archived' : 'active',
          // 这一条是跟着文件夹来的（文件夹手动维护分组、会话也没单独改过分组，且列的是分组）：不给「取消关联」。
          // 颜色标签是会话自己的，永远可以在这里取消。
          inherited: workspaceId ? folderManualTags(state.folders, workspaceId) !== null && !sessionOverridden(state.overrides, id) && isGroupId(state.tags, tagId) : false,
        };
      }).sort((a, b) => Number(a.state !== 'active') - Number(b.state !== 'active') || b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, 'zh'));
    }
    function filterSearch(result, state, f, workspaceOf, live = {}) {
      return !filterActive(f) ? result : { ...result, items: result.items.filter(item => sessionMatches(state, item.sessionId, f, workspaceOf?.[item.sessionId], live)) };
    }
    function TagIcon({ size = 16, color = 'currentColor', filled = false }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: filled ? color : 'none', stroke: color,
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M3 3h8l10 10-8 8L3 11Z' }),
      h('circle', { cx: 7.5, cy: 7.5, r: 1.2, fill: filled ? 'var(--dsw-specific-menu,#fff)' : color, stroke: 'none' }));
    }
    const tagSymbol = icon => icon === '▶' ? 'play' : icon === '🧠' ? 'brain' : undefined;
    function TagSymbol({ shape, color, size }) {
      const play = shape === 'play';
      return h('svg', { className: 'yxsl-tag-symbol', width: size, height: size, viewBox: '0 0 24 24', style: { color },
        fill: play ? 'currentColor' : 'none', stroke: play ? 'none' : 'currentColor',
        strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: play ? 'M6 3.5 21 12 6 20.5Z' : 'M12 5a3 3 0 0 0-5.9-.8A4 4 0 0 0 3 9.5a4 4 0 0 0 .5 6 3.6 3.6 0 0 0 4.2 4 2.3 2.3 0 0 0 4.3-1V5Zm0 0a3 3 0 0 1 5.9-.8A4 4 0 0 1 21 9.5a4 4 0 0 1-.5 6 3.6 3.6 0 0 1-4.2 4 2.3 2.3 0 0 1-4.3-1M6.5 9a3 3 0 0 1 3 3m-5 4a3 3 0 0 1 2.5-1.4M17.5 9a3 3 0 0 0-3 3m5 4a3 3 0 0 0-2.5-1.4' }));
    }
    function TagListIcon({ tag, size = 14 }) {
      const shape = tagSymbol(tag.icon);
      if (shape) return h(TagSymbol, { shape, size, color: tone(tag.color) });
      const color = tagTone(tag);
      // emoji 保持它自己的颜色（分组不带颜色指的是标题/标签不上色，不是把图标 ps 成灰的）
      return tag.icon
        ? h('span', { className: 'yxsl-tag-glyph', 'aria-hidden': true, style: { color } }, tag.icon)
        : h(TagIcon, { size: 14, color, filled: showColor(tag) });
    }
    function source(initial) {
      let value = initial;
      const listeners = new Set();
      return { getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        set(next) { if (next === value) return; value = next; for (const fn of listeners) fn(); } };
    }
    const css = `
.yxsl{font:inherit;color:var(--dsw-alias-label-primary,inherit);box-sizing:border-box}.yxsl *{box-sizing:border-box}
.yxsl button,.yxsl input,.yxsl select{font:inherit;color:inherit}.yxsl button{cursor:pointer}.yxsl button:disabled{cursor:default;opacity:.5}
.yxsl button:focus-visible,.yxsl input:focus-visible,.yxsl select:focus-visible{outline:2px solid #0A84FF;outline-offset:2px}
.yxsl-row{display:flex;align-items:center;gap:10px;min-width:0}.yxsl-stack{display:flex;flex-direction:column;gap:14px}.yxsl-grow{flex:1;min-width:0}
.yxsl-muted{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary,#888);line-height:1.5}.yxsl-btn{appearance:none;border:0.5px solid var(--dsw-alias-border-l4,#8884);background:var(--dsw-alias-bg-layer-3,transparent);border-radius:var(--dsw-radius-md,8px);padding:5px 12px;font:inherit;font-size:13px;line-height:1.5}.yxsl button.yxsl-create{height:auto;padding:3px 7px;border:0;background:transparent;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.5;border-radius:5px;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3,#8885);display:inline-flex;align-items:center;gap:5px}@media (hover:hover){.yxsl button.yxsl-create:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#8882)}}.yxsl-open{border:0;background:none;padding:0;font:inherit;font-weight:500;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.yxsl-open:hover{text-decoration:underline}
.yxsl-input{height:34px;border:0.5px solid var(--dsw-alias-border-l4,#8884);background:var(--dsw-alias-bg-layer-3,transparent);border-radius:var(--dsw-radius-md,8px);padding:0 12px;min-width:0;font:inherit;font-size:13px;line-height:1.5}.yxsl-input[type=color]{width:42px;padding:3px}
.yxsl-palette{display:flex;flex-wrap:wrap;gap:8px}.yxsl-swatch{width:28px;height:28px;border-radius:50%;border:3px solid transparent;background:var(--tag);box-shadow:inset 0 0 0 1px #0001;position:relative}.yxsl-swatch[aria-pressed=true]{outline:2px solid var(--tag);outline-offset:2px}.yxsl-swatch[aria-pressed=true]:after{content:'✓';color:#fff;text-shadow:0 1px 3px #0008;font-size:15px;font-weight:600}.yxsl-colorpick{display:inline-flex;padding:0;cursor:pointer}.yxsl-colorpick input{position:absolute;inset:0;width:100%;height:100%;opacity:0;padding:0;border:0;cursor:pointer}
.yxsl-chip{border:0;border-radius:5px;padding:3px 7px;display:inline-flex;align-items:center;gap:5px;background:color-mix(in srgb,var(--tag) 30%,transparent);color:var(--tag,var(--dsw-alias-label-primary,inherit));max-width:100%;overflow:hidden}.yxsl-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.yxsl-hover{display:flex;flex-wrap:wrap;gap:6px}.yxsl-hover .yxsl-chip{padding:1px 6px;gap:4px;font-size:12px;line-height:16px;color:#fff}
.yxsl-settings{max-width:760px;font-size:13px;line-height:1.5}.yxsl-lead{display:flex;flex-direction:column;gap:4px;margin:0 0 4px}.yxsl-actions{display:flex;padding-top:12px}.yxsl-card{padding:4px 0 0}.yxsl-field{display:flex;flex-direction:column;gap:6px;padding:12px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2,#8883)}.yxsl-fieldhead{display:flex;align-items:center;gap:8px}.yxsl-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5}.yxsl-tagrow{display:flex;align-items:center;gap:8px;padding:10px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2,#8882)}.yxsl-tagrow:last-child{border-bottom:0}.yxsl-order{display:inline-flex}.yxsl-order button{width:24px;height:24px;padding:0}.yxsl button.yxsl-count,.yxsl span.yxsl-count{border:0;background:none;padding:0;font-size:12px;line-height:1.5;font-weight:400;color:var(--dsw-alias-label-tertiary,#888);opacity:1;text-align:left}.yxsl button.yxsl-unlink{width:22px;height:22px;padding:0;display:inline-flex;align-items:center;justify-content:center;line-height:0;flex:none;color:var(--dsw-alias-label-tertiary,#888)}.yxsl-sessions{display:flex;flex-direction:column;padding:2px 0 8px}.yxsl-session{display:flex;align-items:center;gap:8px;min-width:0;padding:6px 0}.yxsl-session b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.yxsl-mark{flex:none;border-radius:4px;padding:0 5px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary,#666);background:var(--dsw-alias-bg-layer-4,#8881)}
.yxsl-backdrop{position:fixed;inset:0;z-index:2200;background:#0004;display:grid;place-items:center;padding:20px}.yxsl-dialog{background:var(--dsw-specific-menu,#fff);color:var(--dsw-alias-label-primary,#222);border:1px solid var(--dsw-alias-border-l1,#8884);border-radius:16px;padding:22px;width:min(440px,100%);max-height:85vh;overflow:auto;box-shadow:0 20px 80px #0004;font-size:13px;line-height:1.5}.yxsl-dialog h2{font-size:15px;font-weight:600;margin:0}.yxsl-error{color:var(--dsw-alias-label-error,#e44848);font-size:12px;line-height:1.5;white-space:pre-wrap}.yxsl-danger{color:var(--dsw-alias-label-error,#e44848)!important}
.yxsl-filter{padding:0;font-size:13px;line-height:20px;font-weight:400;color:var(--dsw-alias-label-primary)}.yxsl-filter:before{content:'';display:block;height:.5px;margin:3px 8px;background:var(--dsw-alias-border-l2,#8883)}.yxsl-filterlabel,.yxsl-filterhint{padding:3px 8px;font-size:11px;line-height:15px;font-weight:400;color:var(--dsw-alias-label-tertiary,#888)}.yxsl-filterhint{margin:0}.yxsl-filterlist{max-height:210px;overflow:auto;display:flex;flex-direction:column}.yxsl-filteritem{border:0;background:transparent;text-align:left;display:flex;align-items:center;gap:6px;width:100%;min-height:30px;padding:4px 8px;border-radius:var(--dsw-radius-md,8px);font-size:13px;line-height:20px;font-weight:400}.yxsl-filteritem:hover,.yxsl-filteritem:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#8882);outline:none}.yxsl-filtericon,.yxsl-filtercheck{display:inline-flex;flex:none;width:14px;height:14px;align-items:center;justify-content:center}.yxsl-tagpicker{min-width:320px}
.yxsl-tagpicker .yxsl-filtericon{width:22px;height:22px}
.yxsl-pickercols{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.yxsl-pickercol{display:flex;flex-direction:column;min-width:0}
.yxsl-pickercolhead{display:flex;align-items:baseline;gap:6px;padding:2px 8px 4px;font-size:11px;line-height:15px;font-weight:500;color:var(--dsw-alias-label-secondary,#666)}
.yxsl-pickercolhint{font-weight:400;font-size:10px;color:var(--dsw-alias-label-tertiary,#888);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.yxsl-pickercol .yxsl-filterlist{max-height:260px}
.yxsl-pickercol .yxsl-filtericon{width:16px;height:16px}.yxsl-tag-symbol{display:block;flex:none}.yxsl-tag-glyph{font-size:15px;line-height:1}.yxsl-filtercheck{margin-inline-start:auto}.yxsl-filter select{height:30px;font-size:13px;line-height:20px}
.yxsl-pickerrow{display:flex;align-items:center;gap:2px;min-width:0}.yxsl-pickerrow .yxsl-filteritem{flex:1;min-width:0}.yxsl-rowact{flex:none;width:22px;height:22px;padding:0;border:0;background:transparent;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#888);font-size:12px;line-height:1}.yxsl-rowact:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#8882);color:var(--dsw-alias-label-primary,inherit)}.yxsl-rowact.yxsl-danger:hover:not(:disabled){color:var(--dsw-alias-label-error,#e44848)}.yxsl-inlineform{gap:4px;padding:2px 0;min-height:30px}.yxsl-inlineinput{height:26px;flex:1;min-width:0;font-size:13px;padding:0 6px}.yxsl-inlineform .yxsl-btn{padding:2px 8px;font-size:12px}
.yxsl-marks{display:inline-flex;gap:3px;align-items:center;flex:none}.yxsl-snooze{flex:none;display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 5px 0 4px;border-radius:5px;background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#8e8e93) 14%,transparent);color:var(--dsw-alias-label-tertiary,#8e8e93);font-size:10px;line-height:16px;white-space:nowrap}.yxsl-snooze-time{font-weight:500;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#c7c7cc)}
.yxsl-snooze-wide{height:auto;min-height:18px;padding:1px 8px 1px 6px;gap:5px;font-size:11px;line-height:16px;white-space:normal;flex-wrap:wrap;max-width:100%}
.yxsl-snooze-wide .yxsl-snooze-note{flex:0 1 auto;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,#c7c7cc)}
.yxsl-snooze-wide .yxsl-snooze-note:before{content:'·';margin-right:5px;opacity:.6}
.yxsl-hover{gap:6px;row-gap:6px;flex-wrap:wrap}
.yxsl-hover .yxsl-snooze-wide{flex-basis:100%}.yxsl-released{display:inline-flex;margin-left:4px;color:#FBBF24;vertical-align:middle}[data-row-key^="session:"]:has([data-yxsl-snooze]) [class*="timestamp"]{display:none}.yxsl-title-color{color:var(--yxsl-color)!important;font-weight:500}
@supports (color: color-mix(in oklab, oklch(from red l c calc(h + 20)), black)) {
  .yxsl-title-color.yxsl-title-variant{color:var(--yxsl-color)!important;filter:saturate(1.08)}
}
.yxsl-row-action{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;margin:0;border:0;border-radius:var(--dsw-radius-xs);padding:0;background:transparent;cursor:pointer;color:var(--dsw-alias-label-tertiary);vertical-align:middle;line-height:0}.yxsl-row-action:focus-visible{outline-offset:-2px}@media (hover:hover){.yxsl-row-action:hover{color:var(--dsw-alias-label-primary)}}
.yxsl-empty{padding:18px 0;text-align:center;color:var(--dsw-alias-label-tertiary,#888)}
.yxsl-shell{display:flex;align-items:stretch;flex:1 1 auto;width:100%;height:100%;min-width:0;min-height:0}
.yxsl-rail{position:relative;flex:0 0 34px !important;width:34px !important;display:flex;align-items:stretch;background:transparent;z-index:6;min-width:34px !important;max-width:34px !important}
.yxsl-railscroll{flex:0 0 34px !important;width:34px !important;display:flex;flex-direction:column;gap:2px;padding:6px 2px;overflow-y:auto;overflow-x:hidden;align-items:center;scrollbar-width:none;min-width:34px !important;max-width:34px !important}
.yxsl-railscroll::-webkit-scrollbar{width:0;height:0}
.yxsl-railitem{position:relative;display:flex;align-items:center;justify-content:center;width:30px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:inherit;flex:none;box-sizing:border-box}
.yxsl-activity{position:absolute;inset-inline-start:50%;bottom:0;transform:translateX(-50%);display:block;width:20px;height:3px;overflow:hidden;border-radius:1px;background:color-mix(in srgb,currentColor 20%,transparent)}
.yxsl-activity>span{display:block;height:100%;background:color-mix(in srgb,var(--activity-color) 75%,var(--dsw-alias-label-primary,CanvasText))}
.yxsl-railitem:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
.yxsl-railitem.is-on{background:color-mix(in srgb,var(--tag,currentColor) 20%,transparent);box-shadow:inset 2px 0 0 var(--tag,currentColor)}
.yxsl-railitem[draggable="true"]{cursor:grab}.yxsl-railitem.is-drag{opacity:.35}
.yxsl-railitem[data-drop="before"]::before,.yxsl-railitem[data-drop="after"]::after{content:'';position:absolute;left:3px;right:3px;height:2px;border-radius:1px;background:var(--dsw-alias-label-primary,#888);pointer-events:none}
.yxsl-railitem[data-drop="before"]::before{top:-1px}.yxsl-railitem[data-drop="after"]::after{bottom:-1px}
.yxsl-railglyph{position:relative;display:grid;place-items:center;flex:none;width:16px;height:20px}
.yxsl-running-ring{position:absolute;inset:0;pointer-events:none;color:#138982;color:light-dark(#087C80,#54D8D1)}
.yxsl-running-ring circle{transform-origin:50% 50%;animation:yxsl-orbit 3.6s linear infinite}
.yxsl-waiting-mark{position:absolute;top:0;right:-3px;pointer-events:none;color:#342200;background:#FBBF56;border-radius:2px}
@keyframes yxsl-orbit{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){.yxsl-running-ring circle{animation:none}}
.yxsl-railicon{font-size:13px;line-height:1;width:16px;text-align:center;overflow:hidden}
.yxsl-raildot{width:10px;height:10px;border-radius:50%;background:var(--tag,currentColor);box-shadow:inset 0 0 0 1px #0002}
.yxsl-railflyout{flex:0 0 200px;width:200px;display:none;flex-direction:column;gap:2px;padding:6px 4px 6px 2px;overflow-y:auto;overflow-x:hidden;max-height:100%}
/* 悬停在全部上（或悬停飞出层本身）时展开；开合由 React 状态控制，离开整个页签条留宽限再收起 */
.yxsl-railflyout.is-open{display:flex}
.yxsl-railflyitem{display:flex;align-items:center;gap:8px;height:24px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;white-space:nowrap;text-align:left;width:100%;flex:none;cursor:pointer;box-sizing:border-box}
.yxsl-railflyitem:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
.yxsl-railflyitem.is-on{background:color-mix(in srgb,var(--tag,currentColor) 16%,transparent)}
.yxsl-railflyicon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;font-size:13px;line-height:1;overflow:hidden}
.yxsl-railflyname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.yxsl-railcount{font-size:11px;opacity:.5;font-variant-numeric:tabular-nums}
.yxsl-shellbody{flex:1 1 auto;min-width:0;min-height:0;height:100%;display:flex;flex-direction:column;overflow:hidden}
/* 文件夹行上的图标组（1.6.0）：会话数、等你、在跑、定时、目标、雪藏、置顶。一律中性色，不按状态上色
   （用户 2026-12-18：「工作区内含几个会话，有没有在跑的，定时的，目标的，你用图标。而颜色留给标签」）。
   这一小块是自己插进行里的节点，放在右端操作按钮前面；鼠标停上去出一行完整的文字说明。 */
.yxsl-ficons{flex:none;display:inline-flex;align-items:center;gap:4px;height:20px;padding-inline-start:8px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
.yxsl-ficon{display:inline-flex;align-items:center;gap:1px;line-height:1}
.yxsl-ficon svg{display:block}
.yxsl-ficon i{font-style:normal;font-size:10.5px;line-height:1;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,#888)}
.yxsl-ficons .yxsl-fspin{transform-origin:50% 50%;animation:yxsl-orbit 3.6s linear infinite}
@media (prefers-reduced-motion: reduce){.yxsl-ficons .yxsl-fspin{animation:none}}
/* 文件夹图标跟主标签的颜色（用户 2026-12-18：「图标跟标签色」）。鼠标移上去，官方把文件夹图标换成展开箭头，箭头用同一个颜色。
   官方原来用主题色标出「当前会话所在的文件夹」；有标签色的行改用加粗 + 同色淡填充来标，颜色只留给标签。 */
.yxsl-shell [data-row-key^="workspace:"].yxsl-foldcolor>span:first-child,.yxsl-shell [data-row-key^="workspace:"].yxsl-foldcolor>span:nth-child(2){color:var(--yxsl-color)}
.yxsl-shell [data-row-key^="workspace:"].yxsl-foldcolor>span:first-child[class*="folderActive"] svg{stroke-width:1.5}
.yxsl-shell [data-row-key^="workspace:"].yxsl-foldcolor>span:first-child[class*="folderActive"] svg path:first-child{fill:color-mix(in srgb,currentColor 22%,transparent)}
/* 有效标签：标题后面最多三个色点 */
.yxsl-foldtags{position:relative;padding-inline-end:calc(var(--yxsl-ntags,0)*9px + 2px)}
.yxsl-foldtags::after{content:'';position:absolute;inset-inline-end:2px;top:50%;width:calc(var(--yxsl-ntags,0)*9px);height:6px;transform:translateY(-50%);pointer-events:none;background:radial-gradient(circle 3px at 3px 50%,var(--yxsl-t1,transparent) 98%,transparent),radial-gradient(circle 3px at 12px 50%,var(--yxsl-t2,transparent) 98%,transparent),radial-gradient(circle 3px at 21px 50%,var(--yxsl-t3,transparent) 98%,transparent);background-repeat:no-repeat}
`;
    return {
      // Exposed pure helpers permit regression tests without a browser or private APIs.
      matches, sessionMatches, statusOf, filterActive, filterSnapshot, protectOrder, filterSearch, sessionRows, followTarget, newSessions, autoTagPlan, DEFAULT_TAG, autoTags, staleAutoGroups, tagKind, showColor, showInSidebar, rankSessions, rankPinned, runningIds, RUNNING_GRACE_MS, activeSnoozes, nextUnlock, unlockParts, unlockLabel, countable,
      sessionBand, rankFolders, folderMarks, foldIconsHtml, scheduleOf, folderPathKey, folderHideRule, folderParents, hiddenFoldersOf,
      folderState, folderHeldUntil, folderManualTags, withFolderSnoozes, effectiveSnoozes, folderTagIds, sessionTagIds, tagsOf, foldersSupported, progressOf,
      inject: ['slots', 'contextMenus', 'uiWorkspace'],
      apply(ctx) {
        let alive = true, reading, requestSerial = 0, timer;
        const data = source(EMPTY), sessions = source({ ready: false, items: [], archived: [] });
        // 官方侧栏条目上的视图存储（排序方式 / 手动顺序账本），由适配循环捕获。
        const viewStore = source(null);
        const ui = source({ loading: true, error: '', pending: false, modal: null, expanded: [] });
        const filter = source({ ids: [], mode: 'any', untagged: false });
        // 悬停时临时套用的筛选：只影响渲染，不写 sessionStorage、不算用户的选择。
        const hover = source(null);
        // 新会话的自动打标见 autoTags：默认标签「一直跑」（库里还在时）+ 当前停着的单个分组（2026-12-29 口径）。
        // 智能排序：置顶块和普通段用同一套规则（文件顶部内联的排序模块）。默认关。
        const tidy = source(false);
        // 文件夹优先：侧栏按文件夹（工作区）分组时，文件夹行和会话走同一套状态、筛选、排序。默认开（用户 2026-12-17：「一切都以文件夹为主」「把会话和文件夹用同样的逻辑来管理」）。
        const folder = source(true);
        // 每个文件夹的统计（工作区 id → { total, running, waiting, held, scheduled, goal, shown, attention }），适配层算好放进来，扫 DOM 画到文件夹行上。
        const folders = source({});
        // 生效中的定时任务（投递到哪些会话、在哪些目录里新建会话）。来源是官方「定时」插件的目录接口，变化时官方会广播 schedule/changed；
        // 拿不到这个能力、或读失败，就当没有（图标不画），不影响别的。
        const schedule = source({ ready: false, sessions: new Set(), folders: [] });
        // 这一页里用户手动点开 / 点收过的文件夹，和「是自己自动展开的」那些：自动展开只收自己展开的，不碰用户动过的。
        const userToggled = new Set(), autoOpened = new Set();
        const updateUI = patch => {
          const previous = ui.getSnapshot();
          if (Object.keys(patch).some(key => previous[key] !== patch[key])) ui.set({ ...previous, ...patch });
        };
        const useSource = s => React.useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
        /**
         * 打标签的点击要立刻看得见：先把这次改动叠在上一次服务端快照上渲染，
         * 请求回来后再用服务端结果覆盖。pending 里的改动在合并时重放，
         * 所以连点多个标签不会出现「勾一下又弹回去」。
         */
        let serverState = EMPTY;
        const pendingAssigns = new Map();
        const assignKey = (sessionId, id) => sessionId + '\u0000' + id;
        function applyOverlay(state) {
          if (!pendingAssigns.size) return state;
          // 和服务端 assign 共用 rank.js 的 applyTagAssignment（改分组就置覆盖，颜色标签不动）
          let result = { assignments: state.assignments, overrides: state.overrides };
          for (const { sessionId, id, enabled } of pendingAssigns.values()) {
            result = applyTagAssignment({ tags: state.tags, ...result }, sessionId, id, enabled);
          }
          return { ...state, assignments: result.assignments, ...(result.overrides ? { overrides: result.overrides } : {}) };
        }
        function setData(next) {
          if (!alive || next.revision <= serverState.revision) return;
          serverState = next;
          data.set(applyOverlay(next));
          const f = filter.getSnapshot(), ids = f.ids.filter(id => next.tags.some(tag => tag.id === id));
          if (ids.length !== f.ids.length) setFilter({ ...f, ids });
        }
        // 记住"现在看的是哪个标签"：localStorage 跨重启有效，sessionStorage 只是旧版的兜底。
        function readSaved() {
          for (const box of ['localStorage', 'sessionStorage']) {
            try {
              const raw = window[box]?.getItem(NS + ':filter');
              if (raw) return JSON.parse(raw);
            } catch { /* 私密窗口或禁用存储 */ }
          }
          return null;
        }

        function setFilter(next) {
          filter.set(next);
          // 状态视图（等我 / 在跑 / 无任务）是临时看一眼的：不记进本地存储，免得下次启动时列表看着是空的
          const { status, ...kept } = next;
          try { window.localStorage.setItem(NS + ':filter', JSON.stringify(kept)); } catch { /* private browsing */ }
        }
        function readTidy() {
          try { return window.localStorage.getItem(NS + ':tidy') === '1'; } catch { return false; }
        }
        function setTidy(value) {
          if (tidy.getSnapshot() === value) return;
          tidy.set(value);
          try { window.localStorage.setItem(NS + ':tidy', value ? '1' : '0'); } catch { /* private browsing */ }
        }
        function readFolder() {
          try { return window.localStorage.getItem(NS + ':folder') !== '0'; } catch { return true; }
        }
        function setFolder(value) {
          if (folder.getSnapshot() === value) return;
          folder.set(value);
          try { window.localStorage.setItem(NS + ':folder', value ? '1' : '0'); } catch { /* private browsing */ }
        }
        /** 第一次启用文件夹优先时，把官方的分组方式从单列表切到按工作区；只切这一次，记在 localStorage 里。 */
        function folderMigrated() {
          try {
            if (window.localStorage.getItem(NS + ':folder.migrated') === '1') return true;
            window.localStorage.setItem(NS + ':folder.migrated', '1');
          } catch { /* 存不了就每次启动只切这一次 */ }
          return false;
        }
        /**
         * 宿主的「排序方式」菜单是写死的两项（手动 / 最近更新），没有插槽。
         * 这里用 MutationObserver 在菜单弹出时把「智能排序」插到「最近更新」后面；
         * 选它 = 打开智能排序，选原生两项或拖拽 = 关掉（排序值变化自然退出）。
         */
        function mountSmartSortMenuItem(t) {
          if (typeof document === 'undefined' || !document.body || typeof MutationObserver !== 'function') return () => {};
          const find = text => [...document.querySelectorAll('[role="menuitem"], [data-menu-item]')]
            .find(el => (el.textContent || '').trim() === text);
          const decorate = () => {
            const updated = find(t.updated);
            if (!updated) return;
            // 菜单重渲染会带走我们插入的节点：以「当前 DOM 里还有没有」为准，而不是记在原节点上。
            const existing = updated.parentElement?.querySelector?.('[data-yxsl-smart-sort]');
            if (existing) { try { syncSmartCheck(existing); } catch { /* 勾选态纯装饰 */ } return; }
            const clone = updated.cloneNode(true);
            const swap = node => {
              if (node.nodeType === 3 && node.nodeValue.includes(t.updated)) node.nodeValue = node.nodeValue.replace(t.updated, t.smart);
              else for (const child of [...node.childNodes]) swap(child);
            };
            swap(clone);
            // 换成自己的图标，并去掉从「最近更新」抄来的时钟图标与勾选态。
            const borrowed = clone.querySelector('svg');
            if (borrowed) borrowed.outerHTML = SMART_SORT_ICON;
            clone.classList.remove(...[...clone.classList].filter(token => token.includes('_selected')));
            clone.querySelector('svg[class*="_check"]')?.remove();
            clone.setAttribute('data-yxsl-smart-sort', '1');
            clone.addEventListener('click', event => {
              event.preventDefault();
              event.stopPropagation();
              setTidy(true);
            }, true);
            updated.after(clone);
            syncSmartCheck(clone);
          };
          /** 读官方视图存储里的排序值：智能排序是自定义值。 */
          const currentOrderBy = () => {
            try { return JSON.parse(window.localStorage.getItem('dsh.workspace.view.v5') || '{}').orderBy; }
            catch { return undefined; }
          };
          /**
           * 智能排序被选中时，宿主的选中态落在谁身上都不对（它只认 manual/updated），
           * 所以由我们自己给克隆项画勾，并把原生两项的勾临时藏掉，保证同时只有一个勾。
           */
          const syncSmartCheck = clone => {
            const on = currentOrderBy() === TIDY_ORDER;
            const mine = clone.querySelector('svg[data-yxsl-smart-check]');
            if (on) {
              if (!mine) {
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('data-yxsl-smart-check', '1');
                svg.setAttribute('width', '16');
                svg.setAttribute('height', '16');
                svg.setAttribute('viewBox', '0 0 16 16');
                svg.setAttribute('fill', 'none');
                svg.setAttribute('stroke', 'currentColor');
                svg.setAttribute('stroke-width', '1.6');
                svg.setAttribute('stroke-linecap', 'round');
                svg.setAttribute('stroke-linejoin', 'round');
                svg.style.marginLeft = 'auto';
                const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                path.setAttribute('d', 'M3.2 8.6l3.1 3.1 6.5-7.4');
                svg.append(path);
                clone.append(svg);
              }
              for (const item of document.querySelectorAll('[role="menuitem"], [data-menu-item]')) {
                if (item === clone) continue;
                const check = item.querySelector('svg[class*="_check"]');
                if (check) check.style.display = 'none';
              }
            } else {
              mine?.remove();
              for (const item of document.querySelectorAll('[role="menuitem"], [data-menu-item]')) {
                const check = item.querySelector('svg[class*="_check"]');
                if (check) check.style.display = '';
              }
            }
          };
          const observer = new MutationObserver(() => { try { decorate(); } catch { /* 菜单结构变了就当没有 */ } });
          observer.observe(document.body, { childList: true, subtree: true });
          return () => { observer.disconnect(); };
        }
        // 旧的「自动跟随」开关值清掉，免得残留影响判断。
        try { window.localStorage.removeItem(NS + ':follow.v2'); } catch { /* private browsing */ }
        tidy.set(readTidy());
        folder.set(readFolder());
        try {
          const saved = readSaved();
          if (Array.isArray(saved?.ids) && saved.ids.every(id => typeof id === 'string') && ['any', 'all'].includes(saved.mode)) filter.set({ ids: saved.ids, mode: saved.mode, untagged: saved.untagged === true, nogroup: saved.nogroup === true });
        } catch { /* nonessential window-local preference */ }
        async function api(command) {
          const response = await fetch('./youxia-session-labels/api', { credentials: 'same-origin', cache: 'no-store',
            ...(command ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) } : {}) });
          const value = await response.json();
          if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
          return value;
        }
        async function refresh() {
          if (reading) return reading;
          const serial = ++requestSerial;
          reading = api().then(value => { if (alive && serial === requestSerial) { setData(value); if (value.sessions) sessions.set(value.sessions); updateUI({ loading: false, error: '' }); } })
            .catch(error => { if (alive) updateUI({ loading: false, error: error.message }); })
            .finally(() => { reading = undefined; });
          return reading;
        }
        /**
         * 打标签不再排队等上一个请求：每次点击立刻叠加上去渲染，请求带着本次改动本身。
         * 旧实现里 pending 会把第二次点击直接丢掉，连点几个标签要等前一个往返。
         */
        async function assign(sessionId, id, enabled, auto = false) {
          const key = assignKey(sessionId, id);
          pendingAssigns.set(key, { sessionId, id, enabled });
          data.set(applyOverlay(serverState));
          const serial = ++requestSerial;
          try {
            const value = await api({ op: 'assign', sessionId, id, enabled, ...(auto ? { auto: true } : {}) });
            if (!alive) return false;
            if (serial === requestSerial) setData(value);
            else { serverState = value.revision > serverState.revision ? value : serverState; data.set(applyOverlay(serverState)); }
            return true;
          } catch (error) {
            if (alive) { ctx.contextMenus.notify(`会话标签：${error.message}`, false); data.set(applyOverlay(serverState)); }
            return false;
          } finally {
            const current = pendingAssigns.get(key);
            if (current && current.enabled === enabled) pendingAssigns.delete(key);
            if (alive && pendingAssigns.size === 0) data.set(applyOverlay(serverState));
          }
        }
        async function mutate(command) {
          if (ui.getSnapshot().pending) return false;
          updateUI({ pending: true, error: '' });
          ++requestSerial;
          // 标签级的改动（新建/改名/删除/显示开关）会换掉 tags，本地叠加也必须先失效。
          pendingAssigns.clear();
          try { const value = await api(command); if (alive) { setData(value); if (value.sessions) sessions.set(value.sessions); } return true; }
          catch (error) { if (alive) { updateUI({ error: error.message }); ctx.contextMenus.notify(`会话标签：${error.message}`, false); } return false; }
          finally { if (alive) updateUI({ pending: false, loading: false }); }
        }
        // mutate 在上一个请求没回来时直接丢弃。会话打标签那边靠本地叠加做到连点不丢；
        // 文件夹的标签 / 置顶是「读现状 → 加减 → 整份写回」，叠加不了，改成排队逐个发。
        let chain = Promise.resolve();
        function queued(command) {
          const run = chain.then(() => mutate(command));
          chain = run.then(() => {}, () => {});
          return run;
        }
        // 文件夹（工作区）当前的有效标签（手动设的，或里面会话标签的并集），按标签库的顺序。
        function folderTagsNow(state, workspaceId) {
          const mapping = sessions.getSnapshot().workspaceOf || {};
          return state.tags.filter(tag => folderTagIds({ folders: state.folders, assignments: state.assignments, workspaceId,
            sessionIds: Object.keys(mapping).filter(id => mapping[id] === workspaceId) }).includes(tag.id)).map(tag => tag.id);
        }
        function openModal(modal) { ctx.contextMenus.close(); updateUI({ modal, error: '' }); }
        function closeModal() { if (!ui.getSnapshot().pending) updateUI({ modal: null }); }
        function Palette({ value, onChange }) {
          return h('div', { className: 'yxsl-palette', 'aria-label': '标签颜色' }, ...COLORS.map((color, index) =>
            h('button', { key: color, type: 'button', className: 'yxsl-swatch', style: { '--tag': color },
              title: COLOR_NAMES[index], 'aria-label': COLOR_NAMES[index], 'aria-pressed': value === color, onClick: () => onChange(color) })));
        }
        function Editor({ tag, kind, sessionId, workspaceId, onDone }) {
          // 分组和标签分开建：分组只填名字（不带颜色）；标签填名字 + 选颜色（不进左侧栏）。
          const group = tag ? tagKind(tag) === 'group' : kind === 'group';
          const [name, setName] = React.useState(tag?.name || '');
          const [color, setColor] = React.useState(tag?.color || COLORS[0]);
          const fixed = isWaiting(tag) || name.trim() === '等待中';
          const stored = tag?.color && /^#[\da-f]{6}$/i.test(tag.color) ? tag.color.toUpperCase() : '';
          const picked = group ? (stored || GROUP_COLOR) : color;
          const display = fixed ? {} : group ? { showInSidebar: true, showColor: false } : { showInSidebar: false, showColor: true };
          const status = useSource(ui);
          const preview = h('div', { className: 'yxsl-row' }, h('span', {}, '自定颜色'), h('label', { className: 'yxsl-swatch yxsl-colorpick', style: { '--tag': color }, title: '自定颜色' }, h('input', { type: 'color', value: color, 'aria-label': '自定颜色', onChange: event => setColor(event.target.value.toUpperCase()) })),
            h('span', { className: 'yxsl-chip', style: { '--tag': color } }, h(TagIcon, { color, size: 14, filled: true }), h('span', {}, name || '标签预览')));
          return h('form', { className: 'yxsl-stack', onSubmit: async event => {
            event.preventDefault();
            if (!(tag ? await mutate({ op: 'update', id: tag.id, name, color: picked, ...display, expected: { name: tag.name, color: tag.color, ...displayOf(tag) } })
              : await mutate({ op: 'create', name, color: picked, ...display, ...(sessionId ? { sessionId } : {}) }))) return;
            // 在文件夹上新建：建好顺手打在这个文件夹上（和会话上的「创建并打标」一样）
            if (!tag && workspaceId !== undefined) {
              const fresh = data.getSnapshot().tags.find(item => item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
              if (fresh) await queued({ op: 'folderTags', workspaceId, tagIds: [...folderTagsNow(data.getSnapshot(), workspaceId), fresh.id] });
            }
            onDone?.();
          } }, h('label', { className: 'yxsl-stack', style: { gap: 6 } }, group ? '分组名称' : '标签名称',
            h('input', { className: 'yxsl-input', value: name, maxLength: 64, required: true, autoFocus: true, readOnly: isWaiting(tag),
              placeholder: group ? '例如：维护、小任务、实验主线' : '例如：紧急、人类思考、自动', onChange: event => setName(event.target.value) })),
          fixed ? h('p', { className: 'yxsl-muted' }, '「等待中」保留特殊显示与排序规则。')
            : group ? h('p', { className: 'yxsl-muted' }, '分组进左侧栏和右键弹层的「分组」一栏，用来把会话归类、筛选；不带颜色。')
              : h(React.Fragment, {}, h('p', { className: 'yxsl-muted' }, '标签只给会话上色，不进左侧栏。'),
                h(Palette, { value: color, onChange: setColor }), preview),
          status.error && h('p', { role: 'alert', className: 'yxsl-error' }, status.error),
          h('div', { className: 'yxsl-row', style: { justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'yxsl-btn', disabled: status.pending, onClick: onDone }, '取消'),
            h('button', { type: 'submit', className: 'yxsl-btn', disabled: status.pending || !name.trim() }, status.pending ? '保存中…' : tag ? '保存' : (sessionId || workspaceId !== undefined) ? '创建并打标' : '创建')));
        }
        function openSession(sessionId, close) {
          const workspace = ctx.uiWorkspace || ctx.get?.('uiWorkspace');
          const open = workspace && workspace.openSession;
          if (typeof open !== 'function') { ctx.contextMenus.notify('当前版本不能从设置跳转到会话', false); return; }
          try {
            Promise.resolve(open.call(workspace, sessionId)).then(() => { if (typeof close === 'function') close(); }, error => {
              ctx.contextMenus.notify(`无法打开会话：${error && error.message || error}`, false);
            });
          } catch (error) { ctx.contextMenus.notify(`无法打开会话：${error.message || error}`, false); }
        }
        function Settings({ close }) {
          const state = useSource(data), status = useSource(ui), folderOn = useSource(folder);
          React.useEffect(() => () => updateUI({ expanded: [] }), []);
          const appearance = state.appearance === 'marks' ? 'marks' : 'tint';
          const progress = progressOf(state);
          const catalog = useSource(sessions);
          const when = value => value ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(value) : '';
          const kindName = kind => (kind === 'group' ? '分组' : '标签');
          // 同一类里上下移：只和同类相邻项交换位置，把整条顺序用 reorder 写回（另一类的位置不动）。
          const moveInKind = (tag, direction) => {
            const kind = tagKind(tag), ids = state.tags.map(item => item.id);
            const peers = state.tags.filter(item => tagKind(item) === kind).map(item => item.id);
            const other = peers[peers.indexOf(tag.id) + (direction === 'up' ? -1 : 1)];
            if (!other) return;
            const from = ids.indexOf(tag.id), to = ids.indexOf(other);
            [ids[from], ids[to]] = [ids[to], ids[from]];
            void mutate({ op: 'reorder', ids });
          };
          // 分组和标签分两张卡片列，各带各的「新建」按钮。
          const tagSection = kind => {
            const list = state.tags.filter(tag => tagKind(tag) === kind);
            const name = kindName(kind);
            return h(React.Fragment, {},
              h('div', { className: 'yxsl-card' }, status.loading ? '读取中…' : !list.length ? h('div', { className: 'yxsl-empty' }, `还没有${name}，先建一个吧。`) :
                list.map((tag, index) => {
                  const rows = sessionRows(state, tag.id, catalog.items, catalog.archived, catalog.workspaceOf);
                  const deleted = rows.filter(row => row.state === 'deleted').length;
                  const archived = rows.filter(row => row.state === 'archived').length;
                  const open = status.expanded.includes(tag.id);
                  const count = `${rows.length} 个会话关联${deleted || archived ? `（${[deleted && `${deleted} 个已删除`, archived && `${archived} 个已归档`].filter(Boolean).join('，')}）` : ''}`;
                  return h('div', { key: tag.id },
                    h('div', { className: 'yxsl-tagrow' },
                      h('span', { className: 'yxsl-chip', style: { '--tag': tagTone(tag) } }, h(TagIcon, { color: tagTone(tag), filled: true }), h('span', {}, tag.name)),
                      h('span', { className: 'yxsl-muted', title: isWaiting(tag) ? '保留特殊行为' : '在编辑' + name + '中调整' }, isWaiting(tag) ? '特殊' : name),
                      rows.length ? h('button', { className: 'yxsl-count yxsl-grow', 'aria-expanded': open, onClick: () => updateUI({ expanded: open ? status.expanded.filter(id => id !== tag.id) : [...status.expanded, tag.id] }) }, count) : h('span', { className: 'yxsl-count yxsl-grow' }, count),
                      h('button', { className: 'yxsl-btn', onClick: () => openModal({ kind: 'edit', tag }) }, '编辑'),
                      h('button', { className: 'yxsl-btn yxsl-danger', onClick: () => openModal({ kind: 'remove', tag }) }, '删除'),
                      h('span', { className: 'yxsl-order' },
                        h('button', { className: 'yxsl-btn', 'aria-label': `上移${tag.name}`, disabled: !index || status.pending, onClick: () => moveInKind(tag, 'up') }, '↑'),
                        h('button', { className: 'yxsl-btn', 'aria-label': `下移${tag.name}`, disabled: index === list.length - 1 || status.pending, onClick: () => moveInKind(tag, 'down') }, '↓'))),
                    open && h('div', { className: 'yxsl-sessions' }, rows.map(row => h('div', { key: row.id, className: 'yxsl-session' },
                      row.state === 'deleted' ? h('b', { className: 'yxsl-grow' }, row.title)
                        : h('button', { type: 'button', className: 'yxsl-open yxsl-grow', title: '打开会话', onClick: () => openSession(row.id, close) }, row.title),
                      row.state !== 'active' && h('span', { className: 'yxsl-mark' }, row.state === 'deleted' ? '已删除' : '已归档'),
                      row.inherited && h('span', { className: 'yxsl-mark', title: '所在文件夹手动维护标签：会话跟着文件夹走，要改请改文件夹的标签' }, '跟文件夹'),
                      h('span', { className: 'yxsl-muted' }, [when(row.updatedAt), row.workspace].filter(Boolean).join(' · ')),
                      !row.inherited && h('button', { className: 'yxsl-btn yxsl-unlink', title: '取消关联', 'aria-label': '取消关联', onClick: () => assign(row.id, tag.id, false) },
                        h('svg', { width: 11, height: 11, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
                          h('path', { d: 'M6 6l12 12M18 6L6 18' })))))));
                })),
              h('div', { className: 'yxsl-actions' },
                h('button', { className: 'yxsl-btn yxsl-create', onClick: () => openModal({ kind: 'create', tagKind: kind }) },
                  h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true }, h('path', { d: 'M12 5v14M5 12h14' })),
                  '新建' + name)));
          };
          return h('section', { className: 'yxsl yxsl-settings' },
            h('div', { className: 'yxsl-lead' },
              h('p', { className: 'yxsl-muted' }, '用标签整理会话。右键会话 → 标签即可打标；同一会话可拥有多个标签。'),
              h('p', { className: 'yxsl-muted' }, '删除标签只移除标签及其关联，不删除会话。数据保存在本机 Host，卸载后保留；不会发送到第三方。'),
              h('p', { className: 'yxsl-muted' }, '统计口径：只算「绑定到已注册工作区 + 未归档 + 非子智能体 + 有标题」的会话；空会话与已归档会话不计入角标，也不出现在按标签的视图里。'),
              h('p', { className: 'yxsl-muted' }, '智能排序（视图选项 → 排序方式 → 智能排序）：置顶在最前，普通会话按最近活动时间正序（越久没动越靠上），带「等待中」标签的会话沉底。拖拽或改回「手动排序 / 最近更新」即退出。')),
            status.error && h('div', { className: 'yxsl-error', role: 'alert' }, status.error, ' ', h('button', { className: 'yxsl-btn', onClick: refresh }, '重试')),
            h('div', { className: 'yxsl-field' },
              h('label', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '会话显示方式'),
                h('select', { className: 'yxsl-input', value: appearance, disabled: status.pending || status.loading,
                  onChange: event => mutate({ op: 'appearance', value: event.target.value }) },
                h('option', { value: 'tint' }, '字体色彩'),
                h('option', { value: 'marks' }, '标签符号'))),
              h('p', { className: 'yxsl-muted' }, appearance === 'marks'
                ? '只显示标签符号，不改变标题颜色。'
                : '标题使用第一个启用颜色的标签。关闭颜色的标签仍可筛选和打标。')),
            h('div', { className: 'yxsl-field' },
              h('label', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '进度条统计范围'),
                h('select', { className: 'yxsl-input', value: progress, disabled: status.pending || status.loading,
                  onChange: event => mutate({ op: 'progress', value: event.target.value }) },
                h('option', { value: 'pinned' }, '只统计置顶会话'),
                h('option', { value: 'active' }, '只统计未雪藏会话'),
                h('option', { value: 'all' }, '全部会话'))),
              h('p', { className: 'yxsl-muted' }, '左侧页签上进度条「正在运行 x/y」按这个范围算：只统计置顶会话 = 只在置顶的会话里算；只统计未雪藏会话 = 不算被雪藏的会话（默认）；全部会话 = 连被雪藏的会话一起算。')),
            h('div', { className: 'yxsl-field' },
              h('label', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '文件夹优先'),
                h('input', { type: 'checkbox', checked: folderOn, onChange: event => setFolder(event.target.checked) })),
              h('p', { className: 'yxsl-muted' }, '侧栏按文件夹（工作区）分组时生效。文件夹行显示在跑、等你处理的数量；文件夹和会话走同一条排序阶梯（自己置顶的 → 里面有置顶会话的 → 久没动的 → 在跑的 → 雪藏的 → 空的）；点标签页签时，没有命中会话的文件夹不显示；里面有会话在跑或等你处理的文件夹自动展开，停下来后收回去，你手动开合过的不动。'),
              h('p', { className: 'yxsl-muted' }, '文件夹也有自己的标签：默认是里面会话标签的并集（自动汇总），右键文件夹 → 标签改过之后以手动为准，里面的会话都算带上；某个会话在弹层里改过分组后以会话自己为准（弹层底部「改回跟随文件夹」恢复）；右键文件夹 → 置顶，排在最前面。')),
            h('div', { className: 'yxsl-field' },
              h('div', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '新会话默认标签')),
              h('p', { className: 'yxsl-muted' }, '新会话自动打默认标签「' + DEFAULT_TAG + '」（库里还在的话）；如果当前正停在某个分组下新建，新会话默认放进这个分组。不用了在会话上右键取消。')),
            h('div', { className: 'yxsl-field' },
              h('div', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '分组'), h('span', { className: 'yxsl-muted' }, '进左侧栏和右键弹层的左栏，用来归类、筛选；不带颜色')),
              tagSection('group')),
            h('div', { className: 'yxsl-field' },
              h('div', { className: 'yxsl-fieldhead' }, h('span', { className: 'yxsl-label' }, '标签'), h('span', { className: 'yxsl-muted' }, '只给会话上色，不进左侧栏')),
              tagSection('label')));
        }
        /**
         * 雪藏的标志 + 原因：行上的小胶囊和悬浮卡片共用这一份，
         * 所以「行上能看到什么」和「鼠标悬停看到什么」永远一致。
         */
        function SnoozePill({ sessionId, until, note, compact = true, folder = false }) {
          const label = isForever(until) ? '永久雪藏' : unlockLabel(until);
          const { day, time } = unlockParts(until);
          return h('span', {
            className: 'yxsl-snooze' + (compact ? '' : ' yxsl-snooze-wide'),
            'data-yxsl-snooze': sessionId,
            // folder：是所在文件夹被雪藏、摊到这个会话上的（会话自己没有雪藏）
            title: (isForever(until) ? '永久雪藏' : '已雪藏') + unlockLabel(until) + (folder ? '（所在文件夹被雪藏）' : '') + (note ? '：' + note : '') + '；在这个会话里说话也会立刻解除',
            'aria-label': label + (note ? '：' + note : ''),
          },
          h('svg', { width: 11, height: 11, viewBox: '0 0 16 16', 'aria-hidden': 'true', style: { display: 'block', flex: 'none' } },
            h('path', { d: 'M5.6 6.6V5.3a2.4 2.4 0 0 1 4.8 0v1.3', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
            h('path', { d: 'M4.2 6.6h7.6c.9 0 1.6.7 1.6 1.6v3.6c0 .9-.7 1.6-1.6 1.6H4.2c-.9 0-1.6-.7-1.6-1.6V8.2c0-.9.7-1.6 1.6-1.6zm3.8 1.5a.9.9 0 0 0-.5 1.7v.9a.5.5 0 0 0 1 0v-.9a.9.9 0 0 0-.5-1.7z', fillRule: 'evenodd' })),
          day && h('span', { className: 'yxsl-snooze-day' }, day),
          h('span', { className: 'yxsl-snooze-time' }, time),
          h('span', { className: 'yxsl-snooze-word' }, isForever(until) ? '雪藏' : '解锁'),
          note && !compact && h('span', { className: 'yxsl-snooze-note' }, note));
        }
        // 会话的有效雪藏：自己的，和所在文件夹雪藏摊下来的，取晚的那个。返回 { until, folder, note }，没雪藏时 until 为 0。
        function snoozeOf(state, sessionId, workspaceId) {
          const mine = Number(state.snoozes?.[sessionId]) || 0, folders = folderHeldUntil(state.folders, workspaceId);
          // 原因：AI 写的一句话，只在悬浮时显示，不占行宽。文件夹雪藏的原因给里面每个会话用。
          return folders > mine
            ? { until: folders, folder: true, note: String(state.folders?.[workspaceId]?.note || '') }
            : { until: mine, folder: false, note: String(state.notes?.[sessionId] || '') };
        }
        function Marks({ sessionId }) {
          const state = useSource(data), catalog = useSource(sessions);
          // 标签的色点不在这里画：1.7.0 起画在标题后面，和文件夹行是同一个画法、同一个口径（用户 2026-12-18：「不管是项目还是会话，
          // 一视同仁显示」；见 scan 里会话行的「色点」）。行尾只剩雪藏的胶囊和「刚解除」的小图标。
          const workspaceId = catalog.workspaceOf?.[sessionId];
          // 被雪藏（snooze）的会话：行上的相对时间换成括号里的解锁时间（官方的时间元素由样式藏起来），到点自动恢复。
          const { until, folder: fromFolder, note: reason } = snoozeOf(state, sessionId, workspaceId);
          const held = until > Date.now();
          const note = held ? reason : '';
          // 刚解除雪藏、用户还没回话：时间后面挂一个小图标；上次发言时间晚于解除时刻就消失。
          const since = Number(state.released?.[sessionId]);
          const updatedAt = Number(catalog.items?.find(item => item.sessionId === sessionId)?.updatedAt || 0);
          const justReleased = !held && since > 0 && updatedAt <= since;
          if (!held && !justReleased) return null;
          return h(React.Fragment, {},
            // 雪藏中：小胶囊 = 小锁 + 时间（加粗等宽）+「解锁」；跨天时前面带日期。
            held && h(SnoozePill, { sessionId, until, note, folder: fromFolder }),
            justReleased && h('span', { className: 'yxsl-released', 'data-yxsl-released': sessionId, title: '刚解除雪藏，还没有你的反馈', 'aria-label': '刚解除雪藏，还没有你的反馈' },
              // 实心的对话气泡（「该你回话了」）：12px 下比细线条的箭头清楚。
              h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true', style: { display: 'block' } },
                h('path', { d: 'M3.5 2h9A2.5 2.5 0 0 1 15 4.5v5a2.5 2.5 0 0 1-2.5 2.5H8.6l-3.3 2.6c-.6.5-1.3 0-1.3-.6V12h-.5A2.5 2.5 0 0 1 1 9.5v-5A2.5 2.5 0 0 1 3.5 2zm2.2 4.25a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8zm2.3 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8zm2.3 0a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8z', fillRule: 'evenodd' }))))
        }
        function TagButton({ sessionId, displayTitle }) {
          const active = useSource(ctx.contextMenus.active);
          const expanded = active?.kind === NS && active.value.sessionId === sessionId;
          return h('button', { type: 'button', className: 'yxsl-row-action', title: '标签', 'aria-label': '标签',
            'aria-haspopup': 'menu', 'aria-expanded': expanded, 'data-context-menu-trigger': '',
            onPointerDown: event => event.stopPropagation(), onDoubleClick: event => event.stopPropagation(),
            onClick: event => {
              event.stopPropagation();
              const button = event.currentTarget, rect = button.getBoundingClientRect();
              button.focus({ preventScroll: true });
              ctx.contextMenus.open({ kind: NS, value: { sessionId, displayTitle } }, { x: rect.left, y: rect.bottom });
            } }, h(TagIcon, { size: 14 }));
        }
        function TagPicker({ target }) {
          const { sessionId, workspaceId } = target.value;
          // 文件夹（工作区）也用这个选择器：有效标签 = 手动设的，或里面会话标签的并集
          const isFolder = workspaceId !== undefined;
          const state = useSource(data), status = useSource(ui);
          const tags = isFolder ? folderTagsNow(state, workspaceId) : idsFor(state, sessionId);
          const manual = isFolder && folderManualTags(state.folders, workspaceId) !== null;
          // 弹出栏里直接改名 / 删除，不用打开设置页（用户 2026-12-29）。
          const [editing, setEditing] = React.useState(null);
          const [draft, setDraft] = React.useState('');
          const [confirming, setConfirming] = React.useState(null);
          // 光标离开整个菜单卡片才收起（用户 2026-12-09：「光标移开标签框就可以收起标签选择框了」）。
          // 命中区必须是整张菜单卡片（角色 role=menu 的卡片，含底部 footer 的「新建分组 / 新建标签」），
          // 不能只算选择器自己的内容框——否则移向底部按钮就会被当成「离开」而把菜单关掉（2026-12-29 修）。
          // 弹层是 portal 到宿主的菜单里的，mouseleave 不一定触发，所以看指针坐标；
          // 出卡片 12px 以上才开始计时，留 320ms 宽限，回来就取消；点击外面由宿主菜单自己的 pointerdown 关。
          const boxRef = React.useRef(null);
          React.useEffect(() => {
            let timer = 0;
            const onMove = event => {
              const box = boxRef.current?.getBoundingClientRect();
              if (!box) return;
              // role=menu 的卡片把滚动内容（viewport）和底部 footer 包在一起
              const menu = boxRef.current?.closest?.('[role="menu"]')?.getBoundingClientRect();
              const region = menu || box;
              const slack = 12;
              const outside = event.clientX < region.left - slack || event.clientX > region.right + slack
                || event.clientY < region.top - slack || event.clientY > region.bottom + slack;
              if (!outside) { if (timer) { clearTimeout(timer); timer = 0; } return; }
              if (timer) return;
              timer = setTimeout(() => { timer = 0; ctx.contextMenus.close(); }, 320);
            };
            document.addEventListener('pointermove', onMove, { capture: true, passive: true });
            return () => { if (timer) clearTimeout(timer); document.removeEventListener('pointermove', onMove, { capture: true }); };
          }, []);
          const saveName = async tag => {
            const name = draft.trim();
            if (!name || name === tag.name) { setEditing(null); return; }
            const done = await mutate({ op: 'update', id: tag.id, name, color: tag.color,
              showInSidebar: tag.showInSidebar !== false, showColor: tag.showColor !== false,
              expected: { name: tag.name, color: tag.color, ...displayOf(tag) } });
            if (done) setEditing(null);
          };
          const removeTag = async tag => {
            if (await mutate({ op: 'remove', id: tag.id })) setConfirming(null);
          };
          const row = tag => {
            const checked = tags.includes(tag.id);
            const waiting = isWaiting(tag), busy = status.pending || status.loading;
            if (editing === tag.id) {
              return h('div', { key: tag.id, className: 'yxsl-pickerrow yxsl-inlineform' },
                h('span', { className: 'yxsl-filtericon' }, h(TagListIcon, { tag, size: 16 })),
                h('input', { className: 'yxsl-input yxsl-inlineinput', value: draft, maxLength: 64, autoFocus: true, 'aria-label': '新名称',
                  onChange: event => setDraft(event.target.value),
                  onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); void saveName(tag); } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditing(null); } } }),
                h('button', { type: 'button', className: 'yxsl-btn', disabled: busy || !draft.trim(), onClick: event => { event.stopPropagation(); void saveName(tag); } }, '保存'),
                h('button', { type: 'button', className: 'yxsl-btn', disabled: busy, onClick: event => { event.stopPropagation(); setEditing(null); } }, '取消'));
            }
            if (confirming === tag.id) {
              return h('div', { key: tag.id, className: 'yxsl-pickerrow yxsl-inlineform' },
                h('span', { className: 'yxsl-grow' }, `删除${tagKind(tag) === 'group' ? '分组' : '标签'}「${tag.name}」？`),
                h('button', { type: 'button', className: 'yxsl-btn yxsl-danger', disabled: busy, onClick: event => { event.stopPropagation(); void removeTag(tag); } }, '确认删除'),
                h('button', { type: 'button', className: 'yxsl-btn', disabled: busy, onClick: event => { event.stopPropagation(); setConfirming(null); } }, '取消'));
            }
            return h('div', { key: tag.id, className: 'yxsl-pickerrow' },
              h('button', { type: 'button', role: 'menuitemcheckbox',
                className: 'yxsl-filteritem', 'aria-checked': checked, 'aria-disabled': status.pending,
                onClick: event => {
                  event.stopPropagation();
                  if (isFolder) {
                    // 在当前有效标签的基础上加 / 减，结果作为手动列表写回；之后不再跟着里面的会话变
                    const current = folderTagsNow(data.getSnapshot(), workspaceId);
                    void queued({ op: 'folderTags', workspaceId, tagIds: checked ? current.filter(id => id !== tag.id) : [...current, tag.id] });
                    return;
                  }
                  const current = idsFor(data.getSnapshot(), sessionId);
                  void assign(sessionId, tag.id, !current.includes(tag.id));
                } },
                h('span', { className: 'yxsl-filtericon' }, h(TagListIcon, { tag, size: 16 })),
                h('span', { className: 'yxsl-grow' }, tag.name),
                h('span', { className: 'yxsl-filtercheck', 'aria-hidden': true }, checked ? '✓' : '')),
              !waiting && h('button', { type: 'button', className: 'yxsl-rowact', title: '改名', 'aria-label': '改名' + tag.name, disabled: busy,
                onClick: event => { event.stopPropagation(); setConfirming(null); setEditing(tag.id); setDraft(tag.name); } }, '✎'),
              !waiting && h('button', { type: 'button', className: 'yxsl-rowact', title: '删除', 'aria-label': '删除' + tag.name, disabled: busy,
                onClick: event => { event.stopPropagation(); setEditing(null); setConfirming(tag.id); } }, '×'));
          };
          // 自动分组「无分组」也在弹层里（和左侧栏第二排对应）：勾上 = 清掉这个会话 / 文件夹的所有分组标签。
          const groupIdsOf = ids => ids.filter(id => {
            const tag = state.tags.find(item => item.id === id);
            return !!tag && tagKind(tag) === 'group';
          });
          const noGroupChecked = groupIdsOf(tags).length === 0;
          const clearGroups = () => {
            if (isFolder) {
              const current = folderTagsNow(data.getSnapshot(), workspaceId);
              void queued({ op: 'folderTags', workspaceId, tagIds: current.filter(id => !groupIdsOf([id]).length) });
              return;
            }
            for (const id of groupIdsOf(idsFor(data.getSnapshot(), sessionId))) void assign(sessionId, id, false);
          };
          const autoRow = (key, name, checked, onClick, icon) => h('div', { key, className: 'yxsl-pickerrow' },
            h('button', { type: 'button', role: 'menuitemcheckbox', className: 'yxsl-filteritem',
              'aria-checked': checked, 'aria-disabled': status.pending, title: '自动分组：会话没有任何分组标签时算在这里',
              onClick: event => { event.stopPropagation(); onClick(); } },
              h('span', { className: 'yxsl-filtericon' }, h('span', { className: 'yxsl-tag-glyph', 'aria-hidden': true, style: { color: 'var(--dsw-alias-label-tertiary,#888)' } }, icon)),
              h('span', { className: 'yxsl-grow' }, name),
              h('span', { className: 'yxsl-filtercheck', 'aria-hidden': true }, checked ? '✓' : '')));
          // 左栏分组（进左侧栏，用来归类筛选、不带颜色），右栏标签（只上色，不进左侧栏）。两栏各自多选，互不影响。
          const column = (label, hint, list) => h('div', { className: 'yxsl-pickercol', role: 'group', 'aria-label': label },
            h('div', { className: 'yxsl-pickercolhead' }, label, h('span', { className: 'yxsl-pickercolhint' }, hint)),
            h('div', { className: 'yxsl-filterlist' }, list));
          const groups = state.tags.filter(tag => tagKind(tag) === 'group');
          const labels = state.tags.filter(tag => tagKind(tag) === 'label');
          const noGroupRow = autoRow('__nogroup', '无分组', noGroupChecked, clearGroups, '📭');
          const groupRows = [noGroupRow, ...groups.map(row)];
          const labelRows = labels.length ? labels.map(row) : h('p', { className: 'yxsl-muted yxsl-pickercolhint' }, '还没有标签');
          // 会话所在文件夹手动维护标签时：没单独改过分组的会话跟着文件夹走；在会话上改分组就改成以会话为主（覆盖标记）。
          const catalog = useSource(sessions);
          const seat = isFolder ? '' : catalog.workspaceOf?.[sessionId];
          const manualSeat = !!seat && folderManualTags(state.folders, seat) !== null;
          const follows = manualSeat ? (catalog.workspaces?.[seat]?.title || '所在文件夹') : '';
          const mine = !isFolder && sessionOverridden(state.overrides, sessionId);
          const sessionHint = mine && manualSeat
            ? `以会话自己为准（不跟随文件夹「${follows}」）· 菜单底部「改回跟随文件夹」恢复`
            : manualSeat
              ? `跟着文件夹「${follows}」· 在这里改分组就改成以会话自己为准`
              : '两栏都能多选 · 每次修改立即保存';
          return h('div', { ref: boxRef, className: 'yxsl yxsl-filter yxsl-tagpicker', 'aria-label': isFolder ? '修改文件夹标签' : '修改会话标签' },
            h('div', { className: 'yxsl-filterlabel' }, isFolder
              ? (manual ? '手动维护的标签 · 里面的会话都算带上（单独改过分组的会话除外）· 每次修改立即保存' : '自动汇总自文件夹里的会话 · 改一下就改成手动，之后里面的会话跟着文件夹走')
              : sessionHint),
            h('div', { className: 'yxsl-pickercols' },
              column('分组', '进左侧栏，用来过滤', groupRows),
              column('标签', '只上色，不进左侧栏', labelRows)));
        }
        function Hover({ sessionId }) {
          const state = useSource(data), catalog = useSource(sessions);
          const workspaceId = catalog.workspaceOf?.[sessionId];
          const { until, folder: fromFolder, note: reason } = snoozeOf(state, sessionId, workspaceId);
          const held = until > Date.now();
          const note = held ? reason : '';
            return h('div', { className: 'yxsl yxsl-hover' },
            ...tagsOf(state, sessionId, workspaceId).map(id => {
              const tag = state.tags.find(tag => tag.id === id);
              return tag && h('span', { key: id, className: 'yxsl-chip', style: { '--tag': tagTone(tag) } }, h(TagIcon, { size: 12, color: tagTone(tag) }), tag.name);
            }),
            // 雪藏的标志和原因也渲染在这里：鼠标停上去就能看到当初为什么压下去。
            held && h(SnoozePill, { sessionId, until, note, compact: false, folder: fromFolder }));
        }
        function Modal({ modal }) {
          const ref = React.useRef(null), status = useSource(ui);
          React.useEffect(() => {
            const previous = document.activeElement;
            const el = ref.current;
            el.querySelector('input,button,select')?.focus();
            const key = event => {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModal(); }
              if (event.key !== 'Tab') return;
              const controls = [...el.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')];
              const first = controls[0], last = controls.at(-1);
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            };
            document.addEventListener('keydown', key, true);
            return () => { document.removeEventListener('keydown', key, true); if (previous?.isConnected) previous.focus(); };
          }, []);
          const group = modal.tag ? tagKind(modal.tag) === 'group' : modal.kind === 'create' && modal.tagKind === 'group';
          const noun = group ? '分组' : '标签';
          const title = modal.kind === 'create' ? '新建' + noun : modal.kind === 'edit' ? '编辑' + noun : '删除' + noun;
          return h('div', { className: 'yxsl yxsl-backdrop', onPointerDown: event => { if (event.target === event.currentTarget) closeModal(); } },
            h('div', { ref, role: 'dialog', 'aria-modal': true, 'aria-label': title, className: 'yxsl-dialog yxsl-stack' },
              h('div', { className: 'yxsl-row' }, h(TagIcon, { size: 20 }), h('h2', { className: 'yxsl-grow' }, title),
                h('button', { className: 'yxsl-btn', 'aria-label': '关闭' + noun + '对话框', onClick: closeModal, disabled: status.pending }, '×')),
              ['create', 'edit'].includes(modal.kind) && h(Editor, { tag: modal.tag, kind: modal.tagKind, sessionId: modal.sessionId, workspaceId: modal.workspaceId, onDone: closeModal }),
              modal.kind === 'remove' && h(React.Fragment, {}, h('p', {}, `删除${noun}「${modal.tag.name}」及其所有会话关联？会话本身不会删除。`),
                status.error && h('p', { role: 'alert', className: 'yxsl-error' }, status.error),
                h('button', { className: 'yxsl-btn yxsl-danger', disabled: status.pending, onClick: async () => {
                  if (await mutate({ op: 'remove', id: modal.tag.id })) closeModal();
                } }, '确认删除' + noun))));
        }
        function Overlay() {
          const status = useSource(ui);
          // 视图选项里不再挂「按标签筛选」那一块（用户 2026-12-29）：筛选都在左侧页签条上，这里只留新建 / 编辑 / 删除的对话框。
          return h(React.Fragment, {}, status.modal && createPortal(h(Modal, { key: status.modal.kind + (status.modal.tag?.id || ''), modal: status.modal }), document.body));
        }
        function put(name, component, extra = {}) {
          ctx.slots.inject(name, () => ctx.slots.register({ name, id: NS, order: 10000, ...extra }, component));
        }
        put('settings.section', Settings, { label: '会话标签' });
        put('settings.section.icon', TagIcon);
        put('sidebar.session.row.trailing', Marks);
        put('sidebar.session.row.hover', Hover);
        // 按钮条从左到右：归档(100) → 标签(150) → 置顶(200)。
        // 用户 2026-12-09：「按钮上置顶放最右边，标签放倒二」。
        put('sidebar.workspaces.session.row.action', TagButton, { order: 150 });
        put('shell.overlay', Overlay);
        ctx.effect(() => ctx.contextMenus.register({
          id: NS, target: 'session', order: 10000,
          resolve: ({ sessionId, displayTitle }) => [{ id: 'tags', label: '标签', icon: { key: NS }, separatorBefore: true,
            afterContent: true, run: () => {
              const row = document.querySelector('[data-row-key="session:' + CSS.escape(sessionId) + '"]');
              const rect = row?.getBoundingClientRect();
              ctx.contextMenus.open({ kind: NS, value: { sessionId, displayTitle } },
                { x: rect?.right ?? 12, y: rect?.top ?? 12 });
            } }]
        }));
        // Custom checkbox rows do not go through the native single-select action.
        put('contextMenu.content', TagPicker, { key: NS });
        ctx.effect(() => ctx.contextMenus.register({
          id: NS, target: NS, order: 10000, observe: () => [data, ui],
          resolve: ({ sessionId, workspaceId }) => {
            const status = ui.getSnapshot();
            const blocked = status.loading || status.pending;
            // 分组和标签各有各的新建入口，不再用一个「新建标签」混着建。
            const createItems = extra => [
              { id: 'create-group', label: '＋ 新建分组…', afterContent: true, separatorBefore: true, disabled: blocked,
                run: () => openModal({ kind: 'create', tagKind: 'group', ...extra }) },
              { id: 'create-label', label: '＋ 新建标签…', afterContent: true, disabled: blocked,
                run: () => openModal({ kind: 'create', tagKind: 'label', ...extra }) },
            ];
            // 文件夹的标签选择器下面：新建（建好就打在这个文件夹上）、改回自动汇总、完成
            if (workspaceId !== undefined) {
              return [
                ...createItems({ workspaceId }),
                ...(folderManualTags(data.getSnapshot().folders, workspaceId) !== null ? [{ id: 'auto', label: '改回自动汇总', afterContent: true, disabled: status.pending,
                  run: () => { void mutate({ op: 'folderAuto', workspaceId }); } }] : []),
                { id: 'done', label: '完成', afterContent: true, run: () => {} },
              ];
            }
            const state = data.getSnapshot();
            const seat = sessions.getSnapshot().workspaceOf?.[sessionId];
            const followsFolder = !!seat && folderManualTags(state.folders, seat) !== null && sessionOverridden(state.overrides, sessionId);
            return [
              ...createItems({ sessionId }),
              ...(followsFolder ? [{ id: 'follow', label: '改回跟随文件夹', afterContent: true, disabled: status.pending,
                run: async () => { await mutate({ op: 'followFolder', sessionId }); } }] : []),
              ...(idsFor(state, sessionId).length ? [{ id: 'clear', label: '清除此会话标签', afterContent: true, disabled: status.pending,
                run: async () => { await mutate({ op: 'clear', sessionId }); } }] : []),
              { id: 'done', label: '完成', afterContent: true, run: () => {} },
            ];
          }
        }));
        // 文件夹（工作区）行的右键菜单：标签、置顶、解除雪藏。挂法和官方自带的「在文件管理器中定位」一样（target: 'workspace'）。
        // 雪藏本身不加入口（用户 2026-11-27：雪藏只给 AI 用），这里只提供解除。宿主半边还是旧版（快照里没有 folders）时三项都不出现。
        ctx.effect(() => ctx.contextMenus.register({
          id: NS + ':workspace', target: 'workspace', order: 10000, observe: () => [data, ui],
          resolve: ({ workspaceId, displayTitle }) => {
            const state = data.getSnapshot(), status = ui.getSnapshot();
            if (!foldersSupported(state)) return [];
            const pinned = folderState(state.folders, workspaceId)?.pinned === true;
            const held = folderHeldUntil(state.folders, workspaceId) > 0;
            return [
              { id: 'tags', label: '标签', icon: { key: NS }, separatorBefore: true, afterContent: true, disabled: status.pending, run: () => {
                const row = document.querySelector('[data-row-key="workspace:' + CSS.escape(workspaceId) + '"]');
                const rect = row?.getBoundingClientRect();
                ctx.contextMenus.open({ kind: NS, value: { workspaceId, displayTitle } }, { x: rect?.right ?? 12, y: rect?.top ?? 12 });
              } },
              { id: 'pin', label: pinned ? '取消置顶' : '置顶', afterContent: true, disabled: status.pending,
                run: () => { void queued({ op: 'folderPin', workspaceId, pinned: !pinned }); } },
              ...(held ? [{ id: 'unsnooze', label: '解除雪藏', afterContent: true, disabled: status.pending, run: async () => {
                if (await queued({ op: 'folderUnsnooze', workspaceId })) ctx.contextMenus.notify('已解除「' + displayTitle + '」的雪藏', true);
              } }] : []),
            ];
          }
        }));
        put('contextMenu.icon', TagIcon, { key: NS });
        put('contextMenu.icon', ({ icon }) => h(TagIcon, { filled: true, color: /^#[\dA-F]{6}$/i.test(icon.src || '') ? icon.src : 'currentColor' }), { key: `${NS}.color` });

        // Narrow compatibility seam: decorate the existing workspace component and its
        // useSessions input BEFORE grouping/watermarks; never mutate the Host list.
        // Only this entry is touched, and unloading restores its previous component.
        ctx.slots.inject('sidebar.workspaces', () => {
          // 与侧边栏 fork（dsh-workspace-tags）共存时，页签条与筛选由 fork 负责，
          // 这里只保留右键打标、标题着色、行尾标签、设置页等外围能力。
          try {
            if (window.__DSH_WORKSPACE_TAGS__ === true || window.localStorage.getItem(NS + ':unwrapped') === '1') return () => {}
          } catch { /* 私密窗口：照常包一层 */ }
          // 兼容性约定：传下去的 useSessions 必须是纯函数，内部不要再调 Hook。
          // 2026-11-25 之前这里把 useSessions/useMemo 塞进回调，dsh 0.2.2-rc.5 上
          // 会把原生会话列表渲染成空；改法见下面 filteredSnapshot + useFilteredSessions。
          const saved = new Map();
          let busy = false;
          function bump() {
            const dispose = ctx.slots.register({ name: 'sidebar.workspaces', priority: 987654 }, () => null);
            dispose();
          }
          function adapt() {
            if (busy || !alive) return;
            busy = true;
            try {
              let changed = false;
              for (const entry of ctx.slots.entries('sidebar.workspaces')) {
                // 不依赖 registrant：官方注册没传它，slots 投影里就不带。带可用 store 的第一条即官方。
                if (entry.store && typeof entry.store.create === 'function') viewStore.set(entry.store);
                if (saved.has(entry) || typeof entry.component !== 'function' || !entry.children?.['sidebar.session.row.trailing']) continue;
                const Original = entry.component;
                // 左侧页签条：标签再多也只是一列，竖着滚，不占横向空间。
                // 收起时只有彩色圆点（46px），鼠标移上去展开成 172px 显示名字。
                // 贴左边缘的一列图标 + 悬停弹出的名字浮层：
                // 鼠标划到哪个名字，会话列表就临时切到那个标签；点一下才定下来。
                // 左侧栏的三个状态入口。「等我」和会话行上等用户处理的角标是同一个记号（两竖）；「在跑」是转圈的那一环；
                // 「无任务」是一个虚线空圈。颜色沿用行上转圈（青）/ 角标（琥珀）那两个记号色；文件夹行上的状态从 1.6.0 起只用图标、不上色。
                // 「无任务」只对文件夹有意义，按工作区分组时才出现。
                const statusGlyph = path => h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, path);
                const STATUS_ENTRIES = [
                  { key: '__waiting', name: '等我', status: 'waiting', tint: 'light-dark(#9A5B00,#FBBF56)', glyph: statusGlyph(h('path', { d: 'M5 3.6v6.8M9 3.6v6.8' })) },
                  { key: '__running', name: '在跑', status: 'running', tint: 'light-dark(#087C80,#54D8D1)', glyph: statusGlyph(h('circle', { cx: 7, cy: 7, r: 4.7, strokeDasharray: '9 21' })) },
                  { key: '__empty', name: '无任务', status: 'empty', tint: 'var(--dsw-alias-label-tertiary,#888)', glyph: statusGlyph(h('circle', { cx: 7, cy: 7, r: 4.7, strokeDasharray: '1.4 3.2' })), groupedOnly: true },
                ];
                const STATUS_KEYS = Object.fromEntries(STATUS_ENTRIES.map(entry => [entry.key, entry.status]));
                const STATUS_SUMMARY = { waiting: ' 个会话等你处理', running: ' 个会话正在运行', empty: ' 个文件夹没有会话' };
                function TagRail({ live, useSessionStatus, running: runningSet, folderIds, grouped }) {
                  const state = useSource(data), f = useSource(filter), catalog = useSource(sessions);
                  const workspaceOf = catalog.workspaceOf || {};
                  // 悬停「全部」展开分组飞出层：状态驱动（原来用 :hover + 兄弟选择器，飞出层不是按钮的兄弟，永远匹配不上）。
                  // 鼠标离开整个页签条后留 240ms 宽限再收起，移回来取消；移进飞出层不算离开（两栏都在同一个 nav 里）。
                  const [flyoutOpen, setFlyoutOpen] = React.useState(false);
                  const flyoutTimer = React.useRef(0);
                  const openFlyout = () => {
                    if (flyoutTimer.current) { clearTimeout(flyoutTimer.current); flyoutTimer.current = 0; }
                    setFlyoutOpen(true);
                  };
                  const cancelFlyoutClose = () => {
                    if (flyoutTimer.current) { clearTimeout(flyoutTimer.current); flyoutTimer.current = 0; }
                  };
                  const closeFlyoutSoon = () => {
                    if (flyoutTimer.current) return;
                    flyoutTimer.current = setTimeout(() => {
                      flyoutTimer.current = 0;
                      setFlyoutOpen(false);
                      hover.set(null);
                    }, 240);
                  };
                  React.useEffect(() => () => { if (flyoutTimer.current) clearTimeout(flyoutTimer.current); }, []);
                  // 统计用有效的那一份：文件夹雪藏 = 里面的会话都雪藏，文件夹手动打的标签 = 里面的会话都带上
                  const snoozes = withFolderSnoozes(state.snoozes, state.folders, workspaceOf);
                  const statuses = typeof useSessionStatus === 'function' ? useSessionStatus(value => value) : null;
                  // 状态视图和标签筛选互斥：有状态视图在生效时，哪个标签都不算选中
                  const view = statusOf(f);
                  const allOn = !f.untagged && !f.nogroup && f.ids.length === 0 && !view;
                  const nogroupOn = !f.untagged && !view && f.ids.length === 0 && f.nogroup === true;
                  const oneOn = id => !f.untagged && !f.nogroup && !view && f.ids.length === 1 && f.ids[0] === id;
                  const previewOf = key => key === '__all'
                    ? { ids: [], mode: 'any', untagged: false, nogroup: false }
                    : key === '__nogroup'
                      ? { ids: [], mode: 'any', untagged: false, nogroup: true }
                      : key === '__untagged'
                        ? { ids: [], mode: 'any', untagged: true, nogroup: false }
                        : STATUS_KEYS[key]
                          ? { ids: [], mode: 'any', untagged: false, nogroup: false, status: STATUS_KEYS[key] }
                          : { ids: [key], mode: 'any', untagged: false, nogroup: false };
                  // 只用宿主按口径算出来的 visible 集合：绑定工作区 + 未归档 + 非子智能体 + 有标题。
                  const visible = React.useMemo(() => new Set(catalog.visible || []), [catalog.visible]);
                  // 进度条统计范围（设置页可改，见 lib/rank.js 的 PROGRESS_SCOPES）：
                  //   pinned 只统计置顶会话；active（默认）只统计未雪藏的会话；all 全部会话（含雪藏）。
                  const progress = progressOf(state);
                  const counts = React.useMemo(() => {
                    const map = new Map();
                    const add = (key, running, waiting) => {
                      if (!map.has(key)) map.set(key, { total: 0, running: 0, waiting: 0 });
                      const count = map.get(key);
                      count.total++;
                      if (running) count.running++;
                      if (waiting) count.waiting++;
                    };
                    const held = activeSnoozes(snoozes);
                    const pinned = new Set(catalog.pinned || []);
                    const inScope = id => progress === 'all' || (progress === 'pinned' ? pinned.has(id) : !held.has(id));
                    for (const id of visible) {
                      if (!inScope(id)) continue;
                      const status = statuses?.get(id);
                      // 「在跑」带上 3 秒余量，和排序、状态视图用的是同一个集合
                      const running = runningSet?.has(id) ?? ((status?.running ?? live?.[id]?.running) === true);
                      const waiting = !!status?.pendingInteraction;
                      add('__all', running, waiting);
                      if (waiting) add('__waiting', false, true);
                      if (running) add('__running', true, false);
                      const tags = tagsOf(state, id, workspaceOf[id]);
                      if (!tags.length) add('__untagged', running, waiting);
                      else for (const tag of new Set(tags)) add(tag, running, waiting);
                      // 「无分组」：有效标签里没有分组标签（只有颜色标签也算无分组）
                      if (!hasGroupTag(state.tags, tags)) add('__nogroup', running, waiting);
                    }
                    // 「无任务」：侧栏里的文件夹（官方的工作区列表）里，没有一个可见会话的那些。「未分组」那一行不是文件夹，不算
                    const withSessions = new Set((catalog.items || []).map(item => workspaceOf[item.sessionId]));
                    map.set('__empty', { total: (folderIds || []).filter(id => id && !withSessions.has(id)).length, running: 0, waiting: 0 });
                    return map;
                  }, [state.assignments, state.snoozes, state.folders, state.progress, catalog.workspaceOf, catalog.pinned, catalog.items, visible, live, statuses, runningSet, folderIds]);
                  const activityFor = key => {
                    const { total = 0, running = 0 } = counts.get(key) || {};
                    const percent = total ? 100 * running / total : 0;
                    const muted = activeSnoozes(snoozes).size;
                    const suffix = progress === 'all' ? '，含雪藏'
                      : progress === 'pinned' ? '，只算置顶会话'
                        : (muted ? '，已雪藏 ' + muted + ' 条不计入' : '');
                    const summary = total ? '正在运行 ' + running + '/' + total + '（' + Math.round(percent) + '%）' + suffix : '暂无会话';
                    return { percent, summary };
                  };
                  const activity = entry => {
                    const { percent, summary } = activityFor(entry.key);
                    return h('span', { className: 'yxsl-activity', title: summary, style: { '--activity-color': entry.activityColor || '#38BDF8' } },
                      h('span', { style: { width: percent + '%' }, 'aria-hidden': true }));
                  };
                  // 左侧栏显示「全部」、自动分组「无分组」（第二排）和所有分组（和右键弹层同一套：真实分组都来自标签库）。
                  // 分组顺序 = 标签库里的顺序（唯一源头）：这里直接按 state.tags 的顺序排，拖拽改的也是同一份顺序。
                  const entries = [
                    { key: '__all', name: '全部', tint: 'var(--dsw-alias-label-primary,currentColor)', icon: '🗂', active: allOn },
                    { key: '__nogroup', name: '无分组', tint: 'var(--dsw-alias-label-tertiary,#888)', icon: '📭', activityColor: '#94A3B8', active: nogroupOn },
                  ];
                  const sidebarTags = state.tags.filter(showInSidebar);
                  const activityColors = ['#4ADE80', '#2DD4BF', '#A78BFA', '#FBBF24', '#60A5FA', '#FB923C', '#F472B6'];
                  let plainIndex = 0;
                  for (const tag of sidebarTags) {
                    const plain = !showColor(tag);
                    const fallback = plain ? activityColors[plainIndex++ % activityColors.length] : tone(tag.color);
                    const shape = tagSymbol(tag.icon);
                    const activityColor = shape ? tone(tag.color) : fallback;
                    entries.push({ key: tag.id, name: tag.name, tint: tagTone(tag), activityColor, shape, icon: tag.icon || '', plain, active: oneOn(tag.id), tag: true });
                  }
                  // 拖拽排序：把 tagId 挪到 targetId 前 / 后，整条顺序用 reorder 写回标签库（唯一源头，左侧 / 弹层 / 设置页同时跟着变）。
                  const [dragId, setDragId] = React.useState('');
                  const [dropAt, setDropAt] = React.useState({ id: '', after: false });
                  const reorderTag = (fromId, toId, after) => {
                    if (!fromId || !toId || fromId === toId) return;
                    const ids = state.tags.map(tag => tag.id);
                    const from = ids.indexOf(fromId);
                    if (from < 0) return;
                    ids.splice(from, 1);
                    const at = ids.indexOf(toId);
                    if (at < 0) return;
                    ids.splice(after ? at + 1 : at, 0, fromId);
                    void mutate({ op: 'reorder', ids });
                  };
                  const dragTag = (entry, direction) => {
                    const ids = state.tags.filter(showInSidebar).map(tag => tag.id);
                    const index = ids.indexOf(entry.key);
                    const other = ids[index + (direction === 'up' ? -1 : 1)];
                    if (other) reorderTag(entry.key, other, direction === 'down');
                  };
                  const dragProps = entry => {
                    if (!entry.tag) return {};
                    const dropping = dropAt.id === entry.key && dragId && dragId !== entry.key;
                    return {
                      draggable: true,
                      onDragStart: event => {
                        event.stopPropagation();
                        try { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', entry.key); } catch { /* 旧浏览器 */ }
                        setDragId(entry.key);
                        setDropAt({ id: '', after: false });
                      },
                      onDragOver: event => {
                        if (!dragId) return;
                        event.preventDefault();
                        try { event.dataTransfer.dropEffect = 'move'; } catch { /* 旧浏览器 */ }
                        const rect = event.currentTarget?.getBoundingClientRect?.();
                        const after = rect ? event.clientY > rect.top + rect.height / 2 : false;
                        if (dropAt.id !== entry.key || dropAt.after !== after) setDropAt({ id: entry.key, after });
                      },
                      onDragLeave: () => { if (dropAt.id === entry.key) setDropAt({ id: '', after: false }); },
                      onDrop: event => {
                        event.preventDefault();
                        const from = dragId || (() => { try { return event.dataTransfer.getData('text/plain'); } catch { return ''; } })();
                        reorderTag(from, entry.key, dropAt.id === entry.key ? dropAt.after : false);
                        setDragId('');
                        setDropAt({ id: '', after: false });
                      },
                      onDragEnd: () => { setDragId(''); setDropAt({ id: '', after: false }); },
                      onKeyDown: event => {
                        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                        event.preventDefault();
                        dragTag(entry, event.key === 'ArrowUp' ? 'up' : 'down');
                      },
                      'data-drop': dropping ? (dropAt.after ? 'after' : 'before') : undefined,
                    };
                  };
                  const accessibleName = entry => {
                    if (entry.status) return entry.name + '，' + (counts.get(entry.key)?.total || 0) + STATUS_SUMMARY[entry.status];
                    const waiting = counts.get(entry.key)?.waiting || 0;
                    return entry.name + '，' + activityFor(entry.key).summary + (waiting ? '，等待你处理 ' + waiting + ' 条' : '');
                  };
                  const glyph = entry => {
                    const { total = 0, running = 0, waiting = 0 } = counts.get(entry.key) || {};
                    // 状态入口自己就是那个记号，不再叠转圈和角标
                    const busy = entry.status ? total > 0 : running > 0 || waiting > 0;
                    return h('span', { className: 'yxsl-railglyph', 'aria-hidden': true, title: busy ? accessibleName(entry) : undefined },
                      entry.glyph ? h('span', { className: 'yxsl-railicon', style: { color: entry.tint } }, entry.glyph)
                        : entry.shape ? h(TagSymbol, { shape: entry.shape, size: 14, color: entry.activityColor }) : entry.icon
                        // emoji 保持它自己的颜色（⚡ 是黄的、🔧 是灰的）
                        ? h('span', { className: 'yxsl-railicon', style: { color: entry.tint } }, entry.icon)
                        // 没有图标的：和弹层里的 TagListIcon 一样画标签轮廓（原来侧栏画圆点、弹层画标签，两处不一致）
                        : h('span', { className: 'yxsl-railicon', style: { color: entry.tint } }, h(TagIcon, { size: 14, filled: !entry.plain })),
                      !entry.status && running > 0 && h('svg', { className: 'yxsl-running-ring', width: 16, height: 20, viewBox: '0 0 16 20' },
                        h('circle', { cx: 8, cy: 10, r: 7, pathLength: 100, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeDasharray: '34 66', strokeLinecap: 'round' })),
                      !entry.status && waiting > 0 && h('svg', { className: 'yxsl-waiting-mark', width: 8, height: 8, viewBox: '0 0 8 8' },
                        h('path', { d: 'M3 2v4m2-4v4', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' })));
                  };
                  const commit = entry => {
                    setFilter(entry.active && entry.key !== '__all'
                      ? { ids: [], mode: 'any', untagged: false, nogroup: false }
                      : previewOf(entry.key));
                  };
                  const railRows = entries.map(entry => h('button', {
                    key: 'r:' + entry.key, type: 'button', title: entry.name, 'aria-label': accessibleName(entry), 'aria-pressed': entry.active,
                    className: 'yxsl-railitem' + (entry.active ? ' is-on' : '') + (entry.tag ? ' yxsl-raidtag' : '') + (dragId === entry.key ? ' is-drag' : ''),
                    style: { '--tag': entry.tint },
                    'data-key': entry.key,
                    'aria-expanded': entry.key === '__all' ? flyoutOpen : undefined,
                    onMouseEnter: entry.key === '__all' ? () => { openFlyout(); hover.set(previewOf(entry.key)); }
                      : () => { if (flyoutOpen) closeFlyoutSoon(); },
                    onFocus: entry.key === '__all' ? openFlyout : undefined,
                    // 点了一个页签就收起飞出层（不然它还盖着列表，鼠标一移过去才收起）
                    onClick: () => { cancelFlyoutClose(); setFlyoutOpen(false); hover.set(null); commit(entry); },
                    ...dragProps(entry),
                  }, glyph(entry), entry.status ? null : activity(entry)));
                  // 悬停在全部上时显示所有分组（状态分组 + 所有标签）
                  const allGroups = [
                    ...STATUS_ENTRIES.filter(entry => !entry.groupedOnly || grouped).map(entry => ({ ...entry, active: view === entry.status })),
                    { key: '__untagged', name: '未打标', tint: 'var(--dsw-alias-label-tertiary,#888)', icon: '○', activityColor: '#94A3B8', active: f.untagged === true },
                    { key: '__nogroup', name: '无分组', tint: 'var(--dsw-alias-label-tertiary,#888)', icon: '📭', activityColor: '#94A3B8', active: nogroupOn },
                    ...state.tags.filter(showInSidebar).map(tag => ({ key: tag.id, name: tag.name, tint: tagTone(tag), icon: tag.icon || '', shape: tagSymbol(tag.icon), activityColor: showColor(tag) ? tone(tag.color) : '#94A3B8', plain: !showColor(tag), active: oneOn(tag.id) })),
                  ];
                  // 悬浮预览里每个分组都带上自己的 emoji / 图标
                  const flyIcon = entry => entry.glyph ? h('span', { className: 'yxsl-railflyicon' }, entry.glyph)
                    : entry.shape ? h('span', { className: 'yxsl-railflyicon' }, h(TagSymbol, { shape: entry.shape, size: 12, color: entry.tint }))
                      : entry.icon ? h('span', { className: 'yxsl-railflyicon' }, entry.icon)
                        : h('span', { className: 'yxsl-railflyicon' }, h(TagIcon, { size: 12, color: entry.tint }));
                  const flyRows = allGroups.map(entry => h('button', {
                    key: 'f:' + entry.key, type: 'button', 'aria-label': accessibleName(entry), 'aria-pressed': entry.active,
                    className: 'yxsl-railflyitem' + (entry.active ? ' is-on' : ''), style: { '--tag': entry.tint },
                    onMouseEnter: () => { openFlyout(); hover.set(previewOf(entry.key)); },
                    onClick: () => { setFlyoutOpen(false); hover.set(null); commit(entry); },
                  },
                  flyIcon(entry),
                  h('span', { className: 'yxsl-railflyname' }, entry.name),
                  h('span', { className: 'yxsl-railcount', title: entry.status === 'empty' ? '没有可见会话的文件夹数' : entry.key === '__untagged' ? '未打标会话数' : '未归档、有标题的会话数' }, String(counts.get(entry.key)?.total || 0))));
                  return h('nav', { className: 'yxsl yxsl-rail', 'aria-label': '标签页签',
                    onMouseEnter: cancelFlyoutClose,
                    onMouseLeave: () => { closeFlyoutSoon(); },
                    onKeyDown: event => { if (event.key === 'Escape') { cancelFlyoutClose(); setFlyoutOpen(false); hover.set(null); } } },
                    h('div', { className: 'yxsl-railscroll' }, ...railRows),
                    h('div', { className: 'yxsl-railflyout' + (flyoutOpen ? ' is-open' : ''), role: 'group', 'aria-label': '标签',
                      onMouseEnter: openFlyout }, ...flyRows));
                }
                // 页签条自己出错时只吞掉自己，绝不连累原生会话列表。
                class RailBoundary extends React.Component {
                  constructor(props) { super(props); this.state = { failed: false }; }
                  static getDerivedStateFromError() { return { failed: true }; }
                  componentDidCatch(error) { console.warn('[session-label-tabs] rail failed', error); }
                  render() { return this.state.failed ? null : this.props.children; }
                }
                function Browser(props) {
                  const state = useSource(data), f = useSource(filter), hovering = useSource(hover);
                  // 悬停在全部上时：临时把会话列表切到悬停的标签，移开就回到已确定的筛选。
                  const active = hovering || f;
                  // 按标签看的时候不掺已归档的会话：归档的只在"全部"里由原生逻辑处理。
                  const catalog = useSource(sessions);
                  const archived = React.useMemo(() => new Set(catalog.archived || []), [catalog.archived]);
                  // 新会话自动打标：默认标签 + 当前停留的分组（筛选只有这个分组时）。
                  // known：上一轮见过的 id 和其中还空白的；autoTagged：会话 id → 上次自动打过的标签签名（用户手动取消后不再补打）。
                  const known = React.useRef(null), autoTagged = React.useRef(new Map());
                  const rawSnapshot = typeof props.useSessions === 'function' ? props.useSessions(value => value) : null;
                  // 官方侧栏的置顶顺序读的是 workspaces 快照里的 pinnedSessionIds（前 → 后）。这里取原始快照，下面换成按规则排好的。
                  const rawWorkspaces = typeof props.useWorkspaces === 'function' ? props.useWorkspaces(value => value) : null;
                  React.useEffect(() => {
                    if (!rawSnapshot || !Array.isArray(rawSnapshot.ids)) return;
                    // 官方的会话列表一开始是「空的待加载态」；等列表和标签都读回来再建基准，免得整张列表被当成新会话。
                    if (!rawSnapshot.ids.length || !state.tags.length || !catalog.ready) return;
                    const born = newSessions(known.current, rawSnapshot.ids, rawSnapshot.byId, Date.now());
                    known.current = born.next;
                    // 这一轮新会话该带的标签：默认标签，加上当前停留的分组（筛选只有一个标签时）。
                    const wanted = autoTags(state.tags, f);
                    const signature = wanted.map(tag => tag.id).join(',');
                    // 判断"要不要补"看这些标签是不是已经都在身上、而且没有残留的旧分组（有旧分组就还得来一次，把旧分组撤掉）。
                    const hasDefault = id => wanted.length > 0 && wanted.every(tag => idsFor(state, id).includes(tag.id))
                      && staleAutoGroups(state.tags, idsFor(state, id), wanted).length === 0;
                    const plan = autoTagPlan(born, { archived, autoTagged: autoTagged.current, hasDefault, signature });
                    if (!plan.length) return;
                    // mutate 同一时刻只跑一个（上一个没回来就直接放弃），所以这里排队 await，不并发。
                    void (async () => {
                      // plan 里是会话 id 字符串。2026-12-09 到 12-13 这个循环对 id 做了数组解构，
                    // 取到的是第一个字符（"s"），打标请求全发到了不存在的会话上（库里留下 7 条单字母记录）。
                    for (const id of plan) {
                        // 走 assign 而不是 mutate：mutate 在「有别的请求没回来」时直接返回失败，
                        // 新建会话那一刻常有请求在飞，标签就会被永久丢掉（2026-12-10 用户反馈）。
                        let allDone = true;
                        for (const tag of wanted) {
                          if (idsFor(data.getSnapshot(), id).includes(tag.id)) continue;
                          if (!(await assign(id, tag.id, true, true))) allDone = false;
                        }
                        // 跟随某个分组时，把会话身上别的分组撤掉：复用旧空白会话时别留在上一个分组里。
                        if (allDone) {
                          for (const old of staleAutoGroups(state.tags, idsFor(data.getSnapshot(), id), wanted)) {
                            if (!(await assign(id, old, false, true))) allDone = false;
                          }
                        }
                        // 全部打上才记成这个客户端打过的；中途失败的下一次还能补
                        if (allDone) autoTagged.current.set(id, signature);
                      }
                    })();
                  }, [rawSnapshot, state.tags, state.assignments, catalog.ready, f.ids.join(','), f.untagged, f.nogroup, f.status]);
                  // 智能排序（规则版）：订阅官方视图存储，把排序值写成自定义项、顺序写进手动账本。
                  // 官方渲染在非「最近更新」时一律读账本；宿主的顺序同步只在「手动排序」下运行，
                  // 所以不需要包组件、掐同步或禁拖拽（拖拽 / 选原生两项会自然退出）。
                  const viewHandle = useSource(viewStore);
                  const viewRef = React.useRef(null);
                  const [, bumpView] = React.useState(0);
                  React.useEffect(() => {
                    if (!viewHandle) return;
                    let bound;
                    try { bound = viewHandle.create(); } catch { return; }
                    viewRef.current = bound;
                    // 每次视图存储变化（换分组方式 / 排序方式、拖拽改顺序…）都要重画：bumpView 必须给新值，
                    // 原来传的是 undefined，只有第一次会重画，之后 curView 一直是旧的（切「单列表」后不补写 flat 顺序键）。
                    const rerender = () => bumpView(value => value + 1);
                    const off = bound.subscribe(rerender);
                    rerender();
                    return () => { if (typeof off === 'function') off(); viewRef.current = null; };
                  }, [viewHandle]);
                  const view = viewRef.current;
                  // 筛选只改变可见会话；排序账本仍按全量计算，不能写入过滤后的子集。
                  const tidyOn = useSource(tidy) && !!view;
                  const pinned = React.useMemo(() => new Set(catalog.pinned || []), [catalog.pinned]);
                  const workspaceOf = catalog.workspaceOf || {};
                  const waiting = React.useMemo(() => {
                    const tag = state.tags.find(item => item.name.trim() === '等待中');
                    const set = new Set();
                    if (!tag) return set;
                    for (const [sessionId, ids] of Object.entries(state.assignments || {})) {
                      if (ids.includes(tag.id)) set.add(sessionId);
                    }
                    return set;
                  }, [state.tags, state.assignments]);
                  // 「正在跑」只看回合是否在飞，另留 3 秒余量跨过一轮接一轮的空档（见 runningIds）：记下每个会话最后一次在飞的时刻，过期的顺手删掉。
                  const ranAt = React.useRef(new Map());
                  const live = rawSnapshot?.byId || {};
                  const ran = Date.now();
                  for (const [id, session] of Object.entries(live)) if (session?.running === true) ranAt.current.set(id, ran);
                  for (const [id, at] of ranAt.current) if (ran - at >= RUNNING_GRACE_MS) ranAt.current.delete(id);
                  const running = runningIds(live, ranAt.current, ran);
                  const runningKey = [...running].sort().join('|');
                  // 余量一到就重排，不等下一次快照
                  const [, bumpRan] = React.useState(0);
                  React.useEffect(() => {
                    const pending = [...ranAt.current].filter(([id]) => !live[id]?.running).map(([, at]) => at + RUNNING_GRACE_MS);
                    if (!pending.length) return;
                    const timer = setTimeout(() => bumpRan(value => value + 1), Math.max(0, Math.min(...pending) - Date.now() + 50));
                    return () => clearTimeout(timer);
                  }, [rawSnapshot, runningKey]);
                  // 置顶块也按同一套规则排（rankPinned）。不请宿主重新置顶——那样每排一次要来回置顶好几趟，置顶块会闪，
                  // 还会改写置顶记录。做法是把传给官方组件的 workspaces 快照换一份，只动 pinnedSessionIds 的顺序。
                  // 有效雪藏：会话自己的，加上所在文件夹雪藏摊下来的（取晚的那个）。文件夹自己雪藏时里面的会话都算雪藏。
                  const snoozes = withFolderSnoozes(state.snoozes, state.folders, workspaceOf);
                  const desiredPins = rankPinned({ items: catalog.items, pinned: rawWorkspaces?.pinnedSessionIds || catalog.pinned || [], waiting, snoozes, running, now: ran });
                  const pinsKey = JSON.stringify(desiredPins);
                  // ── 文件夹优先 ──────────────────────────────────────────────────────────
                  // 文件夹（工作区）行和会话行走同一套逻辑。官方「分组方式」是单列表时没有文件夹行，整套逻辑不生效。
                  const folderOn = useSource(folder);
                  const curView = view ? (() => { try { return view.getSnapshot(); } catch { return null; } })() : null;
                  const grouped = !!curView && typeof curView.groupBy === 'string' && curView.groupBy !== 'flat';
                  // 文件夹的顺序：和会话同一条阶梯（rankFolders），加上文件夹自己的置顶和雪藏。每次现算，只有顺序真变了才换传给官方组件的那份快照——
                  // 官方按 items 的顺序画分组，这里只换数组顺序，不请宿主改工作区顺序。
                  const folderRank = folderOn && grouped && Array.isArray(rawWorkspaces?.items) && rawWorkspaces.items.length > 1
                    ? rankFolders({ items: catalog.items, byWorkspace: workspaceOf, order: rawWorkspaces.items.map(item => item.workspaceId), pinned, waiting, snoozes, running, now: ran, folders: state.folders })
                    : null;
                  const folderKey = folderRank ? JSON.stringify(folderRank.order) : '';
                  const rankedWorkspaces = React.useMemo(() => {
                    if (!rawWorkspaces) return rawWorkspaces;
                    let items = rawWorkspaces.items;
                    if (folderKey && Array.isArray(items)) {
                      const at = new Map(JSON.parse(folderKey).map((id, index) => [id, index]));
                      const sorted = [...items].sort((left, right) => (at.get(left.workspaceId) ?? 0) - (at.get(right.workspaceId) ?? 0));
                      if (sorted.some((item, index) => item !== items[index])) items = sorted;
                    }
                    const pinsSame = !tidyOn || JSON.stringify(rawWorkspaces.pinnedSessionIds) === pinsKey;
                    if (pinsSame && items === rawWorkspaces.items) return rawWorkspaces;
                    return { ...rawWorkspaces, items, ...(pinsSame ? {} : { pinnedSessionIds: desiredPins }) };
                  }, [rawWorkspaces, tidyOn, pinsKey, folderKey]);
                  const prevSort = React.useRef(null);
                  const prevAccount = React.useRef(null);
                  const lastOrderBy = React.useRef(null);
                  React.useEffect(() => {
                    if (!view) { lastOrderBy.current = null; return; }
                    let cur; try { cur = view.getSnapshot(); } catch { return; }
                    if (!cur || typeof cur.orderBy === 'undefined') return;
                    if (!tidyOn) {
                      if (cur.orderBy === TIDY_ORDER) view.store.set({ ...cur, orderBy: prevSort.current || 'updated', ...(prevAccount.current ? { sessionOrderByAccount: prevAccount.current } : {}) });
                      lastOrderBy.current = cur.orderBy;
                      return;
                    }
                    if (cur.orderBy === TIDY_ORDER) {
                      lastOrderBy.current = TIDY_ORDER;
                    } else if (lastOrderBy.current === TIDY_ORDER) {
                      // 用户选了原生两项或拖拽：按宿主行为自然退出
                      setTidy(false);
                      lastOrderBy.current = cur.orderBy;
                      return;
                    } else {
                      prevSort.current = cur.orderBy === 'manual' ? 'manual' : 'updated';
                      prevAccount.current = JSON.parse(JSON.stringify(cur.sessionOrderByAccount ?? {}));
                      lastOrderBy.current = cur.orderBy;
                    }
                    // 规则在 lib/rank.js（内联在文件顶部），每次用当前时间现算。
                    // 单一列表（flat）用专用键写一条总顺序；按工作区分组时每工作区各写一条。
                    const ranked = rankSessions({ items: catalog.items, pinned, waiting, snoozes, running, now: ran, byWorkspace: cur.groupBy === 'flat' ? undefined : workspaceOf });
                    const patch = cur.groupBy === 'flat' ? { [FLAT_ORDER_KEY]: ranked } : ranked;
                    const keys = Object.keys(patch);
                    if (!keys.length || keys.every(key => !(patch[key] ?? []).length)) return;
                    const account = { ...cur.sessionOrderByAccount };
                    for (const key of keys) account[key] = patch[key].slice();
                    const same = cur.orderBy === TIDY_ORDER && keys.every(key => JSON.stringify(cur.sessionOrderByAccount[key] ?? []) === JSON.stringify(account[key]));
                    if (same) return;
                    view.store.set({ ...cur, orderBy: TIDY_ORDER, sessionOrderByAccount: account });
                  }, [view, tidyOn, catalog.items, catalog.pinned, catalog.workspaceOf, state.tags, state.assignments, state.snoozes, state.folders, runningKey, rawSnapshot, curView?.groupBy]);
                  // 适时演算：最近一个解锁时刻一到就立刻重拉快照重排，不等下一轮 5 秒轮询。
                  React.useEffect(() => {
                    const at = nextUnlock(withFolderSnoozes(state.snoozes, state.folders, workspaceOf));
                    if (!at) return;
                    const timer = setTimeout(() => {
                      // 到点那一刻如果正好有一个请求在飞（5 秒轮询发的），它带回的还是到期前的快照，
                      // refresh() 只会复用它，回位就得等下一轮轮询（DSH 0.3.0 上实测晚 7 秒）。等它回来再拉一次。
                      (reading ?? Promise.resolve()).then(() => { void refresh(); });
                    }, Math.max(0, at - Date.now() + 50));
                    return () => clearTimeout(timer);
                  }, [state.snoozes, state.folders, catalog.workspaceOf]);
                  // 「等用户处理」看官方状态表（审批 / 计划待审 / 提问），和会话行上的橙点是同一个来源。
                  const statuses = typeof props.useSessionStatus === 'function' ? props.useSessionStatus(value => value) : null;
                  const pendingKey = statuses && typeof statuses[Symbol.iterator] === 'function' ? [...statuses].filter(([, status]) => status?.pendingInteraction).map(([id]) => id).sort().join('|') : '';
                  const pending = React.useMemo(() => new Set(pendingKey ? pendingKey.split('|') : []), [pendingKey]);
                  // HOTFIX 2026-11-25: 旧实现把 useSessions + useMemo 塞进 useCallback，
                  // 宿主调用时等于 Hook 套 Hook；dsh 0.2.2-rc.5 上会拿到空快照，把原生列表清空。
                  // 现在改为：顶层只取一次原始快照（rawSnapshot），过滤结果用 useMemo 算好，
                  // 传下去的 useSessions 只是读这份结果的纯函数，内部不再调用任何 Hook。
                  const filteredSnapshot = React.useMemo(() => {
                    if (!rawSnapshot) return null;
                    // 会话自己带这个标签、或所在文件夹手动带这个标签（整个文件夹的标签）的才留下；
                    // 状态视图（等我 / 在跑 / 无任务）看会话的实时状态
                    const base = filterSnapshot(rawSnapshot, state, active, workspaceOf, { running, pending, grouped: folderOn && grouped });
                    if (archived.size === 0 || !filterActive(active)) return base;
                    const ids = base.ids.filter(id => !archived.has(id));
                    return ids.length === base.ids.length ? base : { ...base, ids };
                  }, [rawSnapshot, state, active, archived, catalog.workspaceOf, runningKey, pendingKey, folderOn, grouped]);
                  const useFilteredSessions = React.useCallback((selector = value => value) =>
                    selector(filteredSnapshot || rawSnapshot), [filteredSnapshot, rawSnapshot]);
                  // 同样是个纯函数：官方组件按选择器从换好的快照里取值。
                  const useRankedWorkspaces = React.useCallback((selector = value => value) =>
                    selector(rankedWorkspaces), [rankedWorkspaces]);
                  // ── 文件夹优先：每个文件夹里有多少可见会话、几个在跑、几个等用户处理 ──────────────
                  const activeKey = JSON.stringify(active);
                  // 生效中的定时任务（官方「定时」插件的目录，变化时才换新对象）
                  const scheduled = useSource(schedule);
                  const folderStats = React.useMemo(() => {
                    if (!folderOn || !grouped) return {};
                    const held = activeSnoozes(snoozes), stats = {}, members = {};
                    for (const item of catalog.items) {
                      const key = workspaceOf[item.sessionId];
                      if (typeof key !== 'string' || key === '') continue;
                      const entry = stats[key] || (stats[key] = { total: 0, running: 0, waiting: 0, held: 0, scheduled: 0, goal: 0, shown: 0, hit: false, attention: false, until: 0, pinned: false, manual: false, tags: [] });
                      (members[key] || (members[key] = [])).push(item.sessionId);
                      entry.total++;
                      if (running.has(item.sessionId)) entry.running++;
                      if (pending.has(item.sessionId)) entry.waiting++;
                      if (held.has(item.sessionId)) entry.held++;
                      // 定时：生效中的任务投递到这个会话。目标：会话上挂着没跑完的目标（官方的 goal 字段，阶段不是 complete）
                      if (scheduled.sessions.has(item.sessionId)) entry.scheduled++;
                      const goal = rawSnapshot?.byId[item.sessionId]?.projectionValues?.goal;
                      if (goal?.goal?.phase && goal.goal.phase !== 'complete') entry.goal++;
                      if (sessionMatches(state, item.sessionId, active, key, { running, pending })) entry.shown++;
                    }
                    // 没有可见会话的文件夹平时不统计；自己带状态（置顶、雪藏、手动标签）时要有一行，行上才画得出来
                    const blank = () => ({ total: 0, running: 0, waiting: 0, held: 0, scheduled: 0, goal: 0, shown: 0, hit: false, attention: false, until: 0, pinned: false, manual: false, tags: [] });
                    for (const item of rawWorkspaces?.items || []) if (!stats[item.workspaceId] && folderState(state.folders, item.workspaceId)) stats[item.workspaceId] = blank();
                    // 每次投递都新建会话的定时任务：算在它新建的那个目录对应的工作区头上；那个文件夹就算还没有会话也要有一行
                    if (scheduled.folders.length) {
                      const byPath = new Map((rawWorkspaces?.items || []).filter(item => item.path).map(item => [folderPathKey(item.path), item.workspaceId]));
                      for (const path of scheduled.folders) {
                        const key = byPath.get(path);
                        if (key) (stats[key] || (stats[key] = blank())).scheduled++;
                      }
                    }
                    for (const [key, entry] of Object.entries(stats)) {
                      // 文件夹自己那一层：雪藏、置顶、标签（手动设的，或里面会话标签的并集）
                      entry.until = folderHeldUntil(state.folders, key, ran);
                      entry.pinned = folderState(state.folders, key)?.pinned === true;
                      entry.manual = folderManualTags(state.folders, key) !== null;
                      const ids = folderTagIds({ folders: state.folders, assignments: state.assignments, workspaceId: key, sessionIds: members[key] });
                      entry.tags = state.tags.filter(tag => ids.includes(tag.id)).map(tag => tag.id);
                      // 筛选对文件夹本身也生效：文件夹的有效标签命中了，整个文件夹留下（里面的会话按各自的有效标签筛）。
                      // 状态视图（等我 / 在跑）不看文件夹自己那一层；「无任务」反过来，只在没有可见会话时算命中
                      entry.hit = statusOf(active) ? active.status === 'empty' && entry.total === 0
                        : active.untagged ? !ids.length
                          : active.nogroup ? !hasGroupTag(state.tags, ids)
                            : !active.ids.length || (active.mode === 'all' ? active.ids.every(id => ids.includes(id)) : active.ids.some(id => ids.includes(id)));
                      // 雪藏的文件夹不需要注意：不自动展开
                      entry.attention = !entry.until && (entry.running > 0 || entry.waiting > 0);
                    }
                    return stats;
                  }, [folderOn, grouped, catalog.items, workspaceOf, runningKey, pendingKey, activeKey, state.tags, state.assignments, state.snoozes, state.folders, rawWorkspaces, rawSnapshot, scheduled]);
                  React.useEffect(() => { folders.set(folderStats); }, [folderStats]);
                  // 点了标签页签（或悬停预览）时，自己和后代里都没有命中会话的文件夹不显示。
                  // 文件夹自己的有效标签命中了筛选（hit）也算留下：它的会话按各自的有效标签筛（手动打在文件夹上的，里面的会话都算带上）。
                    // 「无任务」反过来：只留没有可见会话的文件夹——平时不统计的文件夹（没有会话、自己也没状态）也要算进来。
                    // 「未分组」那一行不是文件夹，这个视图里不显示。
                  // 侧栏里的全部文件夹（官方工作区列表）：「无任务」入口数的就是这里面没有可见会话的。
                  const folderIds = React.useMemo(() => Array.isArray(rawWorkspaces?.items) ? rawWorkspaces.items.map(item => item.workspaceId) : [], [rawWorkspaces]);
                  const hiddenKey = React.useMemo(() => {
                    if (!folderOn || !grouped || !filterActive(active) || !Array.isArray(rawWorkspaces?.items)) return '';
                    const emptyView = statusOf(active) === 'empty';
                    const shown = new Set(folderIds.filter(id => emptyView ? !!id && !(folderStats[id]?.total > 0) : folderStats[id]?.shown > 0 || folderStats[id]?.hit));
                    // 当前打开的那个空白「新会话」所在的文件夹照常显示：官方筛选时只保留它这一条空白会话，别的空白会话本来就不画，
                    // 所以不能拿「筛选后名单里所有空白会话」当理由（30 多个工作区各躺着一个老空白会话，那样等于一个都藏不掉；2026-12-17 端到端抓到）。
                    const current = Object.values(rawSnapshot?.byId || {}).find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id;
                    if (current && rawSnapshot.byId[current]?.blank && workspaceOf[current]) shown.add(workspaceOf[current]);
                    const parents = curView.groupBy === 'workspace-tree' ? folderParents(rawWorkspaces.items) : {};
                    return JSON.stringify(hiddenFoldersOf(folderIds, shown, parents));
                  }, [folderOn, grouped, activeKey, rawWorkspaces, folderIds, folderStats, rawSnapshot, workspaceOf, curView]);
                  // 自动展开：里面有会话在跑或等用户处理的文件夹自己展开；都不需要注意了，把「自己展开的」收回去。
                  // 用户手动点开 / 点收过的不碰（扫 DOM 那边的点击监听记在 userToggled 里）。
                  React.useEffect(() => {
                    if (!folderOn || !view) return;
                    let cur; try { cur = view.getSnapshot(); } catch { return; }
                    if (!cur || typeof cur.groupBy === 'undefined') return;
                    let next = null;
                    // 第一次用文件夹优先：把官方「分组方式」从单列表换成按工作区。只看插件启动后第一次读到的视图，
                    // 并且记下「迁过了」——之后用户自己选回单列表就尊重，不再替他改。
                    const first = !folderMigrated();
                    if (first && cur.groupBy === 'flat') next = { ...cur, groupBy: 'workspace' };
                    if (cur.groupExpansion && typeof cur.groupExpansion === 'object') {
                      const expansion = { ...(next || cur).groupExpansion };
                      let changed = !!next;
                      for (const [key, entry] of Object.entries(folderStats)) {
                        if (entry.attention) {
                          if (expansion[key] !== true && !userToggled.has(key)) { expansion[key] = true; autoOpened.add(key); changed = true; }
                        } else {
                          userToggled.delete(key);
                          if (autoOpened.delete(key) && expansion[key] === true) { expansion[key] = false; changed = true; }
                        }
                      }
                      if (changed) next = { ...(next || cur), groupExpansion: expansion };
                    }
                    if (next) view.store.set(next);
                  }, [folderOn, view, folderStats, curView]);
                  // The native browser persists reconciled manual orders. Never save
                  // a filtered subset as the user's complete order or allow partial drag sorting.
                  const actions = React.useMemo(() => {
                    const base = protectOrder(props.actions, active);
                    // 文件夹按状态自动排的时候，拖动文件夹不会改变显示顺序：不发给宿主，直接说明原因。
                    if (!folderOn || !grouped || typeof base?.insertWorkspaceBefore !== 'function') return base;
                    return { ...base, insertWorkspaceBefore: async () => { ctx.contextMenus.notify('文件夹按状态自动排序（设置 → 会话标签 → 文件夹优先）；要手动拖动，先把它关掉', false); } };
                  }, [props.actions, active, folderOn, grouped]);
                  const searchSessions = React.useCallback(async (...args) =>
                    filterSearch(await props.searchSessions(...args), state, active, catalog.workspaceOf, { running, pending }), [props.searchSessions, state, active, catalog.workspaceOf, running, pending]);
                  const tree = h(Original, { ...props, actions, searchSessions,
                    ...(typeof props.useSessions === 'function' ? { useSessions: useFilteredSessions } : {}),
                    ...(typeof props.useWorkspaces === 'function' ? { useWorkspaces: useRankedWorkspaces } : {}) });
                  // Sidebar collapsed to rail (icon-only) or no width info: never restructure it.
                  if (props.wide === false) return tree;
                  const hide = folderHideRule(hiddenKey ? JSON.parse(hiddenKey) : []);
                  return h('div', { className: 'yxsl-shell' },
                    h(RailBoundary, {}, h(TagRail, { live: rawSnapshot?.byId, useSessionStatus: props.useSessionStatus, running, folderIds, grouped: folderOn && grouped })),
                    h('div', { className: 'yxsl-shellbody' }, hide && h('style', { 'data-yxsl-folder-hide': '1' }, hide), tree));
                }
                saved.set(entry, { Original, Browser });
                entry.component = Browser;
                changed = true;
              }
              if (changed) bump();
            } finally { busy = false; }
          }
          const unsubscribe = ctx.slots.subscribe('sidebar.workspaces', adapt);
          adapt();
          return () => {
            unsubscribe();
            for (const [entry, pair] of saved) if (entry.component === pair.Browser) entry.component = pair.Original;
            bump();
          };
        });

        // 定时任务目录（1.6.0）：一上来读一次，之后官方每广播一次 schedule/changed（新建、修改、删除、到点投递）再读一次。
        // 只读，不改任何任务。读失败时保持上一次的结果，图标不会闪。
        // 这是个可选的依赖。框架（cordis）规定：没在依赖表里声明的服务不能直接取——写 ctx.remote 会抛「cannot get property
        // “remote” without inject」，整个插件这一半就起不来（2026-12-18 端到端抓到，没进线上）。又不能把它写成必需的：
        // 没有「定时」插件时，标签插件别的功能照常要用。所以用 ctx.inject：这两个服务就绪了才跑这一段，没有就不跑。官方也是这个写法。
        ctx.inject(['remote', 'remote.schedule'], scope => {
          let serial = 0, key = '';
          const load = async () => {
            const mine = ++serial;
            let result;
            try { result = await scope.remote.schedule.catalog(); } catch { return; }
            if (!alive || mine !== serial || !result?.ok) return;
            const next = scheduleOf(result.value), nextKey = JSON.stringify([[...next.sessions].sort(), next.folders]);
            if (nextKey === key) return;
            key = nextKey;
            schedule.set({ ready: true, sessions: next.sessions, folders: next.folders });
          };
          void load();
          return scope.remote.$on('schedule/changed', load);
        });

        ctx.effect(() => {
          const style = document.createElement('style'); style.textContent = css; document.head.append(style);
          let queued = false;
          const touched = new Map();
          // 会话标题上改过的东西：标题色、按行算的那一档色、色点（1.7.0 起和文件夹行同一个画法）。卸载、没有标签、标签没了时逐个还原。
          const clearColor = title => {
            title.classList.remove('yxsl-title-color', 'yxsl-title-variant', 'yxsl-foldtags');
            for (const key of ['--yxsl-color', '--yxsl-hue', '--yxsl-chroma', '--yxsl-ntags', '--yxsl-t1', '--yxsl-t2', '--yxsl-t3']) title.style.removeProperty(key);
          };
          // 改过标签色点的文件夹标题：文件夹行 → 标题元素。卸载 / 关掉文件夹优先时逐个还原。
          const folderTouched = new Map();
          const clearFolderTitle = title => {
            title.classList.remove('yxsl-foldtags', 'yxsl-title-color');
            for (const key of ['--yxsl-ntags', '--yxsl-t1', '--yxsl-t2', '--yxsl-t3', '--yxsl-color']) title.style.removeProperty(key);
          };
          // 插进行里的图标组：文件夹行 → { node, text }（text 是上一次写进去的说明文字，没变就不重画）。
          const foldIcons = new WeakMap();
          // 文件夹行里的标题元素（官方 Rows.tsx：span.slot.folder、span.slot.chevron、span.projectText > span.title、span.rowActions）。
          // 先按类名找（CSS Module 的类名里带 title），找不到再按位置。
          const folderTitle = row => row.querySelector(':scope > span > span[class*="title"]') || row.querySelector(':scope > span:nth-of-type(3) > span');
          function scan() {
            queued = false;
            if (!alive) return;
            const state = data.getSnapshot(), workspaceOf = sessions.getSnapshot().workspaceOf || {};
            const selectedTagId = followTarget(hover.getSnapshot() || filter.getSnapshot());
            for (const row of document.querySelectorAll('[data-row-key^="session:"]')) {
              // 有效标签（见 tagsOf）：所在文件夹手动设过就以文件夹为准，否则自己的
              const id = row.getAttribute('data-row-key').slice(8), ids = new Set(tagsOf(state, id, workspaceOf[id]));
              const tags = state.tags.filter(tag => ids.has(tag.id));
              const selected = selectedTagId && ids.has(selectedTagId) && state.tags.find(tag => tag.id === selectedTagId && showColor(tag));
              const tag = titleTag(tags, selectedTagId);
              const title = row.querySelector(':scope > span:nth-of-type(2)');
              // 色点：和文件夹行同一个画法、同一个口径（用户 2026-12-18：「维护这个标签应该不管是项目还是会话，一视同仁显示」）——
              // 有效标签里开着颜色的都画，主标签也画，最多三个，画在标题后面。「标签符号」显示方式下标题不着色，色点照画。
              const dots = tags.filter(showColor).slice(0, 3);
              const tint = tag && state.appearance !== 'marks';
              const previous = touched.get(row);
              if (previous && (previous !== title || (!tint && !dots.length))) {
                clearColor(previous); touched.delete(row);
              }
              if (title && (tint || dots.length)) {
                title.classList.toggle('yxsl-foldtags', dots.length > 0);
                title.style.setProperty('--yxsl-ntags', String(dots.length));
                for (let index = 0; index < 3; index++) title.style.setProperty('--yxsl-t' + (index + 1), dots[index] ? tone(dots[index].color) : 'transparent');
                if (tint) {
                  title.classList.add('yxsl-title-color');
                  title.style.setProperty('--yxsl-color', tone(tag.color));
                  if (selected && !isWaiting(selected)) {
                    const [hue, chroma] = rowTint(id);
                    title.style.setProperty('--yxsl-hue', hue);
                    title.style.setProperty('--yxsl-chroma', chroma);
                    title.classList.add('yxsl-title-variant');
                  } else {
                    title.classList.remove('yxsl-title-variant');
                  }
                }
                touched.set(row, title);
              }
            }
            for (const row of touched.keys()) if (!row.isConnected) touched.delete(row);
            // 文件夹行上的图标组和标签色（官方没有给文件夹行的插槽，只能像标题着色一样扫 DOM，样式在 css 里）。
            const folderOn = folder.getSnapshot(), folderStats = folders.getSnapshot();
            for (const row of document.querySelectorAll('[data-row-key^="workspace:"]')) {
              const entry = folderOn ? folderStats[row.getAttribute('data-row-key').slice(10)] : null;
              const marks = entry ? folderMarks(entry, entry.until ? { until: entry.until } : null) : [];
              // 行上只留两个属性，给悬停提示和核对用：完整的文字说明、有哪几个图标。值变了才写，免得每轮扫描都动属性
              const text = marks.map(mark => mark.label).join(' · ');
              for (const [name, value] of [['data-yxsl-fold', text], ['data-yxsl-ficons', marks.map(mark => mark.kind).join(' ')]]) {
                if (!value) { if (row.getAttribute(name) !== null) row.removeAttribute(name); }
                else if (row.getAttribute(name) !== value) row.setAttribute(name, value);
              }
              // 图标组是自己插进行里的一个小节点，放在右端操作按钮前面。React 不认识它，但它夹在官方的两个子节点之间，
              // 官方增删自己的节点不会碰它；行没了它跟着没了。没有可画的就拿掉；说明文字没变就不重画。
              const kept = foldIcons.get(row);
              if (!marks.length) {
                if (kept) { kept.node.remove(); foldIcons.delete(row); }
              } else {
                let node = kept?.node;
                const place = () => { const tail = row.lastElementChild; if (tail) row.insertBefore(node, tail); else row.append(node); };
                if (!node) { node = document.createElement('span'); node.className = 'yxsl-ficons'; place(); }
                else if (!node.isConnected) place();
                if (!kept || kept.text !== text) { node.innerHTML = foldIconsHtml(marks); node.title = text; foldIcons.set(row, { node, text }); }
              }
              // 标签：文件夹图标和标题按主标签着色（和会话标题同一个做法），标题后面画色点。名字不写在行上（用户 2026-12-09：「不要显示多余标签」），右键 → 标签里看。
              const tags = entry?.tags.length ? state.tags.filter(tag => entry.tags.includes(tag.id)) : [];
              const primary = state.appearance === 'marks' ? null : titleTag(tags, selectedTagId);
              // 图标的颜色写在行上（图标和悬停时的展开箭头各是官方的一个子节点，样式从行上往下找）
              row.classList.toggle('yxsl-foldcolor', !!primary);
              if (primary) row.style.setProperty('--yxsl-color', tone(primary.color)); else row.style.removeProperty('--yxsl-color');
              const title = tags.length ? folderTitle(row) : null;
              const previous = folderTouched.get(row);
              if (previous && previous !== title) { clearFolderTitle(previous); folderTouched.delete(row); }
              if (!title) continue;
              const shown = tags.filter(showColor).slice(0, 3);
              // 只有真的画色点时才加这个类（它带「给色点留的右内边距」）；分组不带颜色时不能留占位
              title.classList.toggle('yxsl-foldtags', shown.length > 0);
              title.style.setProperty('--yxsl-ntags', String(shown.length));
              for (let index = 0; index < 3; index++) title.style.setProperty('--yxsl-t' + (index + 1), shown[index] ? tone(shown[index].color) : 'transparent');
              title.classList.toggle('yxsl-title-color', !!primary);
              if (primary) title.style.setProperty('--yxsl-color', tone(primary.color)); else title.style.removeProperty('--yxsl-color');
              folderTouched.set(row, title);
            }
            for (const row of folderTouched.keys()) if (!row.isConnected) folderTouched.delete(row);
          }
          function schedule() { if (!queued) { queued = true; queueMicrotask(scan); } }
          const observer = new MutationObserver(schedule);
          observer.observe(document.body, { childList: true, subtree: true });
          const stopData = data.subscribe(schedule), stopFilter = filter.subscribe(schedule), stopHover = hover.subscribe(schedule);
          const stopFolders = folders.subscribe(schedule), stopFolder = folder.subscribe(schedule);
          // 用户点了文件夹行：记下是手动点收（原来是展开的）还是手动点开。自动展开据此不去碰用户动过的文件夹。
          const onFolderClick = event => {
            const row = event.target?.closest?.('[data-row-key^="workspace:"]');
            if (!row) return;
            const key = row.getAttribute('data-row-key').slice(10);
            autoOpened.delete(key);
            if (row.getAttribute('aria-expanded') === 'true') userToggled.add(key); else userToggled.delete(key);
          };
          document.addEventListener('click', onFolderClick, true);
          scan();
          // 窗口在后台时不再每 5 秒白跑一次；回到前台立刻补一次，状态不会陈旧。
          let lastAt = 0;
          const wake = force => {
            if (document.hidden) return;
            const now = Date.now();
            if (!force && now - lastAt < 4500) return;
            lastAt = now;
            void refresh();
          };
          const onFocus = () => wake(true), onShow = () => { if (!document.hidden) wake(true); };
          window.addEventListener('focus', onFocus); document.addEventListener('visibilitychange', onShow);
          // 在宿主「排序方式」菜单里挂上「智能排序」。
          const unmountSmartSort = mountSmartSortMenuItem({ updated: '最近更新', manual: '手动', smart: '智能排序' });
          wake(true); timer = setInterval(() => wake(false), 5000);
          return () => {
            alive = false; ++requestSerial; clearInterval(timer); observer.disconnect(); stopData(); stopFilter(); stopHover(); stopFolders(); stopFolder(); unmountSmartSort();
            document.removeEventListener('click', onFolderClick, true);
            window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onShow);
            style.remove();
            for (const title of touched.values()) clearColor(title);
            for (const title of folderTouched.values()) clearFolderTitle(title);
          };
        });
      }
    };
  }
});
