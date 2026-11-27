# 把「智能排序」以新实现（自定义排序值 + 官方手动账本）装回 client.js。
# 用法: python -I patch-tidy-v2.py   （在标签仓根目录执行）
import sys

p = 'client.js'
raw = open(p, 'rb').read().decode('utf-8')
nl = '\r\n' if '\r\n' in raw else '\n'
s = raw.replace('\r\n', '\n')

def rep(old, new, label):
    global s
    n = s.count(old)
    assert n == 1, f'{label}: 匹配 {n} 次'
    s = s.replace(old, new)

# A1 图标 + 排序值常量
rep("    const tone = color => String(color).toUpperCase() === '#8E8E93' ? '#6E6E73' : color;\n",
    """    const tone = color => String(color).toUpperCase() === '#8E8E93' ? '#6E6E73' : color;
    // 「智能排序」自己的图标：三条递减横线（排序）+ 右上角星（智能）。
    const SMART_SORT_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">'
      + '<path d="M3 6h11M3 12h8M3 18h5"/>'
      + '<path d="M18.5 3.2l1 2.6 2.6 1-2.6 1-1 2.6-1-2.6-2.6-1 2.6-1z" fill="currentColor" stroke="none"/>'
      + '</svg>';
""", 'A1')

# A2 tidyOrders 纯函数（接在 freshSessions 后）
rep("      return ids.filter(id => !seen.has(id));\n    }\n",
    """      return ids.filter(id => !seen.has(id));
    }
    /**
     * 智能排序的顺序：置顶由宿主自己排在前面，这里只排后面两段——
     * 普通会话（按时间正序，久未动的在前）在上，带「等待中」标签的会话（同样正序）沉底。
     * @returns {Record<string, string[]>} 工作区 id → 该工作区的会话 id 顺序
     */
    function tidyOrders(snapshot, { pinned = new Set(), waiting = new Set(), workspaceOf = {} } = {}) {
      if (!snapshot || !Array.isArray(snapshot.ids) || !snapshot.byId) return {};
      const buckets = new Map();
      for (const id of snapshot.ids) {
        const summary = snapshot.byId[id];
        if (!summary || summary.blank) continue;      // 空白新会话由宿主钉在首位，不参与排序
        if (pinned.has(id)) continue;                  // 置顶由宿主自己放前面，写进手动顺序会把它挤下去
        const workspaceId = workspaceOf[id];
        if (typeof workspaceId !== 'string' || workspaceId === '') continue;
        if (!buckets.has(workspaceId)) buckets.set(workspaceId, { ordinary: [], waiting: [] });
        const bucket = buckets.get(workspaceId);
        (waiting.has(id) ? bucket.waiting : bucket.ordinary).push({ id, at: Number(summary.updatedAt) || 0 });
      }
      // 这个视图是「该回谁」清单：越久没动的越靠上，所以按时间正序（旧的在前）。
      const byStaleness = (left, right) => left.at - right.at || (left.id < right.id ? -1 : 1);
      const orders = {};
      for (const [workspaceId, bucket] of buckets) {
        orders[workspaceId] = [...bucket.ordinary.sort(byStaleness), ...bucket.waiting.sort(byStaleness)].map(entry => entry.id);
      }
      return orders;
    }
""", 'A2')

# A3 导出
rep("      matches, filterSnapshot, protectOrder, filterSearch, sessionRows, followTarget, freshSessions,\n",
    "      matches, filterSnapshot, protectOrder, filterSearch, sessionRows, followTarget, freshSessions, tidyOrders,\n", 'A3')

# A4 官方视图存储的句柄来源
rep("        const data = source(EMPTY), sessions = source({ ready: false, items: [], archived: [] });\n",
    "        const data = source(EMPTY), sessions = source({ ready: false, items: [], archived: [] });\n"
    "        // 官方侧栏条目上的视图存储（排序方式 / 手动顺序账本），由适配循环捕获。\n"
    "        const viewStore = source(null);\n", 'A4')

# A5 tidy 状态源
rep("        // 新会话自动沿用到当前标签：默认开，用户可在设置里关。\n        const follow = source(true);\n",
    """        // 新会话自动沿用到当前标签：默认开，用户可在设置里关。
        const follow = source(true);
        // 智能排序：置顶在前、普通按时间正序（久未动在前）、「等待中」沉底。默认关。
        const tidy = source(false);
""", 'A5')

# A6 readTidy / setTidy / 菜单注入
rep("""        function setFilter(next) {
          filter.set(next);
          try { window.localStorage.setItem(NS + ':filter', JSON.stringify(next)); } catch { /* private browsing */ }
        }
""", """        function setFilter(next) {
          filter.set(next);
          try { window.localStorage.setItem(NS + ':filter', JSON.stringify(next)); } catch { /* private browsing */ }
        }
        function readTidy() {
          try { return window.localStorage.getItem(NS + ':tidy') === '1'; } catch { return false; }
        }
        function setTidy(value) {
          if (tidy.getSnapshot() === value) return;
          tidy.set(value);
          try { window.localStorage.setItem(NS + ':tidy', value ? '1' : '0'); } catch { /* private browsing */ }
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
            if (updated.nextElementSibling?.hasAttribute?.('data-yxsl-smart-sort')) return;
            if (updated.parentElement?.querySelector?.('[data-yxsl-smart-sort]')) return;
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
              setFilter({ ids: [], mode: 'any', untagged: false });
              setTidy(true);
            }, true);
            updated.after(clone);
          };
          const observer = new MutationObserver(() => { try { decorate(); } catch { /* 菜单结构变了就当没有 */ } });
          observer.observe(document.body, { childList: true, subtree: true });
          return () => { observer.disconnect(); };
        }
""", 'A6')

