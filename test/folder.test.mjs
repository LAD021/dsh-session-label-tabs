// 文件夹优先（folder-first）的行为测试：用假 React 把浏览器半边的适配层跑一遍，
// 核对「传给官方侧栏组件的东西」和「写进官方视图存储的东西」——文件夹的顺序、筛选时藏起来的文件夹、
// 文件夹行上的状态文字、自动展开、拖动文件夹、第一次启用时切到按工作区分组、开关关掉后什么都不动。
// 客户端跑在另一个 realm 里，它给的数组 / 对象不能 deepStrictEqual（原型不同），一律转成文字比。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const NS = 'youxia-session-labels';
const FOREVER = 4102444800000;

const CATALOG = {
  ready: true, archived: [], pinned: ['s-pin'],
  workspaceOf: { 's-pin': 'w-pin', 's-idle': 'w-idle', 's-run': 'w-run', 's-hold': 'w-hold' },
  items: [
    { sessionId: 's-pin', title: '置顶的会话', updatedAt: 900, workspace: 'w-pin', exists: true },
    { sessionId: 's-idle', title: '闲着的会话', updatedAt: 100, workspace: 'w-idle', exists: true },
    { sessionId: 's-run', title: '在跑的会话', updatedAt: 700, workspace: 'w-run', exists: true },
    { sessionId: 's-hold', title: '雪藏的会话', updatedAt: 500, workspace: 'w-hold', exists: true },
  ],
};
const PAYLOAD = {
  revision: 3, appearance: 'tint',
  tags: [{ id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false }],
  assignments: { 's-run': ['t-maint'] },
  snoozes: { 's-hold': FOREVER },
};
const ORIGINAL_ORDER = ['w-empty', 'w-hold', 'w-run', 'w-pin', 'w-idle'];
const RANKED_ORDER = ['w-pin', 'w-idle', 'w-run', 'w-hold', 'w-empty'];
const GROUPED = { groupBy: 'workspace', orderBy: 'updated', groupExpansion: {}, sessionOrderByAccount: {} };
const json = value => JSON.stringify(value);

// 可拨动的时钟：「刚停不到 3 秒还算在跑」要等时间过去才失效；测试里的定时器是假的，只能手动拨
function clockDate() {
  const clock = { now: 1_700_000_000_000 };
  class ClockDate extends Date { static now() { return clock.now; } }
  clock.Date = ClockDate;
  clock.advance = ms => { clock.now += ms; };
  return clock;
}

// 假的页面元素：记下写上去的类名、样式变量，供断言（文件夹标题的色点和着色就是靠这些看出来的）
function fakeElement(tag = 'span') {
  const classes = new Set(), props = new Map();
  return {
    tag, isConnected: true, classes, props,
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle: (name, force) => { const on = force === undefined ? !classes.has(name) : !!force; if (on) classes.add(name); else classes.delete(name); return on; },
    },
    style: { setProperty: (name, value) => props.set(name, String(value)), removeProperty: name => props.delete(name) },
  };
}

// 文件夹行：title 是行里的标题元素（官方 DOM：span.slot.folder、span.slot.chevron、span.projectText > span.title、span.rowActions）
function fakeRow(key, attrs = {}, title = fakeElement()) {
  const values = { 'data-row-key': key, ...attrs };
  return {
    ...fakeElement('div'), title, values,
    getAttribute: name => (name in values ? values[name] : null),
    setAttribute: (name, value) => { values[name] = String(value); },
    removeAttribute: name => { delete values[name]; },
    querySelector: () => title,
  };
}

function fakeReact(effects) {
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children });
  class Component { constructor(props) { this.props = props; } setState(partial) { this.state = { ...this.state, ...partial }; } }
  const slots = new Map();
  let current = null, index = 0;
  const mine = () => slots.get(current);
  const take = initial => { const list = mine(); if (!(index in list)) list[index] = initial; return list[index++]; };
  return {
    createElement, Fragment: 'Fragment', Component,
    __enter(fn) { if (!slots.has(fn)) slots.set(fn, []); current = fn; index = 0; },
    useState: initial => { take(initial); const at = index - 1; return [mine()[at], next => { mine()[at] = typeof next === 'function' ? next(mine()[at]) : next; }]; },
    useMemo: fn => fn(), useCallback: fn => fn,
    useEffect: fn => { effects.push(fn); },
    useRef: value => { take(undefined); if (!mine()[index - 1]) mine()[index - 1] = { current: value }; return mine()[index - 1]; },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
}

