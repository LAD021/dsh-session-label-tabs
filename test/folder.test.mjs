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

function fakeRow(key, attrs = {}) {
  const values = { 'data-row-key': key, ...attrs };
  return {
    values, isConnected: true, classList: { add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} },
    getAttribute: name => (name in values ? values[name] : null),
    setAttribute: (name, value) => { values[name] = String(value); },
    removeAttribute: name => { delete values[name]; },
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
    fetch: async () => ({ ok: true, json: async () => ({ ...structuredClone(payload), sessions: structuredClone(catalog) }) }),
    setInterval: () => 0, clearInterval: () => {}, console, setTimeout: () => 0, clearTimeout: () => {}, structuredClone, JSON, Math, Date: clock.Date, URL, Promise, Array, Object,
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
      inject(name, callback) { if (name === 'sidebar.workspaces') callback(); return () => {}; },
      register() { return () => {}; },
      entries(name) { return name === 'sidebar.workspaces' ? [original] : []; },
      subscribe() { return () => {}; },
    },
    contextMenus: { register: () => () => {}, close() {}, notify: message => notifies.push(message), open() {}, active: null },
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
    module, live, statuses, workspaces, notifies, folderRows, find, draw, flush, advance: clock.advance, dragged,
    props: () => passed,
    // 传给官方组件的文件夹顺序（文字）
    orderSeen: () => [...passed.useWorkspaces(value => value).items].map(item => item.workspaceId).join(','),
    view: () => state,
    setView: next => bound.store.set(next),
    addRow: (key, attrs) => { const row = fakeRow(key, attrs); folderRows.push(row); return row; },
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
  assert.match(app.notifies.at(-1), /文件夹优先/);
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