# A7 初始化
rep("        follow.set(readFollow());\n", "        follow.set(readFollow());\n        tidy.set(readTidy());\n", 'A7')

# A8 设置页说明
rep("              h('p', { className: 'yxsl-muted' }, '统计口径：只算「绑定到已注册工作区 + 未归档 + 非子智能体 + 有标题」的会话；空会话与已归档会话不计入角标，也不出现在按标签的视图里。')),",
    """              h('p', { className: 'yxsl-muted' }, '统计口径：只算「绑定到已注册工作区 + 未归档 + 非子智能体 + 有标题」的会话；空会话与已归档会话不计入角标，也不出现在按标签的视图里。'),
              h('p', { className: 'yxsl-muted' }, '智能排序（视图选项 → 排序方式 → 智能排序）：置顶在最前，普通会话按最近活动时间正序（越久没动越靠上），带「等待中」标签的会话沉底。拖拽或改回「手动排序 / 最近更新」即退出。')),""", 'A8')

# A9 页签条点击退出智能排序
rep("""                  const commit = entry => {
                    setFilter(entry.active && entry.key !== '__all'
""", """                  const commit = entry => {
                    if (entry.key !== '__all') setTidy(false);
                    setFilter(entry.active && entry.key !== '__all'
""", 'A9')

# A10 适配循环捕获官方视图存储
rep("              for (const entry of ctx.slots.entries('sidebar.workspaces')) {\n                if (saved.has(entry) || typeof entry.component !== 'function' || !entry.children?.['sidebar.session.row.trailing']) continue;\n",
    """              for (const entry of ctx.slots.entries('sidebar.workspaces')) {
                if (entry.registrant === '@deepseek-ai/dsh-client-ui-workspace' && entry.store && typeof entry.store.create === 'function') viewStore.set(entry.store);
                if (saved.has(entry) || typeof entry.component !== 'function' || !entry.children?.['sidebar.session.row.trailing']) continue;
""", 'A10')

# A11 Browser：订阅官方视图存储 + 智能排序写入器
rep("                  }, [rawSnapshot, following, f, state.tags]);\n                  // HOTFIX 2026-11-25:",
    """                  }, [rawSnapshot, following, f, state.tags]);
                  // 智能排序（规则版）：订阅官方视图存储，把排序值写成自定义项、顺序写进手动账本。
                  // 官方渲染在非「最近更新」时一律读账本；宿主的顺序同步只在「手动排序」下运行，
                  // 所以不需要包组件、掐同步或禁拖拽（拖拽 / 选原生两项会自然退出）。
                  const viewHandle = useSource(viewStore);
                  const viewRef = React.useRef(null);
                  const [, bumpView] = React.useReducer(x => x + 1, 0);
                  React.useEffect(() => {
                    if (!viewHandle) return;
                    let bound;
                    try { bound = viewHandle.create(); } catch { return; }
                    viewRef.current = bound;
                    const off = bound.subscribe(() => bumpView());
                    bumpView();
                    return () => { if (typeof off === 'function') off(); viewRef.current = null; };
                  }, [viewHandle]);
                  const view = viewRef.current;
                  const tidyOn = useSource(tidy) && !f.untagged && f.ids.length === 0 && !!view;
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
                    const orders = tidyOrders(
                      { ids: catalog.items.map(item => item.sessionId), byId: Object.fromEntries(catalog.items.map(item => [item.sessionId, { updatedAt: item.updatedAt || 0, blank: item.blank === true }])) },
                      { pinned, waiting, workspaceOf },
                    );
                    const keys = Object.keys(orders);
                    if (!keys.length) return;
                    const account = { ...cur.sessionOrderByAccount };
                    for (const key of keys) account[key] = orders[key].slice();
                    const same = cur.orderBy === TIDY_ORDER && keys.every(key => JSON.stringify(cur.sessionOrderByAccount[key] ?? []) === JSON.stringify(account[key]));
                    if (same) return;
                    view.store.set({ ...cur, orderBy: TIDY_ORDER, sessionOrderByAccount: account });
                  }, [view, tidyOn, catalog.items, catalog.pinned, catalog.workspaceOf, state.tags, state.assignments, f]);
                  // HOTFIX 2026-11-25:""", 'A11')

# A12a 排序值常量
rep("    function protectOrder(actions, f) {\n",
    """    // 智能排序写进官方视图存储的自定义排序值：非「最近更新」即走手动账本，
    // 且宿主的顺序同步只在「手动排序」下运行，不会把它冲掉。
    const TIDY_ORDER = 'yxsl-smart-sort';
    function protectOrder(actions, f) {
""", 'A12a')

# A12b 菜单挂载与卸载
rep("          void refresh(); timer = setInterval(wake, 5000);\n          return () => {\n            alive = false; ++requestSerial; clearInterval(timer); observer.disconnect(); stopData();\n",
    """          // 在宿主「排序方式」菜单里挂上「智能排序」。
          const unmountSmartSort = mountSmartSortMenuItem({ updated: '最近更新', manual: '手动', smart: '智能排序' });
          void refresh(); timer = setInterval(wake, 5000);
          return () => {
            alive = false; ++requestSerial; clearInterval(timer); observer.disconnect(); stopData(); unmountSmartSort();
""", 'A12b')

open(p, 'wb').write(s.replace('\n', nl).encode('utf-8'))
print('CLIENT_PATCHED lines', s.count('\n') + 1, '| newline', repr(nl))