async function boot({ storage = new Map(), view = GROUPED, payload = PAYLOAD, catalog = CATALOG, live: extraSessions = [] } = {}) {
  const source = await readFile(join(root, 'client.js'), 'utf8');
  let captured = null;
  const effects = [];
  const React = fakeReact(effects);
  const clock = clockDate();
  // storage 是 Map：两次 boot 传同一个，就能验证「记在 localStorage 里」的东西跨启动还在
  const localStorage = { getItem: key => (storage.has(key) ? storage.get(key) : null), setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  const folderRows = [];
  const handlers = new Map();
  const notifies = [];
  // 插件往宿主登记的东西：右键菜单（registrations）、菜单里打开的选择器（opens）、发往宿主的写操作（posts）、挂进插槽的组件（registered）
  const registrations = [], opens = [], posts = [], registered = new Map();
  let state = view;
  const listeners = new Set();
  const bound = { getSnapshot: () => state, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    store: { set(next) { state = next; for (const fn of listeners) fn(); } } };
  const sandbox = {
    window: { __ModuleLoader__: { load: options => { captured = options; } }, setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, removeEventListener() {},
      location: { href: 'http://localhost/' }, localStorage },
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, classList: { add() {}, remove() {} } }),
      head: { append() {}, appendChild() {} }, body: { appendChild() {} },
      querySelector: () => null,
      querySelectorAll: selector => (selector.startsWith('[data-row-key^="workspace:"]') ? folderRows : []),
      addEventListener: (type, fn, capture) => handlers.set(type + (capture ? ':capture' : ''), fn),
      removeEventListener: (type, _fn, capture) => handlers.delete(type + (capture ? ':capture' : '')),
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    queueMicrotask: fn => fn(),
    // 宿主：写操作只记下来，回给客户端的永远是同一份快照（真改数据的行为在 store.test.mjs 里测）
    fetch: async (_url, init) => { if (init?.method === 'POST') posts.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ...structuredClone(payload), sessions: structuredClone(catalog) }) }; },
    setInterval: () => 0, clearInterval: () => {}, console, setTimeout: () => 0, clearTimeout: () => {}, structuredClone, JSON, Math, Date: clock.Date, URL, Promise, Array, Object, CSS: { escape: value => value },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React;
    if (specifier === 'react-dom') return { createPortal: () => null };
    throw new Error('unexpected require: ' + specifier);
  });
  let passed = null;
  const original = { component: props => { passed = props; return null; }, children: { 'sidebar.session.row.trailing': true }, store: { create: () => bound } };
  const dragged = [];
  const live = { ids: CATALOG.items.map(item => item.sessionId), byId: Object.fromEntries(CATALOG.items.map(item => [item.sessionId, { running: false }])) };
  // 官方快照里除了有标题的会话，还可能有空白会话（新会话）；它们不在插件的会话目录里，但官方筛选时会保留当前那一条
  for (const row of extraSessions) { live.ids.push(row.sessionId); live.byId[row.sessionId] = row; }
  const workspaces = { phase: 'ready', state: 'ready', archivedSessionIds: [], pinnedSessionIds: ['s-pin'],
    items: ORIGINAL_ORDER.map(workspaceId => ({ workspaceId, path: 'E:\\work\\' + workspaceId, title: workspaceId, sessionIds: CATALOG.items.filter(item => item.workspace === workspaceId).map(item => item.sessionId) })) };
  const statuses = new Map();
  const props = {
    wide: true,
    useSessions: selector => selector(live),
    useWorkspaces: selector => selector(workspaces),
    useSessionStatus: selector => selector(statuses),
    actions: { insertWorkspaceBefore: async (...args) => { dragged.push(args); } },
    searchSessions: async () => ({ items: [] }), open: () => {},
  };
  const ctx = {
    effect: fn => { fn(); return () => {}; },
    get: () => ({ admit: () => ({}) }),
    slots: {
      inject(_name, callback) { callback(); return () => {}; },
      register(definition, component) { registered.set(definition.name + ':' + (definition.key || ''), component); return () => {}; },
      entries(name) { return name === 'sidebar.workspaces' ? [original] : []; },
      subscribe() { return () => {}; },
    },
    contextMenus: {
      register: definition => { registrations.push(definition); return () => {}; },
      close() {}, open: (target, at) => opens.push({ target, at }), active: null,
      notify: (message, success) => notifies.push({ message, success }),
    },
    uiWorkspace: {},
  };
  module.apply(ctx);
  // 等标签库第一次读回来（页签条、筛选都要等它）
  await new Promise(resolve => setImmediate(resolve));

  const render = node => {
    if (node === null || node === undefined || node === false) return null;
    if (typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(render);
    const { type, props: p, children } = node;
    if (type === 'Fragment') return render(children);
    if (typeof type === 'function') {
      if (type.prototype && typeof type.prototype.render === 'function') {
        const instance = new type({ ...p, children });
        instance.props = { ...p, children };
        instance.state = instance.state || {};
        return render(type.prototype.render.call(instance));
      }
      React.__enter(type);
      return render(type({ ...p, children }));
    }
    return { type, className: p?.className, props: p, children: render(children) };
  };
  const walk = (node, visit) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(child => walk(child, visit)); return; }
    visit(node);
    walk(node.children, visit);
  };
  const flush = () => {
    let ran = 0;
    while (effects.length) {
      const batch = effects.splice(0);
      for (const fn of batch) fn();
      ran += batch.length;
      assert.ok(ran < 400, '副作用没有收敛');
    }
  };
  const find = (tree, testFn) => { const found = []; walk(tree, node => { if (testFn(node)) found.push(node); }); return found; };
  // 画两遍：官方视图存储是在副作用里绑上的（真 React 里绑定后会自己重画一次），第二遍才读得到分组方式
  const draw = () => {
    let tree = null;
    for (let pass = 0; pass < 2; pass += 1) { React.__enter(original.component); tree = render(original.component(props)); flush(); }
    return tree;
  };
  return {
    module, live, statuses, workspaces, notifies, registrations, opens, posts, registered, folderRows, find, draw, flush, advance: clock.advance, dragged,
    props: () => passed,
    // 传给官方组件的文件夹顺序（文字）
    orderSeen: () => [...passed.useWorkspaces(value => value).items].map(item => item.workspaceId).join(','),
    view: () => state,
    setView: next => bound.store.set(next),
    addRow: (key, attrs) => { const row = fakeRow(key, attrs); folderRows.push(row); return row; },
    // 文件夹行的右键菜单此刻有哪些项：[{ id, label, disabled, run }]
    folderMenu: (workspaceId, displayTitle = workspaceId) => {
      const menu = registrations.find(item => item.target === 'workspace');
      assert.ok(menu, '没有登记文件夹行的右键菜单');
      return menu.resolve({ workspaceId, path: 'E:\\work\\' + workspaceId, displayTitle });
    },
    // 画一个挂进插槽的组件（比如标签选择器）。targetValue 是菜单带的值。
    paint: (name, targetValue) => {
      const component = registered.get(name);
      assert.ok(component, '没有挂进插槽：' + name);
      React.__enter(component);
      return render(component({ target: { value: targetValue } }));
    },
    // 用户点了文件夹行：expandedBefore 是点之前它是不是展开的（官方把状态写在 aria-expanded 上）
    clickFolder: (key, expandedBefore) => handlers.get('click:capture')({ target: { closest: () => fakeRow('workspace:' + key, { 'aria-expanded': expandedBefore ? 'true' : 'false' }) } }),
    rail: (tree, title) => find(tree, node => String(node?.className || '').includes('yxsl-railitem') && node.props?.title === title)[0],
    hideRule: tree => { const node = find(tree, candidate => candidate.type === 'style' && candidate.props?.['data-yxsl-folder-hide'])[0]; return node ? [node.children].flat().join('') : null; },
  };
}

test('文件夹和会话走同一条阶梯：置顶 → 久没动的 → 在跑的 → 雪藏的 → 空的；只换传给官方组件的数组顺序，宿主快照和其它字段不动', async () => {
  const app = await boot();
  app.live.byId['s-run'].running = true;
  app.draw();
  assert.equal(app.orderSeen(), RANKED_ORDER.join(','));
  assert.equal(app.workspaces.items.map(item => item.workspaceId).join(','), ORIGINAL_ORDER.join(','), '不改动宿主给的快照');
  assert.equal(app.props().useWorkspaces(value => value.phase), 'ready', '其它选择器照常取值');
  assert.equal([...app.props().useWorkspaces(value => value.pinnedSessionIds)].join(','), 's-pin');
});

test('文件夹行上的状态：在跑 x/总数、等你 n、全部雪藏；没有状态的不写属性', async () => {
  const app = await boot();
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  const stray = app.addRow('session:s-run');
  app.live.byId['s-run'].running = true;
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  app.draw();
  assert.equal(rows['w-run'].getAttribute('data-yxsl-fold'), '在跑 1/1');
  assert.equal(rows['w-run'].getAttribute('data-yxsl-foldstate'), 'running');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), '等你 1');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-foldstate'), 'waiting');
  assert.equal(rows['w-hold'].getAttribute('data-yxsl-fold'), '全部雪藏');
  for (const id of ['w-pin', 'w-empty']) assert.equal(rows[id].getAttribute('data-yxsl-fold'), null, id + ' 没有可显示的状态');
  assert.equal(stray.values['data-yxsl-fold'], undefined);
  // 状态消失后属性要撤掉，不能留着旧的（刚停不到 3 秒还算在跑，和会话排序的口径一致）
  app.live.byId['s-run'].running = false;
  app.statuses.clear();
  app.draw();
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), null);
  assert.equal(rows['w-run'].getAttribute('data-yxsl-fold'), '在跑 1/1', '刚停 3 秒内还算在跑');
  app.advance(4000);
  app.draw();
  assert.equal(rows['w-run'].getAttribute('data-yxsl-fold'), null);
  assert.equal(rows['w-run'].getAttribute('data-yxsl-foldstate'), null);
});

test('点标签页签：自己和后代里都没有命中会话的文件夹藏起来；回到「全部」后一条规则都不留', async () => {
  const app = await boot();
  let tree = app.draw();
  assert.equal(app.hideRule(tree), null, '没筛选时不藏任何文件夹');
  app.rail(tree, '维护').props.onClick();
  tree = app.draw();
  const rule = app.hideRule(tree) ?? '';
  for (const id of ['w-pin', 'w-idle', 'w-hold', 'w-empty']) assert.ok(rule.includes(`[data-row-key="workspace:${id}"]{display:none!important}`), '应藏起 ' + id);
  assert.ok(!rule.includes('workspace:w-run'), '有命中会话的文件夹留着');
  assert.equal([...app.props().useSessions(value => value.ids)].join(','), 's-run');
  app.rail(tree, '全部').props.onClick();
  assert.equal((app.hideRule(app.draw()) ?? ''), '', '回到全部后不再藏');
});

test('筛选时的空白会话：老空白会话不算命中、它所在的文件夹照样藏；只有当前打开的那条空白「新会话」所在的文件夹留着', async () => {
  const catalog = { ...CATALOG, workspaceOf: { ...CATALOG.workspaceOf, 's-blank-old': 'w-idle', 's-blank-cur': 'w-hold' } };
  // 官方快照里每行自带 id（和 byId 的键一致），currentRowSessionId 就靠它找当前会话
  const app = await boot({ catalog, live: [{ id: 's-blank-old', sessionId: 's-blank-old', blank: true }, { id: 's-blank-cur', sessionId: 's-blank-cur', blank: true, retainedBy: { mainView: 1 } }] });
  let tree = app.draw();
  app.rail(tree, '维护').props.onClick();
  tree = app.draw();
  const rule = app.hideRule(tree) ?? '';
  assert.ok(rule.includes('[data-row-key="workspace:w-idle"]'), '老空白会话所在的文件夹没有命中会话，应该藏');
  assert.ok(!rule.includes('workspace:w-hold'), '当前打开的空白新会话所在的文件夹留着');
  assert.ok(!rule.includes('workspace:w-run'));
  assert.ok(rule.includes('workspace:w-pin') && rule.includes('workspace:w-empty'));
});

test('自动展开：有会话在跑或等用户处理的文件夹自己展开，不需要注意了再收回去；用户手动点收过的不去碰', async () => {
  const app = await boot();
  app.live.byId['s-run'].running = true;
  app.draw();
  assert.equal(app.view().groupExpansion['w-run'], true, '在跑的文件夹自动展开');
  assert.equal(app.view().groupExpansion['w-idle'], undefined, '闲着的文件夹保持原样');

  // 用户点收：之后一直留着不动，哪怕还在跑
  app.clickFolder('w-run', true);
  app.setView({ ...app.view(), groupExpansion: { 'w-run': false } });
  app.draw();
  assert.equal(app.view().groupExpansion['w-run'], false, '用户点收的文件夹不重新弹开');

  // 不需要注意了：清掉「用户点收过」的记录，下一次再有动静还会自动展开
  app.live.byId['s-run'].running = false;
  app.advance(4000);
  app.draw();
  assert.equal(app.view().groupExpansion['w-run'], false);
  app.live.byId['s-run'].running = true;
  app.draw();
  assert.equal(app.view().groupExpansion['w-run'], true, '新一轮在跑时重新自动展开');

  // 这次是自己展开的：停下来后收回去
  app.live.byId['s-run'].running = false;
  app.advance(4000);
  app.draw();
  assert.equal(app.view().groupExpansion['w-run'], false, '自己展开的在停下来后收回');

  // 等用户处理也算需要注意
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'approval' } });
  app.draw();
  assert.equal(app.view().groupExpansion['w-idle'], true);

  // 用户手动点开的文件夹：停下来后不收
  app.clickFolder('w-idle', false);
  app.statuses.clear();
  app.draw();
  assert.equal(app.view().groupExpansion['w-idle'], true);
});

test('第一次启用文件夹优先：把官方的分组方式从单列表换成按工作区，只切一次；之后用户选回单列表就尊重', async () => {
  const storage = new Map();
  const first = await boot({ storage, view: { ...GROUPED, groupBy: 'flat' } });
  first.draw();
  assert.equal(first.view().groupBy, 'workspace');
  assert.equal(storage.get(NS + ':folder.migrated'), '1');

  const again = await boot({ storage, view: { ...GROUPED, groupBy: 'flat' } });
  again.draw();
  assert.equal(again.view().groupBy, 'flat', '已经切过一次，不再替用户改');

  // 插件启动时本来就在按工作区分组：也算迁过了，之后用户切到单列表不会被打回去
  const fresh = await boot({ storage: new Map(), view: GROUPED });
  fresh.draw();
  fresh.setView({ ...fresh.view(), groupBy: 'flat' });
  fresh.draw();
  assert.equal(fresh.view().groupBy, 'flat', '用户自己选的单列表保持不动');
});

test('文件夹自动排序时拖动文件夹：不发给宿主，提示原因', async () => {
  const app = await boot();
  app.draw();
  await app.props().actions.insertWorkspaceBefore('w-run', 'w-pin');
  assert.equal(app.dragged.length, 0, '不该请宿主改工作区顺序');
  assert.match(app.notifies.at(-1).message, /文件夹优先/);
});

test('关掉「文件夹优先」：顺序、分组方式、拖动都保持官方原样', async () => {
  const app = await boot({ storage: new Map([[NS + ':folder', '0']]), view: { ...GROUPED, groupBy: 'flat' } });
  app.live.byId['s-run'].running = true;
  const row = app.addRow('workspace:w-run');
  app.draw();
  assert.equal(app.orderSeen(), ORIGINAL_ORDER.join(','));
  assert.equal(app.view().groupBy, 'flat');
  assert.equal(Object.keys(app.view().groupExpansion).length, 0);
  assert.equal(row.getAttribute('data-yxsl-fold'), null);
  await app.props().actions.insertWorkspaceBefore('w-run', 'w-pin');
  assert.equal(json(app.dragged), json([['w-run', 'w-pin']]), '拖动照常发给宿主');
});

test('单列表视图里没有文件夹行：不排序、不藏、不自动展开', async () => {
  const app = await boot({ view: { ...GROUPED, groupBy: 'flat' }, storage: new Map([[NS + ':folder.migrated', '1']]) });
  app.live.byId['s-run'].running = true;
  let tree = app.draw();
  assert.equal(app.orderSeen(), ORIGINAL_ORDER.join(','));
  assert.equal(Object.keys(app.view().groupExpansion).length, 0);
  app.rail(tree, '维护').props.onClick();
  assert.equal((app.hideRule(app.draw()) ?? ''), '', '单列表里没有文件夹可藏');
});

test('按工作区树：命中的子文件夹要把祖先一起留下，其余藏起来；样式规则里的引号和反斜杠要转义', async () => {
  const app = await boot();
  const items = [{ workspaceId: 'root', path: 'E:\\WORK' }, { workspaceId: 'child', path: 'e:/work/sub/' }, { workspaceId: 'other', path: 'E:\\other' }];
  assert.equal(json(app.module.folderParents(items)), json({ child: 'root' }));
  assert.equal(app.module.hiddenFoldersOf(['root', 'child', 'other'], new Set(['child']), { child: 'root' }).join(','), 'other');
  assert.equal(app.module.hiddenFoldersOf(['root', 'child', 'other'], new Set(), {}).join(','), 'root,child,other');
  const rule = app.module.folderHideRule(['a"b', 'c\\d']);
  assert.equal(rule, String.raw`[data-row-key="workspace:a\"b"]{display:none!important}[data-row-key="workspace:c\\d"]{display:none!important}`);
  assert.equal(json(app.module.folderSummary(null)), json({ text: '', state: 'idle' }));
  assert.equal(json(app.module.folderSummary({ total: 5, running: 2, waiting: 1, held: 0 })), json({ text: '等你 1 · 在跑 2/5', state: 'running' }));
  assert.equal(json(app.module.folderSummary({ total: 3, running: 0, waiting: 1, held: 2 })), json({ text: '等你 1', state: 'waiting' }));
});

// ── v1.4.0：文件夹有自己的标签、置顶、雪藏（用户 2026-12-17：「把会话和文件夹用同样的逻辑来管理」）──────────
// 多一个开了颜色的标签「紧急」，打在在跑的会话上：文件夹行的色点和着色靠它看出来
const COLORED = { ...PAYLOAD, tags: [...PAYLOAD.tags, { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: true, showColor: true }],
  assignments: { ...PAYLOAD.assignments, 's-run': ['t-maint', 't-red'] } };
const VISIBLE = { ...CATALOG, visible: CATALOG.items.map(item => item.sessionId) };
const sorted = ids => [...ids].sort().join(',');

test('文件夹自己雪藏 / 置顶：行上写解锁时间和图钉，自己排到「雪藏」段 / 最前；里面的会话都算雪藏，不自动展开', async () => {
  const until = 1_700_000_600_000;   // 时钟（1_700_000_000_000）之后 10 分钟
  const app = await boot({ payload: { ...PAYLOAD, folders: { 'w-idle': { snooze: until, note: '等评审' }, 'w-pin': { pinned: true }, 'w-empty': { snooze: FOREVER } } } });
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  // 雪藏的文件夹里有在等你处理的：照样不展开、不列「等你」
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  app.live.byId['s-run'].running = true;
  app.draw();
  // 自己置顶的最前 → 在跑的 → 雪藏的（和别的段一样越久没动越靠上：没有会话的 w-empty 最前，然后是带 100 的 w-idle、带 500 的 w-hold）
  assert.equal(app.orderSeen(), 'w-pin,w-run,w-empty,w-idle,w-hold');
  const { day, time } = app.module.unlockParts(until);
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), '雪藏 · ' + day + time + ' 解锁');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-foldstate'), 'held');
  assert.equal(rows['w-empty'].getAttribute('data-yxsl-fold'), '雪藏 · 永久', '空文件夹自己雪藏了也显示');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-foldpin'), null);
  assert.equal(rows['w-pin'].getAttribute('data-yxsl-foldpin'), '1');
  assert.equal(rows['w-pin'].getAttribute('data-yxsl-fold'), null, '置顶的文件夹没有别的状态时只显示图钉');
  for (const id of ['w-run', 'w-hold', 'w-empty']) assert.equal(rows[id].getAttribute('data-yxsl-foldpin'), null);
  assert.equal(app.view().groupExpansion['w-idle'], undefined, '雪藏的文件夹不自动展开');
  assert.equal(app.view().groupExpansion['w-run'], true, '在跑的文件夹照常自动展开');

  // 到点解除：文件夹回到「等你」那一段，行上的雪藏文字换成「等你」
  app.advance(600_000);
  app.draw();
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), '等你 1');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-foldstate'), 'waiting');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-foldpin'), null);
  // 这时它是久没动的：回到最前面的普通段；还雪藏着的（w-empty、w-hold）按原序留在「雪藏」段
  assert.equal(app.orderSeen(), 'w-pin,w-idle,w-run,w-empty,w-hold');
});

test('文件夹雪藏摊到里面的会话上：单列表里会话沉到「雪藏」段（智能排序），页签的进度统计不计入', async () => {
  const until = 1_700_000_600_000;
  const app = await boot({ catalog: VISIBLE, view: { ...GROUPED, groupBy: 'flat' }, storage: new Map([[NS + ':folder.migrated', '1'], [NS + ':tidy', '1']]),
    payload: { ...PAYLOAD, folders: { 'w-idle': { snooze: until, note: '等评审' } } } });
  // 智能排序在单列表下写的是官方视图存储里的总顺序（不含置顶的 s-pin）
  const flatOrder = () => [...(app.view().sessionOrderByAccount['__flat_session_order__'] || [])].join(',');
  let tree = app.draw();
  // w-idle 雪藏后 s-idle 沉到雪藏段，排在 s-hold 前面（先解锁的在前）
  assert.equal(flatOrder(), 's-run,s-idle,s-hold');
  assert.equal(app.rail(tree, '全部').props['aria-label'], '全部，正在运行 0/2（0%），已雪藏 2 条不计入');
  app.advance(600_000);
  tree = app.draw();
  assert.equal(flatOrder(), 's-idle,s-run,s-hold', '到点回到原位（久没动的在前）');
  assert.equal(app.rail(tree, '全部').props['aria-label'], '全部，正在运行 0/3（0%），已雪藏 1 条不计入');
});

test('文件夹手动打的标签算整个文件夹的：筛选时文件夹留下、里面的会话都显示；自动汇总的文件夹只按会话自己的标签筛', async () => {
  // w-idle 手动打上「维护」（里面的 s-idle 自己没有）；w-run 自动汇总（里面的 s-run 自己带「维护」）；w-pin 自动汇总、里面没有带标签的会话
  const app = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, folders: { 'w-idle': { tags: ['t-maint'] } } } });
  let tree = app.draw();
  assert.equal(app.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/2（0%），已雪藏 1 条不计入', '统计也算上文件夹手动打的标签（s-run 自己带的 + s-idle 从文件夹带上的）');
  app.rail(tree, '维护').props.onClick();
  tree = app.draw();
  const rule = app.hideRule(tree) ?? '';
  assert.ok(!rule.includes('workspace:w-idle'), '文件夹自己带这个标签，整个文件夹留下');
  assert.ok(!rule.includes('workspace:w-run'), '里面有会话带这个标签');
  for (const id of ['w-pin', 'w-hold', 'w-empty']) assert.ok(rule.includes(`[data-row-key="workspace:${id}"]`), '应藏起 ' + id);
  assert.equal(sorted(app.props().useSessions(value => value.ids)), 's-idle,s-run', '手动打在文件夹上的标签，里面的会话都算带上');
  // 「未打标」：带上了文件夹标签的会话不算未打标，它所在的文件夹也跟着藏
  app.rail(tree, '未打标').props.onClick();
  tree = app.draw();
  assert.equal(sorted(app.props().useSessions(value => value.ids)), 's-hold,s-pin', '只有自己没标签、文件夹也没手动打标的会话留下');
  assert.ok((app.hideRule(tree) ?? '').includes('[data-row-key="workspace:w-idle"]'));
  // 手动设成「一个都不要」的文件夹：里面的会话只按自己的标签算
  const bare = await boot({ payload: { ...PAYLOAD, assignments: { ...PAYLOAD.assignments, 's-idle': ['t-maint'] }, folders: { 'w-idle': { tags: [] } } } });
  tree = bare.draw();
  bare.rail(tree, '维护').props.onClick();
  tree = bare.draw();
  assert.equal(sorted(bare.props().useSessions(value => value.ids)), 's-idle,s-run', '文件夹手动去掉的标签不从会话上摘掉');
  assert.ok(!(bare.hideRule(tree) ?? '').includes('workspace:w-idle'), '里面有命中的会话，文件夹留下');
});

test('文件夹右键菜单：标签、置顶 / 取消置顶、解除雪藏（只在雪藏时出现）；宿主半边还是旧版时一项都不出', async () => {
  const app = await boot({ payload: { ...PAYLOAD, folders: { 'w-idle': { snooze: FOREVER }, 'w-pin': { pinned: true } } } });
  app.draw();
  const held = app.folderMenu('w-idle', '闲着的文件夹'), pinned = app.folderMenu('w-pin');
  const ids = items => [...items].map(item => item.id).join(',');
  assert.equal(ids(held), 'tags,pin,unsnooze');
  assert.equal(ids(pinned), 'tags,pin', '没雪藏的没有「解除雪藏」');
  assert.equal(pinned.find(item => item.id === 'pin').label, '取消置顶');
  assert.equal(held.find(item => item.id === 'pin').label, '置顶');
  assert.equal(ids(app.folderMenu('w-run')), 'tags,pin');
  assert.equal(ids(app.folderMenu('w-empty')), 'tags,pin', '空文件夹（没雪藏）也是这两项');
  // 「标签」在这个文件夹行上打开标签选择器
  held[0].run();
  assert.equal(json(app.opens.at(-1).target), json({ kind: NS, value: { workspaceId: 'w-idle', displayTitle: '闲着的文件夹' } }));
  // 置顶 / 解除雪藏：发给宿主的是对应操作，解除后提示一句
  await pinned.find(item => item.id === 'pin').run();
  assert.equal(json(app.posts.at(-1)), json({ op: 'folderPin', workspaceId: 'w-pin', pinned: false }));
  assert.equal(app.notifies.length, 0, '置顶不弹提示');
  await held.find(item => item.id === 'unsnooze').run();
  assert.equal(json(app.posts.at(-1)), json({ op: 'folderUnsnooze', workspaceId: 'w-idle' }));
  assert.deepEqual(app.notifies.at(-1), { message: '已解除「闲着的文件夹」的雪藏', success: true });
  // 宿主半边还是旧版（快照里没有 folders）：三项都不出现，免得点了报错
  const old = await boot({ payload: { revision: 3, appearance: 'tint', tags: PAYLOAD.tags, assignments: PAYLOAD.assignments, snoozes: PAYLOAD.snoozes } });
  old.draw();
  assert.equal(old.folderMenu('w-idle').length, 0);
});

test('文件夹的标签选择器：列的是有效标签（自动汇总 / 手动），点一下在有效标签的基础上加减、整份写回；下面有「改回自动汇总」', async () => {
  // w-run 自动汇总：里面的 s-run 带「维护」「紧急」；w-idle 手动设过（一个都不要）
  const app = await boot({ payload: { ...COLORED, folders: { 'w-idle': { tags: [] } } } });
  app.draw();
  const checks = workspaceId => {
    const picker = app.paint('contextMenu.content:' + NS, { workspaceId, displayTitle: workspaceId });
    return { picker, rows: app.find(picker, node => node.type === 'button' && node.props?.role === 'menuitemcheckbox') };
  };
  const auto = checks('w-run'), manual = checks('w-idle');
  assert.equal(auto.picker.props['aria-label'], '修改文件夹标签');
  assert.equal([...auto.rows].map(row => [row.children[1]?.children, row.props['aria-checked']].join('=')).join('|'), '维护=true|紧急=true');
  assert.ok(JSON.stringify(auto.picker).includes('自动汇总自文件夹里的会话'), '自动汇总的要说明「改一下就改成手动」');
  assert.equal([...manual.rows].map(row => row.props['aria-checked']).join(','), 'false,false');
  assert.ok(JSON.stringify(manual.picker).includes('手动维护的标签'));
  // 写操作是排队发的（连点不丢），等一轮再读
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const posted = async () => { await settle(); return json(app.posts.at(-1)); };
  // 手动「一个都不要」的文件夹点「维护」：写回 [维护]
  manual.rows[0].props.onClick({ stopPropagation() {} });
  assert.equal(await posted(), json({ op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-maint'] }));
  // 自动汇总的文件夹去掉「紧急」：在并集的基础上减，写回 [维护]（从此改成手动）
  auto.rows[1].props.onClick({ stopPropagation() {} });
  assert.equal(await posted(), json({ op: 'folderTags', workspaceId: 'w-run', tagIds: ['t-maint'] }));
  // 连点两个不丢：排队逐个发
  manual.rows[0].props.onClick({ stopPropagation() {} });
  manual.rows[1].props.onClick({ stopPropagation() {} });
  await settle();
  assert.equal(json(app.posts.slice(-2)), json([{ op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-maint'] }, { op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-red'] }]));
  // 选择器下面：新建（建好打在这个文件夹上）、改回自动汇总（只在手动时出现）、完成；会话的还是原来三项
  const menu = app.registrations.find(item => item.target === NS);
  assert.equal([...menu.resolve({ workspaceId: 'w-idle' })].map(item => item.id).join(','), 'create,auto,done');
  assert.equal([...menu.resolve({ workspaceId: 'w-run' })].map(item => item.id).join(','), 'create,done');
  assert.equal([...menu.resolve({ sessionId: 's-run' })].map(item => item.id).join(','), 'create,clear,done');
  menu.resolve({ workspaceId: 'w-idle' }).find(item => item.id === 'auto').run();
  assert.equal(await posted(), json({ op: 'folderAuto', workspaceId: 'w-idle' }));
});

test('文件夹行上的标签：标题按主标签着色、后面画色点（关了颜色的标签只着色不画点）；标签没了、或关掉文件夹优先，就还原', async () => {
  const app = await boot({ payload: { ...COLORED, folders: { 'w-pin': { tags: ['t-red'] } } } });
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  app.draw();
  // w-run 自动汇总出「维护」（关了颜色）「紧急」；w-pin 手动打上「紧急」
  for (const id of ['w-run', 'w-pin']) {
    const title = rows[id].title;
    assert.ok(title.classes.has('yxsl-foldtags'), id);
    assert.equal(title.props.get('--yxsl-ntags'), '1', id + ' 只画一个点');
    assert.equal(title.props.get('--yxsl-t1'), '#FF3B30');
    assert.equal(title.props.get('--yxsl-t2'), 'transparent');
    assert.ok(title.classes.has('yxsl-title-color'), id + ' 标题按主标签着色');
    assert.equal(title.props.get('--yxsl-color'), '#FF3B30');
  }
  for (const id of ['w-idle', 'w-hold', 'w-empty']) assert.equal(rows[id].title.classes.has('yxsl-foldtags'), false, id + ' 没有标签');
  // 显示方式切成「标签符号」：只画点，不着色
  const marks = await boot({ payload: { ...COLORED, appearance: 'marks' } });
  const row = marks.addRow('workspace:w-run');
  marks.draw();
  assert.equal(row.title.props.get('--yxsl-ntags'), '1');
  assert.equal(row.title.classes.has('yxsl-title-color'), false);
  // 关掉「文件夹优先」（设置里的开关）：色点和着色都撤掉，行上的属性清空
  const settings = app.paint('settings.section:');
  app.find(settings, node => node.type === 'input' && node.props?.type === 'checkbox')[0].props.onChange({ target: { checked: false } });
  app.draw();
  for (const id of ['w-run', 'w-pin']) {
    assert.equal(rows[id].title.classes.has('yxsl-foldtags'), false);
    assert.equal(rows[id].title.classes.has('yxsl-title-color'), false);
    assert.equal(rows[id].title.props.size, 0, '样式变量清干净');
  }
  assert.equal(rows['w-pin'].getAttribute('data-yxsl-foldpin'), null);
});

// ── 状态入口（1.5.0）：等我 / 在跑 / 无任务 ─────────────────────────────────────────────
const railItems = (app, tree) => app.find(tree, node => String(node?.className || '').split(' ').includes('yxsl-railitem'));
const seenIds = app => [...app.props().useSessions(value => value.ids)].join(',');
const pressed = (app, tree, title) => app.rail(tree, title).props['aria-pressed'];

test('状态入口排在「全部」后面：点一下只剩那种会话所在的文件夹，再点取消；和标签互斥；不记进本地存储', async () => {
  const storage = new Map();
  // 统计只数宿主给的 visible（绑定工作区 + 未归档 + 有标题），所以要带上
  const app = await boot({ storage, catalog: VISIBLE });
  app.live.byId['s-run'].running = true;
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  let tree = app.draw();
  assert.equal(railItems(app, tree).map(node => node.props.title).join(','), '全部,等我,在跑,无任务,未打标,维护');
  assert.equal(app.rail(tree, '等我').props['aria-label'], '等我，1 个会话等你处理');
  assert.equal(app.rail(tree, '在跑').props['aria-label'], '在跑，1 个会话正在运行');
  assert.equal(app.rail(tree, '无任务').props['aria-label'], '无任务，1 个文件夹没有会话', 'w-empty 没有可见会话');
  for (const title of ['等我', '在跑', '无任务']) {
    assert.equal(app.find(app.rail(tree, title), node => node.className === 'yxsl-activity').length, 0, title + ' 没有进度条');
    assert.equal(app.find(app.rail(tree, title), node => ['yxsl-running-ring', 'yxsl-waiting-mark'].includes(node.className)).length, 0, title + ' 不叠转圈和角标');
  }
  // 等我：只剩等用户处理的 s-idle，别的文件夹都藏起来
  app.rail(tree, '等我').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-idle');
  const waiting = app.hideRule(tree) ?? '';
  for (const id of ['w-pin', 'w-run', 'w-hold', 'w-empty']) assert.ok(waiting.includes(`[data-row-key="workspace:${id}"]`), '应藏起 ' + id);
  assert.ok(!waiting.includes('workspace:w-idle'), '有命中会话的文件夹留着');
  assert.equal(pressed(app, tree, '等我'), true);
  assert.equal(pressed(app, tree, '全部'), false, '状态视图生效时「全部」不算选中');
  assert.equal(pressed(app, tree, '维护'), false);
  // 状态视图是临时看一眼的：不写进本地存储
  assert.equal(Object.hasOwn(JSON.parse(storage.get(NS + ':filter')), 'status'), false);
  // 点一个标签就离开状态视图
  app.rail(tree, '维护').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-run');
  assert.equal(pressed(app, tree, '等我'), false);
  // 在跑：回合在飞的 s-run；刚停不到 3 秒的也算
  app.live.byId['s-idle'].running = true;
  app.draw();
  app.live.byId['s-idle'].running = false;
  app.rail(tree, '在跑').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-idle,s-run', '顺序照官方快照，不在这里重排');
  assert.ok(!(app.hideRule(tree) ?? '').includes('workspace:w-idle'), '3 秒余量内它所在的文件夹留着');
  app.advance(3100);
  tree = app.draw();
  assert.equal(seenIds(app), 's-run', '余量过了就不再算在跑');
  // 再点一下「在跑」：取消，回到全部
  app.rail(tree, '在跑').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold');
  assert.equal(app.hideRule(tree), null, '回到全部后一条规则都不留');
  // 无任务：只留没有可见会话的文件夹，会话一条都不留
  app.rail(tree, '无任务').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), '');
  const empty = app.hideRule(tree) ?? '';
  for (const id of ['w-pin', 'w-idle', 'w-run', 'w-hold']) assert.ok(empty.includes(`[data-row-key="workspace:${id}"]`), '应藏起 ' + id);
  assert.ok(!empty.includes('workspace:w-empty'), '没有会话的文件夹留着');
  assert.equal(pressed(app, tree, '无任务'), true);
  // 本地存储里记的还是标签筛选（这里是没有筛选），下次启动不会一头扎进空列表
  app.rail(tree, '全部').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold', '回到全部');
  assert.equal(app.hideRule(tree), null);
});

test('状态视图里的空白会话：当前打开的那条空白「新会话」和它所在的文件夹照常留着', async () => {
  const catalog = { ...CATALOG, workspaceOf: { ...CATALOG.workspaceOf, 's-blank-cur': 'w-hold' } };
  const app = await boot({ catalog, live: [{ id: 's-blank-cur', sessionId: 's-blank-cur', blank: true, retainedBy: { mainView: 1 } }] });
  let tree = app.draw();
  for (const title of ['等我', '在跑', '无任务']) {
    app.rail(tree, title).props.onClick();
    tree = app.draw();
    assert.equal(seenIds(app), 's-blank-cur', title + '：会话只剩当前这条空白新会话');
    const rule = app.hideRule(tree) ?? '';
    assert.ok(!rule.includes('workspace:w-hold'), title + '：它所在的文件夹留着');
    for (const id of ['w-pin', 'w-idle', 'w-run']) assert.ok(rule.includes(`[data-row-key="workspace:${id}"]`), title + '：应藏起 ' + id);
  }
});

test('「无任务」只对文件夹有意义：单列表视图里不出这个入口，切到单列表后它也不再筛会话；等我 / 在跑照常', async () => {
  const app = await boot();
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'approval' } });
  let tree = app.draw();
  app.rail(tree, '无任务').props.onClick();
  app.setView({ ...GROUPED, groupBy: 'flat' });
  tree = app.draw();
  assert.equal(railItems(app, tree).map(node => node.props.title).join(','), '全部,等我,在跑,未打标,维护');
  assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold', '单列表里不按「无任务」筛会话');
  app.rail(tree, '等我').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-idle');
});

// 设置里「按标签筛选」那一栏只在菜单打开时经 portal 画出来（假环境里 portal 是空的），它和状态视图互斥的两处改动只有代码审查。
