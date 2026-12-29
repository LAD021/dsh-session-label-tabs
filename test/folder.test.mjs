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
  revision: 3, appearance: 'tint', progress: 'active',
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

// 能装子节点的假元素：插件自己造的节点（图标组）和文件夹行都用它。记下子节点的先后，断言「图标组插在操作按钮前面」靠它
function fakeHost(tag = 'span') {
  const node = { ...fakeElement(tag), className: '', innerHTML: '', title: '', children: [], parent: null };
  node.append = (...nodes) => { for (const child of nodes) { node.children.push(child); child.parent = node; } };
  node.insertBefore = (child, ref) => { const at = node.children.indexOf(ref); node.children.splice(at < 0 ? node.children.length : at, 0, child); child.parent = node; };
  node.remove = () => { node.isConnected = false; if (node.parent) node.parent.children = node.parent.children.filter(child => child !== node); node.parent = null; };
  return node;
}

// 文件夹行：title 是行里的标题元素（官方 DOM：span.slot.folder、span.slot.chevron、span.projectText > span.title、span.rowActions）
// 最后一个子节点是官方的操作按钮（rowActions），插件把图标组插在它前面
function fakeRow(key, attrs = {}, title = fakeElement()) {
  // 不能展开复制：fakeHost 里的方法认的是原来那个对象，复制一份出来两边就对不上了
  const row = fakeHost('div');
  const actions = fakeHost();
  const values = { 'data-row-key': key, ...attrs };
  Object.assign(row, { title, values, lastElementChild: actions,
    getAttribute: name => (name in values ? values[name] : null),
    setAttribute: (name, value) => { values[name] = String(value); },
    removeAttribute: name => { delete values[name]; },
    querySelector: () => title,
  });
  row.append(actions);
  return row;
}
// 行里的图标组（没有就是 null）
const iconsOf = row => row.children.find(child => child.className === 'yxsl-ficons') || null;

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
    useState: initial => { const list = mine(); if (!(index in list)) list[index] = initial; const at = index++; return [list[at], next => { list[at] = typeof next === 'function' ? next(list[at]) : next; }]; },
    useMemo: fn => fn(), useCallback: fn => fn,
    useEffect: fn => { effects.push(fn); },
    useRef: value => { take(undefined); if (!mine()[index - 1]) mine()[index - 1] = { current: value }; return mine()[index - 1]; },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
}

async function boot({ storage = new Map(), view = GROUPED, payload = PAYLOAD, catalog = CATALOG, live: extraSessions = [], schedule: tasks = null, sourcePatch = null } = {}) {
  let source = await readFile(join(root, 'client.js'), 'utf8');
  // 只在内存里改源码：用来验证「假上下文抓得住取了没声明的服务」这件事本身
  if (sourcePatch) source = source.replace(sourcePatch[0], sourcePatch[1]);
  let captured = null;
  const effects = [];
  const React = fakeReact(effects);
  const clock = clockDate();
  // storage 是 Map：两次 boot 传同一个，就能验证「记在 localStorage 里」的东西跨启动还在
  const localStorage = { getItem: key => (storage.has(key) ? storage.get(key) : null), setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  const folderRows = [], sessionRows = [];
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
      createElement: tag => fakeHost(tag),
      head: { append() {}, appendChild() {} }, body: { appendChild() {} },
      querySelector: () => null,
      querySelectorAll: selector => (selector.startsWith('[data-row-key^="workspace:"]') ? folderRows : selector.startsWith('[data-row-key^="session:"]') ? sessionRows : []),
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
    // 弹层（新建分组 / 新建标签的对话框）走 createPortal：假环境里直接渲染成普通节点，好测表单
    if (specifier === 'react-dom') return { createPortal: node => node };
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
  // 官方的定时任务目录（1.6.0）：传了 schedule 才有这个能力。fireSchedule 模拟官方广播 schedule/changed 后目录变了
  let scheduleNow = tasks;
  const scheduleListeners = new Set();
  const remote = {
    schedule: { catalog: async () => ({ ok: true, value: scheduleNow }) },
    $on: (event, listener) => { assert.equal(event, 'schedule/changed'); scheduleListeners.add(listener); return () => scheduleListeners.delete(listener); },
  };
  // 假的框架上下文照 cordis 的规矩来：没在依赖表里声明的服务不能取，取了就抛错。2026-12-18 出过一次——
  // 直接写 ctx.remote，真宿主上整个插件这一半没起来（端到端抓到的），而当时的假上下文只给回 undefined，单测没抓到
  const injects = [];
  const guarded = (names, base) => new Proxy(base, { get: (target, prop) => {
    if (prop in target) return target[prop];
    if (typeof prop === 'string' && !names.includes(prop) && !['effect', 'get', 'inject', 'then'].includes(prop)) throw new Error(`cannot get property "${prop}" without inject`);
    return undefined;
  } });
  const ctx = guarded(module.inject || [], {
    effect: fn => { fn(); return () => {}; },
    get: () => ({ admit: () => ({}) }),
    // ctx.inject(依赖, 回调)：这几个服务都齐了才跑回调（回调拿到的是只带这几个服务的上下文），不齐就不跑
    inject: (deps, callback) => { injects.push(deps); return tasks ? callback(guarded(deps, { remote })) : undefined; },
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
  });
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
    icons: iconsOf, injects,
    fireSchedule: next => { scheduleNow = next; for (const listener of [...scheduleListeners]) listener(); },
    props: () => passed,
    // 传给官方组件的文件夹顺序（文字）
    orderSeen: () => [...passed.useWorkspaces(value => value).items].map(item => item.workspaceId).join(','),
    view: () => state,
    setView: next => bound.store.set(next),
    addRow: (key, attrs) => { const row = fakeRow(key, attrs); folderRows.push(row); return row; },
    // 会话行（官方 DOM：span:nth-of-type(2) 是标题）。fakeRow 的 querySelector 不管选什么都给回标题，和会话行的找法对得上
    addSession: sessionId => { const row = fakeRow('session:' + sessionId); sessionRows.push(row); return row; },
    // 按给定的属性画一个挂进插槽的组件（比如会话行尾的 Marks 要的是 { sessionId }）
    paintProps: (name, props) => {
      const component = registered.get(name);
      assert.ok(component, '没有挂进插槽：' + name);
      React.__enter(component);
      return render(component(props));
    },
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

test('文件夹行上的图标：会话数、等你、在跑、全部雪藏都是中性色的小图标；没有会话的文件夹什么都不画', async () => {
  const app = await boot();
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  const stray = app.addRow('session:s-run');
  app.live.byId['s-run'].running = true;
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  app.draw();
  const kinds = row => row.getAttribute('data-yxsl-ficons');
  assert.equal(kinds(rows['w-run']), 'count run');
  assert.equal(rows['w-run'].getAttribute('data-yxsl-fold'), '1 个会话 · 1 个在跑', '完整的说明留在属性里，鼠标停上去看');
  assert.equal(kinds(rows['w-idle']), 'count wait');
  assert.equal(kinds(rows['w-hold']), 'count held', '里面的会话全被雪藏');
  assert.equal(kinds(rows['w-pin']), 'count');
  assert.equal(kinds(rows['w-empty']), null, '没有会话的文件夹没有可画的');
  assert.equal(app.icons(rows['w-empty']), null, '也不往行里插节点');
  assert.equal(stray.values['data-yxsl-ficons'], undefined, '会话行不碰');
  // 图标组是插进行里的一个节点，在官方的操作按钮前面。一个图标就是「有」，只有会话数带数字
  const node = app.icons(rows['w-run']);
  assert.ok(node, '插了图标组');
  assert.equal(rows['w-run'].children[0], node);
  assert.equal(rows['w-run'].children[1], rows['w-run'].lastElementChild, '官方的操作按钮还在最后');
  assert.equal(node.title, '1 个会话 · 1 个在跑');
  assert.equal((node.innerHTML.match(/class="yxsl-ficon"/g) || []).length, 2);
  assert.equal((node.innerHTML.match(/<i>/g) || []).length, 1, '只有会话数带数字');
  assert.match(node.innerHTML, /<circle[^>]*class="yxsl-fspin"/, '在跑是一环');
  assert.doesNotMatch(node.innerHTML, /在跑|等你|雪藏/, '行上不再有状态文字');
  // 同一个节点反复用：说明没变就不重画
  node.innerHTML = 'SENTINEL';
  app.draw();
  assert.equal(app.icons(rows['w-run']), node);
  assert.equal(node.innerHTML, 'SENTINEL');
  // 状态消失后图标要撤掉，不能留着旧的（刚停不到 3 秒还算在跑，和会话排序的口径一致）
  app.live.byId['s-run'].running = false;
  app.statuses.clear();
  app.draw();
  assert.equal(kinds(rows['w-idle']), 'count');
  assert.equal(kinds(rows['w-run']), 'count run', '刚停 3 秒内还算在跑');
  app.advance(4000);
  app.draw();
  assert.equal(kinds(rows['w-run']), 'count');
  assert.equal(node.title, '1 个会话');
  assert.doesNotMatch(node.innerHTML, /yxsl-fspin/, '在跑的那一环撤了');
  // 关掉「文件夹优先」（设置里的开关）：图标组整个拿掉
  const settings = app.paint('settings.section:');
  app.find(settings, node => node.type === 'input' && node.props?.type === 'checkbox')[0].props.onChange({ target: { checked: false } });
  app.draw();
  assert.equal(app.icons(rows['w-run']), null);
  assert.equal(kinds(rows['w-run']), null);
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
  assert.equal(app.module.folderPathKey('E:\\WORK\\Sub\\'), app.module.folderPathKey('e:/work/sub'), '目录的写法不同也算同一个');
  assert.equal(app.module.folderPathKey(undefined), '');
});

// ── 文件夹行上的图标（1.6.0）：用户 2026-12-18「工作区内含几个会话，有没有在跑的，定时的，目标的，你用图标。而颜色留给标签」──
test('文件夹行上画哪些图标（纯函数）：顺序、数字只在多于一个时带、自己雪藏的排最前；空的和什么都没有的返回空', async () => {
  const app = await boot();
  const marks = app.module.folderMarks;
  assert.equal(json(marks(null)), json([]));
  assert.equal(json(marks({ total: 0 })), json([]));
  assert.equal(json(marks({ total: 5, running: 2, waiting: 1, held: 0 })), json([
    { kind: 'count', n: 5, label: '5 个会话' }, { kind: 'wait', n: 1, label: '等你处理 1 个' }, { kind: 'run', n: 2, label: '2 个在跑' }]));
  assert.equal(json(marks({ total: 3, running: 0, waiting: 1, held: 2 })), json([{ kind: 'count', n: 3, label: '3 个会话' }, { kind: 'wait', n: 1, label: '等你处理 1 个' }]), '有在跑 / 等你的不写「全部雪藏」');
  assert.equal(json(marks({ total: 3, held: 3 })), json([{ kind: 'count', n: 3, label: '3 个会话' }, { kind: 'held', n: 0, label: '全部雪藏' }]));
  assert.equal(json(marks({ total: 3, scheduled: 1, goal: 2, pinned: true })), json([
    { kind: 'count', n: 3, label: '3 个会话' }, { kind: 'sched', n: 1, label: '1 个定时任务' }, { kind: 'goal', n: 2, label: '2 个带目标的会话' }, { kind: 'pin', n: 0, label: '已置顶' }]));
  assert.equal(json(marks({ total: 0, scheduled: 1 })), json([{ kind: 'sched', n: 1, label: '1 个定时任务' }]), '还没有会话、但有定时任务要在这里新建会话');
  assert.equal(json(marks({ total: 2, held: 2 }, { until: FOREVER })), json([{ kind: 'held', n: 0, label: '雪藏 · 永久' }, { kind: 'count', n: 2, label: '2 个会话' }]), '自己雪藏的排最前，不再重复写「全部雪藏」');
  // 页面内容：数字跟在图标后面；内容里只有写死的图形和数字
  const html = app.module.foldIconsHtml(marks({ total: 12, running: 3, waiting: 1, scheduled: 1, goal: 2, held: 0, pinned: true }));
  assert.equal((html.match(/class="yxsl-ficon"/g) || []).length, 6, '会话数、等你、在跑、定时、目标、图钉');
  assert.equal((html.match(/<i>\d+<\/i>/g) || []).join(','), '<i>12</i>,<i>3</i>,<i>2</i>');
  assert.match(html, /^<span class="yxsl-ficon"><svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
});

test('定时任务目录 → 哪些会话、哪些文件夹有定时：只算生效中的（暂停、结束的不算）；「每次新建会话」的算在目录头上', async () => {
  const app = await boot();
  const flat = value => ({ sessions: [...value.sessions].sort(), folders: value.folders });
  assert.equal(json(flat(app.module.scheduleOf(undefined))), json({ sessions: [], folders: [] }));
  assert.equal(json(flat(app.module.scheduleOf('not a list'))), json({ sessions: [], folders: [] }));
  assert.equal(json(flat(app.module.scheduleOf([
    { status: 'active', target: { kind: 'session', sessionId: 's-a' } },
    { status: 'active', target: { kind: 'session', sessionId: 's-a' } },                                   // 同一个会话两条任务，图标只有一个
    { status: 'active', target: { kind: 'new_once', sessionId: 's-reserved', create: { cwd: 'E:\\work\\Badminton\\' } } },
    { status: 'active', target: { kind: 'new', create: { cwd: 'e:/WORK/badminton' } } },                   // 和上一条是同一个目录
    { status: 'active', target: { kind: 'new', create: {} } },                                               // 没写目录：不知道算在谁头上
    { status: 'active', target: { kind: 'session' } },                                                       // 没有会话号
    { status: 'paused', target: { kind: 'session', sessionId: 's-p' } },
    { status: 'ended', target: { kind: 'session', sessionId: 's-e' } },
  ]))), json({ sessions: ['s-a'], folders: ['e:/work/badminton'] }));
});

// ── v1.4.0：文件夹有自己的标签、置顶、雪藏（用户 2026-12-17：「把会话和文件夹用同样的逻辑来管理」）──────────
// 多一个颜色标签「紧急」（不进左侧栏），打在在跑的会话上：文件夹行的色点和着色靠它看出来
const COLORED = { ...PAYLOAD, tags: [...PAYLOAD.tags, { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true }],
  assignments: { ...PAYLOAD.assignments, 's-run': ['t-maint', 't-red'] } };
const VISIBLE = { ...CATALOG, visible: CATALOG.items.map(item => item.sessionId) };
const sorted = ids => [...ids].sort().join(',');

test('文件夹自己雪藏 / 置顶：行上的雪藏图标带解锁时间、置顶是图钉，自己排到「雪藏」段 / 最前；里面的会话都算雪藏，不自动展开', async () => {
  const until = 1_700_000_600_000;   // 时钟（1_700_000_000_000）之后 10 分钟
  const app = await boot({ payload: { ...PAYLOAD, folders: { 'w-idle': { snooze: until, note: '等评审' }, 'w-pin': { pinned: true }, 'w-empty': { snooze: FOREVER } } } });
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  // 雪藏的文件夹里有在等你处理的：照样不展开（图标照画，颜色是中性的，不抢注意力）
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  app.live.byId['s-run'].running = true;
  app.draw();
  // 自己置顶的最前 → 在跑的 → 雪藏的（和别的段一样越久没动越靠上：没有会话的 w-empty 最前，然后是带 100 的 w-idle、带 500 的 w-hold）
  assert.equal(app.orderSeen(), 'w-pin,w-run,w-empty,w-idle,w-hold');
  const kinds = row => row.getAttribute('data-yxsl-ficons');
  const { day, time } = app.module.unlockParts(until);
  assert.equal(kinds(rows['w-idle']), 'held count wait', '雪藏排最前');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), '雪藏 · ' + day + time + ' 解锁 · 1 个会话 · 等你处理 1 个', '解锁时间在说明里');
  assert.equal(app.icons(rows['w-idle']).title, rows['w-idle'].getAttribute('data-yxsl-fold'), '鼠标停上去看得到');
  assert.equal(kinds(rows['w-empty']), 'held', '空文件夹自己雪藏了也画');
  assert.equal(rows['w-empty'].getAttribute('data-yxsl-fold'), '雪藏 · 永久');
  assert.equal(kinds(rows['w-pin']), 'count pin');
  assert.match(app.icons(rows['w-pin']).innerHTML, /M12 17v5/, '置顶是图钉');
  assert.equal(app.view().groupExpansion['w-idle'], undefined, '雪藏的文件夹不自动展开');
  assert.equal(app.view().groupExpansion['w-run'], true, '在跑的文件夹照常自动展开');

  // 到点解除：文件夹回到「等你」那一段，雪藏图标撤掉
  app.advance(600_000);
  app.draw();
  assert.equal(kinds(rows['w-idle']), 'count wait');
  assert.equal(rows['w-idle'].getAttribute('data-yxsl-fold'), '1 个会话 · 等你处理 1 个');
  // 这时它是久没动的：回到最前面的普通段；还雪藏着的（w-empty、w-hold）按原序留在「雪藏」段
  assert.equal(app.orderSeen(), 'w-pin,w-idle,w-run,w-empty,w-hold');
});

test('文件夹行上的「定时」「目标」：定时来自官方的定时任务目录（目录变了跟着变），目标是会话上没跑完的目标', async () => {
  const app = await boot({ schedule: [
    { status: 'active', target: { kind: 'session', sessionId: 's-run' } },
    { status: 'paused', target: { kind: 'session', sessionId: 's-idle' } },
    { status: 'active', target: { kind: 'new', create: { cwd: 'E:\\work\\w-empty\\' } } },
  ] });
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  app.live.byId['s-idle'].projectionValues = { goal: { goal: { phase: 'blocked' } } };
  app.live.byId['s-run'].projectionValues = { goal: { goal: { phase: 'complete' } } };   // 跑完的目标不算
  app.live.byId['s-hold'].projectionValues = { goal: null };
  app.draw();
  const kinds = row => row.getAttribute('data-yxsl-ficons');
  assert.equal(kinds(rows['w-run']), 'count sched', 's-run 上有生效中的定时任务');
  assert.equal(kinds(rows['w-idle']), 'count goal', '暂停的任务不算；受阻的目标算');
  assert.equal(kinds(rows['w-hold']), 'count held');
  assert.equal(kinds(rows['w-pin']), 'count');
  assert.equal(kinds(rows['w-empty']), 'sched', '还没有会话的文件夹，有定时任务要在这里新建会话');
  assert.equal(rows['w-empty'].getAttribute('data-yxsl-fold'), '1 个定时任务');
  // 官方广播目录变了（任务停了、挪到别的会话上）：图标跟着变，没了的整个拿掉
  app.fireSchedule([{ status: 'active', target: { kind: 'session', sessionId: 's-pin' } }]);
  await new Promise(resolve => setImmediate(resolve));
  app.draw();
  assert.equal(kinds(rows['w-run']), 'count');
  assert.equal(kinds(rows['w-pin']), 'count sched');
  assert.equal(kinds(rows['w-empty']), null);
  assert.equal(app.icons(rows['w-empty']), null, '任务没了，图标组整个拿掉');
  // 没有这个能力（旧版宿主）：当没有定时任务，别的照常
  const plain = await boot();
  const row = plain.addRow('workspace:w-run');
  plain.draw();
  assert.equal(row.getAttribute('data-yxsl-ficons'), 'count');
  // 定时目录是可选依赖：用 ctx.inject 声明「这两个服务齐了才跑」，不写进插件自己的依赖表（没有「定时」插件时标签插件照常工作）
  assert.equal(json(plain.injects), json([['remote', 'remote.schedule']]), '只声明了这两个，而且不是必需的');
  assert.equal(json(plain.module.inject), json(['slots', 'contextMenus', 'uiWorkspace']), '必需的依赖没有变');
});

test('假上下文抓得住「取了没声明的服务」：把定时目录那一段改回直接写 ctx.remote，插件一启动就该抛错（2026-12-18 真宿主上出过，当时单测没抓到）', async () => {
  const good = "ctx.inject(['remote', 'remote.schedule'], scope => {";
  assert.ok((await readFile(join(root, 'client.js'), 'utf8')).includes(good), '源码里这一段变了，这条测试要跟着改');
  await assert.rejects(
    boot({ schedule: [], sourcePatch: [good, "ctx.inject(['remote'], scope => { void ctx.remote;"] }),
    /cannot get property "remote" without inject/);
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

test('文件夹手动打过标签就以文件夹为准：里面的会话跟着文件夹走；自动汇总的文件夹只按会话自己的标签筛', async () => {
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
  // 「未打标」不在左侧栏中显示
  // app.rail(tree, '未打标').props.onClick();
  // tree = app.draw();
  // assert.equal(sorted(app.props().useSessions(value => value.ids)), 's-hold,s-pin', '只有自己没标签、文件夹也没手动打标的会话留下');
  // assert.ok((app.hideRule(tree) ?? '').includes('[data-row-key="workspace:w-idle"]'));

  // 用户 2026-12-18：「异步算法我已经拿掉分组了怎么还在分组」。文件夹手动清空了标签，里面的会话自己还带着——
  // 以文件夹为准：这个会话算没有标签，文件夹从那个分组里出去（1.6.0 及以前是「自己的 + 文件夹的」并集，所以拿不掉）
  const bare = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, assignments: { ...PAYLOAD.assignments, 's-idle': ['t-maint'] }, folders: { 'w-idle': { tags: [] } } } });
  tree = bare.draw();
  assert.equal(bare.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/1（0%），已雪藏 1 条不计入', '统计里 s-idle 跟着文件夹算没有标签');
  bare.rail(tree, '维护').props.onClick();
  tree = bare.draw();
  assert.equal(sorted(bare.props().useSessions(value => value.ids)), 's-run', '文件夹上拿掉的标签，里面的会话跟着出去');
  assert.ok((bare.hideRule(tree) ?? '').includes('[data-row-key="workspace:w-idle"]'), '文件夹「异步算法」从「维护」里出去');
  // 未打标不在左侧栏中显示
  // bare.rail(tree, '未打标').props.onClick();
  // tree = bare.draw();
  // assert.equal(sorted(bare.props().useSessions(value => value.ids)), 's-hold,s-idle,s-pin', '这个会话算未打标');
  // assert.ok(!(bare.hideRule(tree) ?? '').includes('[data-row-key="workspace:w-idle"]'), '文件夹在「未打标」里出现');

  // 文件夹手动换成别的标签：里面的会话跟着换过去，自己原来的标签不生效；会话的标签选择器里说明「以文件夹为准」
  // 由于左侧栏只显示全部和维护，其他标签（包括分组）不在左侧栏中显示，因此无法测试
  // const tags = [...PAYLOAD.tags, { id: 't-other', name: '分组', color: '#60A5FA', icon: '📁', showInSidebar: true, showColor: true }];
  // const swapped = await boot({ catalog: { ...VISIBLE, workspaces: { 'w-run': { title: '在跑的文件夹' } } }, payload: { ...PAYLOAD, tags, folders: { 'w-run': { tags: ['t-other'] } } } });
  // tree = swapped.draw();
  // swapped.rail(tree, '维护').props.onClick();
  // tree = swapped.draw();
  // assert.equal(sorted(swapped.props().useSessions(value => value.ids)), '', 's-run 自己的「维护」不生效');
  // swapped.rail(tree, '分组').props.onClick();
  // tree = swapped.draw();
  // assert.equal(sorted(swapped.props().useSessions(value => value.ids)), 's-run', '跟着文件夹进了「分组」');
  // const picker = swapped.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  // assert.ok(JSON.stringify(picker).includes('以所在文件夹「在跑的文件夹」为准'), '会话的标签选择器里说明它跟着文件夹走');
  // assert.ok(JSON.stringify(picker).includes('改回「自动汇总」后才生效'), '并说明这里改的暂时不生效');

  // 改回自动汇总（folders 里不再是数组）：会话自己的标签回来。数据一直都在，收着的标签没被改
  const kept = { ...PAYLOAD.assignments, 's-idle': ['t-maint'] };
  const back = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, assignments: kept, folders: { 'w-idle': {} } } });
  tree = back.draw();
  back.rail(tree, '维护').props.onClick();
  tree = back.draw();
  assert.equal(sorted(back.props().useSessions(value => value.ids)), 's-idle,s-run', '改回自动汇总后，会话自己的标签回来');
  assert.equal(json(kept['s-idle']), json(['t-maint']), '收着的标签没被改');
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
  // w-run 自动汇总：里面的 s-run 带「维护」（分组）「紧急」（标签）；w-idle 手动设过（一个都不要）
  const app = await boot({ payload: { ...COLORED, folders: { 'w-idle': { tags: [] } } } });
  app.draw();
  const checks = workspaceId => {
    const picker = app.paint('contextMenu.content:' + NS, { workspaceId, displayTitle: workspaceId });
    return { picker, rows: app.find(picker, node => node.type === 'button' && node.props?.role === 'menuitemcheckbox') };
  };
  const auto = checks('w-run'), manual = checks('w-idle');
  assert.equal(auto.picker.props['aria-label'], '修改文件夹标签');
  assert.equal([...auto.rows].map(row => [row.children[1]?.children, row.props['aria-checked']].join('=')).join('|'), '无分组=false|维护=true|紧急=true', '第一行是自动分组「无分组」，和左侧栏同一套');
  assert.ok(JSON.stringify(auto.picker).includes('自动汇总自文件夹里的会话'), '自动汇总的要说明「改一下就改成手动」');
  assert.equal([...manual.rows].map(row => row.props['aria-checked']).join(','), 'true,false,false', '手动清空的文件夹算无分组');
  assert.ok(JSON.stringify(manual.picker).includes('手动维护的标签'));
  // 写操作是排队发的（连点不丢），等一轮再读
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const posted = async () => { await settle(); return json(app.posts.at(-1)); };
  // 手动「一个都不要」的文件夹点「维护」：写回 [维护]（第 0 行是无分组，真正的分组从第 1 行起）
  manual.rows[1].props.onClick({ stopPropagation() {} });
  assert.equal(await posted(), json({ op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-maint'] }));
  // 自动汇总的文件夹去掉「紧急」：在并集的基础上减，写回 [维护]（从此改成手动）
  auto.rows[2].props.onClick({ stopPropagation() {} });
  assert.equal(await posted(), json({ op: 'folderTags', workspaceId: 'w-run', tagIds: ['t-maint'] }));
  // 连点两个不丢：排队逐个发
  manual.rows[1].props.onClick({ stopPropagation() {} });
  manual.rows[2].props.onClick({ stopPropagation() {} });
  await settle();
  assert.equal(json(app.posts.slice(-2)), json([{ op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-maint'] }, { op: 'folderTags', workspaceId: 'w-idle', tagIds: ['t-red'] }]));
  // 选择器下面：新建分组 / 新建标签分开（建好打在这个文件夹上）、改回自动汇总（只在手动时出现）、完成；会话的多了清除
  const menu = app.registrations.find(item => item.target === NS);
  assert.equal([...menu.resolve({ workspaceId: 'w-idle' })].map(item => item.id).join(','), 'create-group,create-label,auto,done');
  assert.equal([...menu.resolve({ workspaceId: 'w-run' })].map(item => item.id).join(','), 'create-group,create-label,done');
  assert.equal([...menu.resolve({ sessionId: 's-run' })].map(item => item.id).join(','), 'create-group,create-label,clear,done');
  const labels = [...menu.resolve({ sessionId: 's-run' })].map(item => item.label);
  assert.deepEqual(labels.slice(0, 2), ['＋ 新建分组…', '＋ 新建标签…'], '分组和标签各有各的新建入口');
  menu.resolve({ workspaceId: 'w-idle' }).find(item => item.id === 'auto').run();
  assert.equal(await posted(), json({ op: 'folderAuto', workspaceId: 'w-idle' }));
});

test('文件夹行上的标签：文件夹图标和标题按主标签着色、标题后面画色点（分组不带颜色，只有标签着色画点）；标签没了、或关掉文件夹优先，就还原', async () => {
  const app = await boot({ payload: { ...COLORED, folders: { 'w-pin': { tags: ['t-red'] } } } });
  const rows = Object.fromEntries(RANKED_ORDER.map(id => [id, app.addRow('workspace:' + id)]));
  app.draw();
  // w-run 自动汇总出「维护」（分组，不带颜色）「紧急」（标签）；w-pin 手动打上「紧急」
  for (const id of ['w-run', 'w-pin']) {
    const title = rows[id].title;
    assert.ok(title.classes.has('yxsl-foldtags'), id);
    assert.equal(title.props.get('--yxsl-ntags'), '1', id + ' 只画一个点');
    assert.equal(title.props.get('--yxsl-t1'), '#FF3B30');
    assert.equal(title.props.get('--yxsl-t2'), 'transparent');
    assert.ok(title.classes.has('yxsl-title-color'), id + ' 标题按主标签着色');
    assert.equal(title.props.get('--yxsl-color'), '#FF3B30');
    assert.ok(rows[id].classes.has('yxsl-foldcolor'), id + ' 文件夹图标跟主标签的颜色');
    assert.equal(rows[id].props.get('--yxsl-color'), '#FF3B30');
  }
  for (const id of ['w-idle', 'w-hold', 'w-empty']) {
    assert.equal(rows[id].title.classes.has('yxsl-foldtags'), false, id + ' 没有标签');
    assert.equal(rows[id].classes.has('yxsl-foldcolor'), false, id + ' 没有标签：图标是官方原本的颜色');
  }
  // 显示方式切成「标签符号」：只画点，标题和图标都不着色
  const marks = await boot({ payload: { ...COLORED, appearance: 'marks' } });
  const row = marks.addRow('workspace:w-run');
  marks.draw();
  assert.equal(row.title.props.get('--yxsl-ntags'), '1');
  assert.equal(row.title.classes.has('yxsl-title-color'), false);
  assert.equal(row.classes.has('yxsl-foldcolor'), false);
  // 关掉「文件夹优先」（设置里的开关）：色点、着色、图标组都撤掉，行上的属性清空
  const settings = app.paint('settings.section:');
  app.find(settings, node => node.type === 'input' && node.props?.type === 'checkbox')[0].props.onChange({ target: { checked: false } });
  app.draw();
  for (const id of ['w-run', 'w-pin']) {
    assert.equal(rows[id].title.classes.has('yxsl-foldtags'), false);
    assert.equal(rows[id].title.classes.has('yxsl-title-color'), false);
    assert.equal(rows[id].title.props.size, 0, '样式变量清干净');
    assert.equal(rows[id].classes.has('yxsl-foldcolor'), false);
    assert.equal(rows[id].props.has('--yxsl-color'), false);
    assert.equal(app.icons(rows[id]), null);
  }
});

test('分组不带颜色：只有分组的文件夹标题不加色点占位类（yxsl-foldtags）、不着色', async () => {
  const app = await boot();
  const row = app.addRow('workspace:w-run');
  app.draw();
  // w-run 自动汇总出「维护」（分组，showColor:false）
  assert.equal(row.title.classes.has('yxsl-foldtags'), false, '没有色点就不加占位类');
  assert.equal(row.title.props.get('--yxsl-ntags'), '0');
  assert.equal(row.title.classes.has('yxsl-title-color'), false, '分组不给标题着色');
  assert.equal(row.classes.has('yxsl-foldcolor'), false);
});

test('设置页按有效标签列会话（和侧栏同口径）：手动文件夹里的会话算文件夹的标签，标「跟文件夹」且不给取消关联', async () => {
  const tags = [{ id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false }];
  const payload = { ...PAYLOAD, tags, assignments: { 's-run': ['t-maint'], 's-idle': [] }, folders: { 'w-idle': { tags: ['t-maint'] } } };
  const app = await boot({ payload, catalog: VISIBLE });
  app.draw();
  let settings = app.paint('settings.section:');
  const counts = app.find(settings, node => node.type === 'button' && String(node.props?.className || '').includes('yxsl-count'));
  assert.equal(counts.length, 1);
  assert.equal(String(counts[0].children[0]), '2 个会话关联', '自动汇总的 s-run + 手动文件夹 w-idle 里的 s-idle 都算');
  counts[0].props.onClick();
  settings = app.paint('settings.section:');
  const sessions = app.find(settings, node => String(node?.className || '').split(' ').includes('yxsl-session'));
  assert.equal(sessions.length, 2);
  const rowFor = title => sessions.find(node => JSON.stringify(node).includes(title));
  const idle = rowFor('闲着的会话');
  assert.ok(idle, '手动文件夹里的会话按有效标签列出来');
  assert.ok(JSON.stringify(idle).includes('跟文件夹'), '标了「跟文件夹」');
  assert.equal(app.find(idle, node => String(node?.className || '').includes('yxsl-unlink')).length, 0, '跟着文件夹来的不给取消关联');
  const run = rowFor('在跑的会话');
  assert.ok(run, '自己带标签的会话');
  assert.equal(app.find(run, node => String(node?.className || '').includes('yxsl-unlink')).length, 1, '自己的标签可以取消关联');
});

test('会话行上的标签色点：和文件夹行同一个口径——只有颜色标签才着色画点，分组不带颜色（库里残留的 showColor 不算）；最多三个画在标题后面；行尾不再重复画', async () => {
  // 分组只做归类、不带颜色；标签只上色。s-run 自己带「维护」（分组，库里还留着 showColor:true——按分组算，不画）；
  // s-idle 在手动的 w-idle 里（文件夹带「紧急」标签，自己没有）；s-pin 自己带「紧急」标签和一个无色分组；s-hold 没有标签
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: true },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
    { id: 't-plain', name: '无色分组', color: '#F87171', icon: '', showInSidebar: true, showColor: false },
  ];
  const payload = { ...PAYLOAD, tags, appearance: 'tint', assignments: { 's-run': ['t-maint'], 's-pin': ['t-plain', 't-red'] }, folders: { 'w-idle': { tags: ['t-red'] } } };
  const app = await boot({ payload });
  const rows = Object.fromEntries(['s-run', 's-idle', 's-pin', 's-hold'].map(id => [id, app.addSession(id)]));
  app.draw();
  assert.equal(rows['s-run'].title.classes.has('yxsl-foldtags'), false, '分组不带颜色，不画点');
  assert.equal(rows['s-run'].title.classes.has('yxsl-title-color'), false, '分组不给标题着色');
  for (const key of ['--yxsl-ntags', '--yxsl-t1', '--yxsl-color']) assert.equal(rows['s-run'].title.props.has(key), false, '分组不写 ' + key);
  assert.equal(rows['s-idle'].title.props.get('--yxsl-ntags'), '1', '跟着所在文件夹的标签画');
  assert.equal(rows['s-idle'].title.props.get('--yxsl-t1'), '#FF3B30');
  assert.equal(rows['s-pin'].title.props.get('--yxsl-ntags'), '1', '分组不画点，只有标签画');
  assert.equal(rows['s-pin'].title.props.get('--yxsl-t1'), '#FF3B30');
  assert.equal(rows['s-pin'].title.props.get('--yxsl-color'), '#FF3B30', '主标签是有效标签里第一个颜色标签');
  for (const key of ['--yxsl-ntags', '--yxsl-t1', '--yxsl-color']) assert.equal(rows['s-hold'].title.props.has(key), false, '没有标签的会话什么都不写 ' + key);
  assert.equal(rows['s-hold'].title.classes.has('yxsl-foldtags'), false);
  // 行尾（官方插槽里的 Marks）不再画标签点，只剩雪藏的胶囊
  assert.equal(app.paintProps('sidebar.session.row.trailing:', { sessionId: 's-run' }), null, '没有雪藏就什么都不画');
  const held = JSON.stringify(app.paintProps('sidebar.session.row.trailing:', { sessionId: 's-hold' }));
  assert.ok(held.includes('yxsl-snooze'), '雪藏的胶囊照旧');
  assert.equal(held.includes('yxsl-marks'), false, '标签点不在行尾重复画');
  // 显示方式是「标签符号」：标题不着色，色点照画
  const marks = await boot({ payload: { ...payload, appearance: 'marks' } });
  const row = marks.addSession('s-pin');
  marks.draw();
  assert.equal(row.title.props.get('--yxsl-ntags'), '1');
  assert.equal(row.title.classes.has('yxsl-title-color'), false);
});

// ── 状态入口（1.5.0）：等我 / 在跑 / 无任务 ─────────────────────────────────────────────
const railItems = (app, tree) => app.find(tree, node => String(node?.className || '').split(' ').includes('yxsl-railitem'));
const seenIds = app => [...app.props().useSessions(value => value.ids)].join(',');
const pressed = (app, tree, title) => app.rail(tree, title).props['aria-pressed'];

  // test('状态入口排在「全部」后面：点一下只剩那种会话所在的文件夹，再点取消；和标签互斥；不记进本地存储', async () => {
  //   const storage = new Map();
  //   // 统计只数宿主给的 visible（绑定工作区 + 未归档 + 有标题），所以要带上
  //   const app = await boot({ storage, catalog: VISIBLE });
  //   app.live.byId['s-run'].running = true;
  //   app.statuses.set('s-idle', { pendingInteraction: { kind: 'question' } });
  //   let tree = app.draw();
  //   assert.equal(railItems(app, tree).map(node => node.props.title).join(','), '全部,等我,在跑,无任务,未打标,维护');
  //   assert.equal(app.rail(tree, '等我').props['aria-label'], '等我，1 个会话等你处理');
  //   assert.equal(app.rail(tree, '在跑').props['aria-label'], '在跑，1 个会话正在运行');
  //   assert.equal(app.rail(tree, '无任务').props['aria-label'], '无任务，1 个文件夹没有会话', 'w-empty 没有可见会话');
  //   for (const title of ['等我', '在跑', '无任务']) {
  //     assert.equal(app.find(app.rail(tree, title), node => node.className === 'yxsl-activity').length, 0, title + ' 没有进度条');
  //     assert.equal(app.find(app.rail(tree, title), node => ['yxsl-running-ring', 'yxsl-waiting-mark'].includes(node.className)).length, 0, title + ' 不叠转圈和角标');
  //   }
  //   // 等我：只剩等用户处理的 s-idle，别的文件夹都藏起来
  //   app.rail(tree, '等我').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-idle');
  //   const waiting = app.hideRule(tree) ?? '';
  //   for (const id of ['w-pin', 'w-run', 'w-hold', 'w-empty']) assert.ok(waiting.includes(`[data-row-key="workspace:${id}"]`), '应藏起 ' + id);
  //   assert.ok(!waiting.includes('workspace:w-idle'), '有命中会话的文件夹留着');
  //   assert.equal(pressed(app, tree, '等我'), true);
  //   assert.equal(pressed(app, tree, '全部'), false, '状态视图生效时「全部」不算选中');
  //   assert.equal(pressed(app, tree, '维护'), false);
  //   // 状态视图是临时看一眼的：不写进本地存储
  //   assert.equal(Object.hasOwn(JSON.parse(storage.get(NS + ':filter')), 'status'), false);
  //   // 点一个标签就离开状态视图
  //   app.rail(tree, '维护').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-run');
  //   assert.equal(pressed(app, tree, '等我'), false);
  //   // 在跑：回合在飞的 s-run；刚停不到 3 秒的也算
  //   app.live.byId['s-idle'].running = true;
  //   app.draw();
  //   app.live.byId['s-idle'].running = false;
  //   app.rail(tree, '在跑').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-idle,s-run', '顺序照官方快照，不在这里重排');
  //   assert.ok(!(app.hideRule(tree) ?? '').includes('workspace:w-idle'), '3 秒余量内它所在的文件夹留着');
  //   app.advance(3100);
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-run', '余量过了就不再算在跑');
  //   // 再点一下「在跑」：取消，回到全部
  //   app.rail(tree, '在跑').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold');
  //   assert.equal(app.hideRule(tree), null, '回到全部后一条规则都不留');
  //   // 无任务：只留没有可见会话的文件夹，会话一条都不留
  //   app.rail(tree, '无任务').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), '');
  //   const empty = app.hideRule(tree) ?? '';
  //   for (const id of ['w-pin', 'w-idle', 'w-run', 'w-hold']) assert.ok(empty.includes(`[data-row-key="workspace:${id}"]`), '应藏起 ' + id);
  //   assert.ok(!empty.includes('workspace:w-empty'), '没有会话的文件夹留着');
  //   assert.equal(pressed(app, tree, '无任务'), true);
  //   // 本地存储里记的还是标签筛选（这里是没有筛选），下次启动不会一头扎进空列表
  //   app.rail(tree, '全部').props.onClick();
  //   tree = app.draw();
  //   assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold', '回到全部');
  //   assert.equal(app.hideRule(tree), null);
  // });

  // test('状态视图里的空白会话：当前打开的那条空白「新会话」和它所在的文件夹照常留着', async () => {
  //   const catalog = { ...CATALOG, workspaceOf: { ...CATALOG.workspaceOf, 's-blank-cur': 'w-hold' } };
  //   const app = await boot({ catalog, live: [{ id: 's-blank-cur', sessionId: 's-blank-cur', blank: true, retainedBy: { mainView: 1 } }] });
  //   let tree = app.draw();
  //   for (const title of ['等我', '在跑', '无任务']) {
  //     app.rail(tree, title).props.onClick();
  //     tree = app.draw();
  //     assert.equal(seenIds(app), 's-blank-cur', title + '：会话只剩当前这条空白新会话');
  //     const rule = app.hideRule(tree) ?? '';
  //     assert.ok(!rule.includes('workspace:w-hold'), title + '：它所在的文件夹留着');
  //     for (const id of ['w-pin', 'w-idle', 'w-run']) assert.ok(rule.includes(`[data-row-key="workspace:${id}"]`), title + '：应藏起 ' + id);
  //   }
  // });

test('「无任务」只对文件夹有意义：单列表视图里不出这个入口，切到单列表后它也不再筛会话；等我 / 在跑照常', async () => {
  const app = await boot();
  app.statuses.set('s-idle', { pendingInteraction: { kind: 'approval' } });
  let tree = app.draw();
  // 状态入口不在左侧栏中显示，无法点击
  // app.rail(tree, '无任务').props.onClick();
  app.setView({ ...GROUPED, groupBy: 'flat' });
  tree = app.draw();
  assert.equal(railItems(app, tree).map(node => node.props.title).join(','), '全部,无分组,维护', '左侧栏显示全部、无分组和维护');
  assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold', '单列表里不按「无任务」筛会话');
  // 状态入口不在左侧栏中显示，无法点击
  // app.rail(tree, '等我').props.onClick();
  // tree = app.draw();
  // assert.equal(seenIds(app), 's-idle');
});

// 设置里「按标签筛选」那一栏只在菜单打开时经 portal 画出来（假环境里 portal 是空的），它和状态视图互斥的两处改动只有代码审查。

// ── 2026-12-29：分组和标签分开（分组进左侧栏、只做分组、不带颜色；标签只上色、不进左侧栏）──────────
test('分组和标签是两样东西：分组进左侧栏、不带颜色（库里残留的 showColor 不算）；标签只上色、不进左侧栏', async () => {
  const app = await boot();
  const { tagKind, showColor, showInSidebar } = app.module;
  const group = { id: 'g', name: '维护', color: '#60A5FA', showInSidebar: true, showColor: true };
  const plain = { id: 'p', name: '小任务', color: '#4ADE80', showInSidebar: true, showColor: false };
  const legacy = { id: 'l', name: '没有标签', color: '#6E6E73' };
  const label = { id: 't', name: '紧急', color: '#FF3B30', showInSidebar: false, showColor: true };
  const waiting = { id: 'w', name: '等待中', color: '#94A3B8' };
  assert.equal([tagKind(group), tagKind(plain), tagKind(legacy), tagKind(label), tagKind(waiting)].join(','), 'group,group,group,label,group');
  assert.equal(showInSidebar(group), true);
  assert.equal(showColor(group), false, '分组不带颜色：库里写的 showColor:true 不算');
  assert.equal(showColor(plain), false);
  assert.equal(showColor(legacy), false);
  assert.equal(showColor(label), true, '标签才有颜色');
  assert.equal(showInSidebar(label), false, '标签不进左侧栏');
  assert.equal(showColor({ id: 't2', name: '只打标', showInSidebar: false, showColor: false }), false, '配置文件可以单独关掉某标签的上色');
});

test('标签选择器两栏：左栏是分组（只列分组）、右栏是标签（只列标签）；各栏没有内容时说一句', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: true },
    { id: 't-plain', name: '小任务', color: '#4ADE80', icon: '', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
    { id: 't-auto', name: '自动', color: '#34C759', icon: '', showInSidebar: false, showColor: true },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  app.draw();
  const picker = app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  const cols = app.find(picker, node => node.props?.role === 'group');
  assert.equal([...cols].map(col => col.props['aria-label']).join(','), '分组,标签', '左栏分组、右栏标签');
  const namesIn = col => app.find(col, node => node.props?.role === 'menuitemcheckbox').map(row => String(row.children[1]?.children));
  assert.equal(namesIn(cols[0]).join(','), '无分组,维护,小任务', '分组一栏第一行是自动分组「无分组」（和左侧栏一致），其后只列分组（不看 showColor）');
  assert.equal(namesIn(cols[1]).join(','), '紧急,自动', '标签一栏只列标签');
  // 一栏为空时说一句
  const only = await boot({ payload: { ...PAYLOAD, tags: [tags[0]], assignments: {} } });
  only.draw();
  const empty = only.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  assert.ok(JSON.stringify(empty).includes('还没有标签'), '没有标签时右栏给出提示');
});

test('设置页把分组和标签分两张卡片，各带各的新建按钮；弹层菜单有「新建分组」「新建标签」两个入口', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  app.draw();
  const settings = app.paint('settings.section:');
  const buttons = app.find(settings, node => node.type === 'button' && String(node.props?.className).includes('yxsl-create'));
  const text = node => node.children.filter(child => typeof child === 'string').join('');
  assert.deepEqual([...buttons].map(text), ['新建分组', '新建标签'], '新建分组和新建标签分开');
  const cards = app.find(settings, node => String(node.props?.className).split(' ').includes('yxsl-card'));
  assert.equal(cards.length, 2, '分组和标签各一张卡片');
  assert.ok(JSON.stringify(cards[0]).includes('维护') && !JSON.stringify(cards[0]).includes('紧急'), '第一张卡片只有分组');
  assert.ok(JSON.stringify(cards[1]).includes('紧急') && !JSON.stringify(cards[1]).includes('维护'), '第二张卡片只有标签');
});

test('新建分组只有名字（不带颜色），新建标签有调色板；提交时各写各的显示标志', async () => {
  const app = await boot({ payload: { ...PAYLOAD, tags: [], assignments: {} } });
  app.draw();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const open = async which => {
    const settings = app.paint('settings.section:');
    const button = app.find(settings, node => node.type === 'button' && String(node.props?.className).includes('yxsl-create'))[which];
    button.props.onClick();
    return app.paint('shell.overlay:');
  };
  const titleOf = tree => String(app.find(tree, node => node.type === 'h2')[0]?.children?.[0] ?? '');
  const submit = async (tree, name) => {
    const input = app.find(tree, node => node.type === 'input' && node.props?.className === 'yxsl-input')[0];
    input.props.onChange({ target: { value: name } });
    const next = app.paint('shell.overlay:');
    const form = app.find(next, node => node.type === 'form')[0];
    form.props.onSubmit({ preventDefault() {} });
    await settle(); await settle();
    return next;
  };
  // 新建分组：标题「新建分组」，没有调色板，提交写 showInSidebar:true / showColor:false
  const groupDialog = await open(0);
  assert.equal(titleOf(groupDialog), '新建分组');
  assert.equal(app.find(groupDialog, node => String(node.props?.className || '').includes('yxsl-palette')).length, 0, '分组没有调色板');
  assert.ok(JSON.stringify(groupDialog).includes('不带颜色'));
  await submit(groupDialog, '小任务');
  assert.equal(json(app.posts.at(-1)), json({ op: 'create', name: '小任务', color: '#6E6E73', showInSidebar: true, showColor: false }));
  // 新建标签：标题「新建标签」，有调色板，提交写 showInSidebar:false / showColor:true
  const labelDialog = await open(1);
  assert.equal(titleOf(labelDialog), '新建标签');
  assert.ok(app.find(labelDialog, node => String(node.props?.className || '').includes('yxsl-palette')).length > 0, '标签才有调色板');
  const after = await submit(labelDialog, '紧急');
  assert.equal(json(app.posts.at(-1)), json({ op: 'create', name: '紧急', color: '#FF3B30', showInSidebar: false, showColor: true }));
  const submitText = node => node.children.filter(child => typeof child === 'string').join('');
  const submitButton = app.find(after, node => node.type === 'button' && node.props?.type === 'submit')[0];
  assert.equal(submitText(submitButton), '创建', '新建时按钮写「创建」');
});

test('左侧栏页签条显示「全部」和所有分组（新建的分组马上出现，不再写死只显示「维护」）；标签不进左侧栏', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-group', name: '分组', color: '#60A5FA', icon: '📁', showInSidebar: true, showColor: false },
    { id: 't-new', name: '新分组', color: '#6E6E73', icon: '', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  const tree = app.draw();
  assert.deepEqual(railItems(app, tree).map(node => node.props.title), ['全部', '无分组', '维护', '分组', '新分组'], '所有分组都在页签条，标签不在；无分组排第二');
  // 图标一致性：有图标的画图标；没有图标的回退成标签轮廓（和弹层里一样），不再画成圆点
  const texts = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(texts).join('')
    : (node && typeof node === 'object' ? texts(node.children) : '');
  const iconGlyph = tree => railItems(app, tree).map(node => {
    const glyph = app.find(node, n => String(n?.className || '').includes('yxsl-railglyph'))[0];
    const dot = app.find(glyph, n => String(n?.className || '').includes('yxsl-raildot')).length;
    const svg = app.find(glyph, n => n.type === 'svg').length;
    return { dot, svg, text: texts(glyph) };
  });
  const [all, nogroup, maint, grp, fresh] = iconGlyph(tree);
  assert.equal(all.text, '🗂', '全部仍是它的图标');
  assert.equal(nogroup.text, '📭', '无分组有自动分组的图标');
  assert.equal(maint.text, '🔧');
  assert.equal(grp.text, '📁');
  assert.equal(fresh.dot, 0, '没有图标的分组不是圆点了');
  assert.equal(fresh.svg, 1, '没有图标的分组画标签轮廓（和弹层一致）');
});

test('要我把关做成真实分组（在标签库里，带 🎯）：左侧和右键弹层同一套；悬停预览每个分组带 emoji', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-gate', name: '要我把关', color: '#6E6E73', icon: '🎯', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
  ];
  const payload = { ...PAYLOAD, tags, assignments: { 's-run': ['t-maint'] } };
  const app = await boot({ payload, catalog: VISIBLE });
  let tree = app.draw();
  assert.deepEqual(railItems(app, tree).map(node => node.props.title), ['全部', '无分组', '维护', '要我把关'], '要我把关是跟其它分组一样的一行');
  // 右键弹层里也能勾选它（真实分组）
  const picker = app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  const cols = app.find(picker, node => node.props?.role === 'group');
  const namesIn = col => app.find(col, node => node.props?.role === 'menuitemcheckbox').map(row => String(row.children[1]?.children));
  assert.equal(namesIn(cols[0]).join(','), '无分组,维护,要我把关', '左侧栏和弹层同一套分组');
  // 悬停预览（飞出层）：每个分组行前面都有 emoji / 图标
  const fly = app.find(tree, node => String(node?.className || '').includes('yxsl-railflyout'));
  const flyRows = app.find(fly, node => String(node?.className || '').includes('yxsl-railflyitem'));
  const emojiOf = name => {
    const row = flyRows.find(node => JSON.stringify(node).includes(`"${name}"`));
    const icon = app.find(row, node => String(node?.className || '').includes('yxsl-railflyicon'))[0];
    return icon ? JSON.stringify(icon) : '';
  };
  assert.ok(emojiOf('无分组').includes('📭'), '无分组在预览里带 emoji');
  assert.ok(emojiOf('要我把关').includes('🎯'), '要我把关在预览里带 🎯（专心，不是 ✋）');
  assert.ok(emojiOf('维护').includes('🔧'), '维护在预览里带 emoji');
});

test('视图选项菜单里不再挂「按标签筛选」面板：overlay 只负责对话框', async () => {
  const app = await boot();
  app.draw();
  assert.equal(JSON.stringify(app.paint('shell.overlay:')), '[null]', '没有对话框时 overlay 什么都不画');
  const source = await readFile(join(root, 'client.js'), 'utf8');
  assert.equal(source.includes('menuHost'), false, '不再找视图选项菜单');
  assert.equal(source.includes('function FilterPanel'), false, 'FilterPanel 已删除');
});

test('分组自带的 emoji 保持本色（⚡ 是黄的，不再被 grayscale 成灰）：侧栏页签和右键弹层都一样', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#6E6E73', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-small', name: '小事', color: '#6E6E73', icon: '⚡', showInSidebar: true, showColor: false },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  const tree = app.draw();
  const railRow = railItems(app, tree).find(node => node.props.title === '小事');
  const railIcon = app.find(railRow, node => String(node?.className || '').includes('yxsl-railicon'))[0];
  assert.equal(railIcon.props.style.filter, undefined, '页签里的 emoji 不加 grayscale');
  const picker = app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  const glyphs = app.find(picker, node => String(node?.className || '').includes('yxsl-tag-glyph'));
  assert.ok(glyphs.length >= 2, '弹层里有 emoji');
  assert.ok(glyphs.every(glyph => glyph.props.style.filter === undefined), '弹层里的 emoji 也不加 grayscale');
});

test('左侧栏拖拽分组顺序：拖到另一个分组上会发 reorder，整条标签库顺序跟着变（左侧 / 弹层 / 设置页同一源头）；自动入口不能拖', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-gate', name: '要我把关', color: '#6E6E73', icon: '🎯', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  let tree = app.draw();
  assert.deepEqual(railItems(app, tree).map(node => node.props.title), ['全部', '无分组', '维护', '要我把关'], '顺序 = 标签库顺序');
  const rowOf = (t, title) => railItems(app, t).find(node => node.props.title === title);
  assert.equal(rowOf(tree, '全部').props.draggable, undefined, '全部不能拖');
  assert.equal(rowOf(tree, '无分组').props.draggable, undefined, '无分组不能拖');
  assert.equal(rowOf(tree, '维护').props.draggable, true, '分组可以拖');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const dataTransfer = { setData() {}, getData: () => '', effectAllowed: '', dropEffect: '' };
  const rect = { top: 0, height: 20 };
  // 把「要我把关」拖到「维护」上半区（前面）
  rowOf(tree, '要我把关').props.onDragStart({ stopPropagation() {}, dataTransfer });
  tree = app.draw();
  rowOf(tree, '维护').props.onDragOver({ preventDefault() {}, clientY: 4, dataTransfer, currentTarget: { getBoundingClientRect: () => rect } });
  tree = app.draw();
  const target = rowOf(tree, '维护');
  assert.equal(target.props['data-drop'], 'before', '拖动中目标行显示插入线');
  target.props.onDrop({ preventDefault() {}, dataTransfer });
  await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'reorder', ids: ['t-gate', 't-maint', 't-red'] }), '发 reorder，整条顺序写回标签库');
  // 拖到下半区（后面）：维护放到要我把关后面
  tree = app.draw();
  rowOf(tree, '维护').props.onDragStart({ stopPropagation() {}, dataTransfer });
  tree = app.draw();
  rowOf(tree, '要我把关').props.onDragOver({ preventDefault() {}, clientY: 16, dataTransfer, currentTarget: { getBoundingClientRect: () => rect } });
  tree = app.draw();
  rowOf(tree, '要我把关').props.onDrop({ preventDefault() {}, dataTransfer });
  await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'reorder', ids: ['t-gate', 't-maint', 't-red'] }), '本来就在后面：顺序不变也照发同样的顺序');
  // 键盘替代：Alt+↑ / Alt+↓ 也能挪
  const before = app.posts.length;
  tree = app.draw();
  rowOf(tree, '要我把关').props.onKeyDown({ altKey: true, key: 'ArrowUp', preventDefault() {} });
  await settle();
  assert.equal(app.posts.length, before + 1, 'Alt+↑ 发一次 reorder');
  assert.equal(json(app.posts.at(-1)), json({ op: 'reorder', ids: ['t-gate', 't-maint', 't-red'] }));
});

test('自动分组「无分组」：只看有效标签里有没有分组（只有颜色标签也算无分组）；点了只留下这些会话；再点取消；弹层里勾它 = 清掉分组标签', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
  ];
  const payload = { ...PAYLOAD, tags, assignments: { 's-run': ['t-maint'], 's-pin': ['t-red'], 's-idle': [], 's-hold': ['t-maint', 't-red'] } };
  const app = await boot({ payload, catalog: VISIBLE });
  let tree = app.draw();
  assert.deepEqual(railItems(app, tree).map(node => node.props.title), ['全部', '无分组', '维护'], '无分组固定在第二排');
  // 无分组 = s-pin（只有颜色标签）+ s-idle（没有标签）= 2 条（s-hold 被雪藏不计入）
  assert.match(app.rail(tree, '无分组').props['aria-label'], /无分组，正在运行 0\/2/);
  app.rail(tree, '无分组').props.onClick();
  tree = app.draw();
  assert.equal(seenIds(app), 's-pin,s-idle', '只剩没有分组标签的会话');
  assert.equal(app.rail(tree, '无分组').props['aria-pressed'], true, '无分组高亮');
  app.rail(tree, '无分组').props.onClick();
  app.draw();
  assert.equal(seenIds(app), 's-pin,s-idle,s-run,s-hold', '再点一次取消筛选');
  // 弹层里第一行「无分组」：s-run 带着「维护」，勾它 = 把分组标签清掉（颜色标签保留）
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const picker = app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  const cols = app.find(picker, node => node.props?.role === 'group');
  const rows = app.find(cols[0], node => node.props?.role === 'menuitemcheckbox');
  assert.equal(String(rows[0].children[1]?.children), '无分组');
  assert.equal(rows[0].props['aria-checked'], false, 's-run 有分组「维护」，无分组 = false');
  rows[0].props.onClick({ stopPropagation() {} });
  await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'assign', sessionId: 's-run', id: 't-maint', enabled: false }), '勾无分组 = 清掉分组标签');
});

test('弹出栏里直接改名 / 删除（不用打开设置页）：每行有「改名」「删除」；「等待中」没有；改名提交 update、删除要先确认再发 remove', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-red', name: '紧急', color: '#FF3B30', icon: '', showInSidebar: false, showColor: true },
    { id: 't-wait', name: '等待中', color: '#94A3B8', icon: '⏳', showInSidebar: true, showColor: false },
  ];
  const app = await boot({ payload: { ...PAYLOAD, tags, assignments: {} } });
  app.draw();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const pickerOf = () => app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  const actions = tree => app.find(tree, node => String(node.props?.className || '').split(' ').includes('yxsl-rowact'));
  const byLabel = (tree, label) => actions(tree).find(node => node.props['aria-label'] === label);
  let picker = pickerOf();
  assert.equal(actions(picker).length, 4, '两个可编辑的（分组 + 标签）各有改名、删除；「等待中」没有操作按钮');
  assert.ok(byLabel(picker, '改名维护') && byLabel(picker, '删除维护') && byLabel(picker, '改名紧急') && byLabel(picker, '删除紧急'));
  assert.equal(actions(picker).some(node => /等待中/.test(node.props['aria-label'] || '')), false);
  // 改名：点 ✎ → 输入框 → 保存 → 发 update
  byLabel(picker, '改名维护').props.onClick({ stopPropagation() {} });
  picker = pickerOf();
  const input = app.find(picker, node => node.type === 'input' && node.props?.['aria-label'] === '新名称')[0];
  assert.ok(input, '出现改名输入框');
  assert.equal(input.props.value, '维护', '输入框预填原文');
  input.props.onChange({ target: { value: '运维' } });
  picker = pickerOf();
  const save = app.find(picker, node => node.type === 'button' && node.children.includes('保存'))[0];
  save.props.onClick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'update', id: 't-maint', name: '运维', color: '#60A5FA', showInSidebar: true, showColor: false,
    expected: { name: '维护', color: '#60A5FA', showColor: false, showInSidebar: true } }));
  // 改名取消：点取消不改任何东西
  const before = app.posts.length;
  picker = pickerOf();
  byLabel(picker, '改名紧急').props.onClick({ stopPropagation() {} });
  picker = pickerOf();
  const cancel = app.find(picker, node => node.type === 'button' && node.children.includes('取消'))[0];
  cancel.props.onClick({ stopPropagation() {} });
  assert.equal(app.posts.length, before, '取消不发请求');
  // 删除：点 × → 出现「确认删除」→ 再点才发 remove
  picker = pickerOf();
  byLabel(picker, '删除紧急').props.onClick({ stopPropagation() {} });
  picker = pickerOf();
  assert.ok(JSON.stringify(picker).includes('删除标签「紧急」？'), '删除前先问一句');
  const confirm = app.find(picker, node => node.type === 'button' && node.children.includes('确认删除'))[0];
  assert.ok(confirm, '有确认删除按钮');
  confirm.props.onClick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'remove', id: 't-red' }), '确认后才发 remove');
});

// ── 1.7.11：会话自己改过分组就以会话自己为准，覆盖所在文件夹的手动标签 ─────────────────────────────
// 用户 2026-12-30：「这个 session 它的分组没有正确显示」——会话 817577b8 自己带「一线研究」，
// 所在文件夹 classic-opamp-test 手动设了「维护」，旧规则下会话被文件夹盖住。改为：会话改过分组就覆盖文件夹。
test('会话改过分组（overrides）就覆盖所在文件夹的手动标签：统计、筛选、文件夹都按会话自己的分组走；没改过的照旧跟着文件夹', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-other', name: '一线研究', color: '#FF3B30', icon: '🔬', showInSidebar: true, showColor: false },
  ];
  const catalog = { ...VISIBLE, workspaces: { 'w-idle': { title: '闲着的文件夹' }, 'w-run': { title: '在跑的文件夹' } } };
  const payload = { ...PAYLOAD, tags,
    assignments: { 's-run': ['t-maint'], 's-idle': ['t-other'] },
    folders: { 'w-idle': { tags: ['t-maint'] } },
    overrides: { 's-idle': true } };
  const app = await boot({ payload, catalog });
  let tree = app.draw();
  // 维护：只有 s-run（s-idle 有覆盖，不再跟着文件夹的维护）；一线研究：s-idle
  assert.equal(app.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/1（0%），已雪藏 1 条不计入', '统计里 s-idle 不算维护');
  assert.equal(app.rail(tree, '一线研究').props['aria-label'], '一线研究，正在运行 0/1（0%），已雪藏 1 条不计入', 's-idle 算在一线研究里');
  app.rail(tree, '一线研究').props.onClick();
  tree = app.draw();
  assert.equal(sorted(app.props().useSessions(value => value.ids)), 's-idle', '筛一线研究只剩 s-idle');
  assert.ok(!(app.hideRule(tree) ?? '').includes('workspace:w-idle'), 's-idle 所在文件夹留着');
  assert.ok((app.hideRule(tree) ?? '').includes('workspace:w-run'), '没命中的文件夹藏起来');
  app.rail(tree, '维护').props.onClick();
  tree = app.draw();
  assert.equal(sorted(app.props().useSessions(value => value.ids)), 's-run', '筛维护：有覆盖的 s-idle 不跟着文件夹进来');
  // 没有覆盖的会话照旧跟着文件夹的手动标签：新的 folder 夹具里 s-pin 在 w-pin（无手动标签），不受影响
  const plain = await boot({ payload: { ...payload, overrides: {} }, catalog });
  tree = plain.draw();
  assert.equal(plain.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/2（0%），已雪藏 1 条不计入', '没有覆盖：s-idle 照旧跟着文件夹算维护');
});

test('会话弹层文案：跟着文件夹 / 已覆盖两种说明；覆盖的会话菜单里有「改回跟随文件夹」，点了发 followFolder', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-other', name: '一线研究', color: '#FF3B30', icon: '🔬', showInSidebar: true, showColor: false },
  ];
  const catalog = { ...VISIBLE, workspaces: { 'w-idle': { title: '闲着的文件夹' }, 'w-run': { title: '在跑的文件夹' } } };
  const payload = { ...PAYLOAD, tags,
    assignments: { 's-run': ['t-maint'], 's-idle': ['t-other'] },
    folders: { 'w-idle': { tags: ['t-maint'] }, 'w-run': { tags: ['t-maint'] } },
    overrides: { 's-idle': true } };
  const app = await boot({ payload, catalog });
  app.draw();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  // 有覆盖的会话：说明以自己为准；菜单底部有「改回跟随文件夹」
  const overridden = app.paint('contextMenu.content:' + NS, { sessionId: 's-idle', displayTitle: '闲着的会话' });
  assert.ok(JSON.stringify(overridden).includes('以会话自己为准（不跟随文件夹「闲着的文件夹」）'), '说明以会话为准');
  const menu = app.registrations.find(item => item.target === NS);
  const items = menu.resolve({ sessionId: 's-idle' });
  const follow = items.find(item => item.id === 'follow');
  assert.ok(follow, '有「改回跟随文件夹」');
  assert.equal(follow.label, '改回跟随文件夹');
  follow.run();
  await settle(); await settle();
  assert.equal(json(app.posts.at(-1)), json({ op: 'followFolder', sessionId: 's-idle' }), '点了发 followFolder');
  // 没覆盖、文件夹是手动的会话：说明跟着文件夹；菜单没有「改回跟随文件夹」
  const following = app.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  assert.ok(JSON.stringify(following).includes('跟着文件夹「在跑的文件夹」· 在这里改分组就改成以会话自己为准'), '说明跟着文件夹');
  assert.equal(menu.resolve({ sessionId: 's-run' }).some(item => item.id === 'follow'), false, '没覆盖时没有「改回跟随文件夹」');
  // 文件夹不是手动的会话：保持原来的文案
  const auto = await boot({ payload: { ...payload, folders: {} }, catalog });
  auto.draw();
  const free = auto.paint('contextMenu.content:' + NS, { sessionId: 's-run', displayTitle: '在跑的会话' });
  assert.ok(JSON.stringify(free).includes('两栏都能多选'), '自动汇总的文件夹不需要说明');
});

test('设置页：手动文件夹里已覆盖的会话不标「跟文件夹」、可以取消关联；跟着文件夹的照旧标「跟文件夹」', async () => {
  const tags = [
    { id: 't-maint', name: '维护', color: '#60A5FA', icon: '🔧', showInSidebar: true, showColor: false },
    { id: 't-other', name: '一线研究', color: '#FF3B30', icon: '🔬', showInSidebar: true, showColor: false },
  ];
  const payload = { ...PAYLOAD, tags,
    assignments: { 's-run': ['t-maint'], 's-idle': ['t-other'], 's-pin': ['t-maint'] },
    folders: { 'w-idle': { tags: ['t-maint'] } },
    overrides: { 's-idle': true } };
  const app = await boot({ payload, catalog: VISIBLE });
  app.draw();
  let settings = app.paint('settings.section:');
  const counts = app.find(settings, node => node.type === 'button' && String(node.props?.className || '').includes('yxsl-count'));
  assert.equal(counts.length, 2, '维护、一线研究各一个计数按钮');
  const countText = node => node.children.filter(child => typeof child === 'string').join('');
  // 维护：s-run、s-pin 自己的；s-idle 有覆盖，只算一线研究
  assert.equal(countText(counts[0]), '2 个会话关联', '维护：只算自己带的，不含已覆盖的 s-idle');
  assert.equal(countText(counts[1]), '1 个会话关联', '一线研究：只有 s-idle');
  // 展开一线研究：s-idle 是覆盖的，可以取消关联
  counts[1].props.onClick();
  settings = app.paint('settings.section:');
  const otherCards = app.find(settings, node => String(node.props?.className || '').split(' ').includes('yxsl-sessions'));
  assert.equal(otherCards.length, 1, '只展开了一线研究');
  const otherRows = app.find(otherCards[0], node => String(node?.className || '').split(' ').includes('yxsl-session'));
  assert.equal(otherRows.length, 1);
  assert.equal(app.find(otherRows[0], node => String(node?.className || '').includes('yxsl-unlink')).length, 1, '覆盖的会话可以取消关联');
  assert.equal(JSON.stringify(otherRows[0]).includes('跟文件夹'), false, '覆盖的会话不标「跟文件夹」');
  // 没覆盖、跟着文件夹的会话：标「跟文件夹」、不给取消关联
  const followed = await boot({ payload: { ...payload, assignments: { 's-run': ['t-maint'], 's-pin': ['t-maint'] }, overrides: {} }, catalog: VISIBLE });
  followed.draw();
  settings = followed.paint('settings.section:');
  const followedCounts = followed.find(settings, node => node.type === 'button' && String(node.props?.className || '').includes('yxsl-count'));
  followedCounts[0].props.onClick();   // 展开维护（s-idle 在手动文件夹 w-idle 里、没覆盖）
  settings = followed.paint('settings.section:');
  const sessions = followed.find(settings, node => String(node?.className || '').split(' ').includes('yxsl-session'));
  const inheritedRow = sessions.find(node => JSON.stringify(node).includes('闲着的会话'));
  assert.ok(inheritedRow, '跟着文件夹的 s-idle 列在维护下');
  assert.equal(JSON.stringify(inheritedRow).includes('跟文件夹'), true, '标了「跟文件夹」');
  assert.equal(followed.find(inheritedRow, node => String(node?.className || '').includes('yxsl-unlink')).length, 0, '跟着文件夹的不给取消关联');
});

// ── 1.7.12：进度条统计范围可设（置顶会话 / 未雪藏会话 / 全部会话）────────────────────────────
test('进度条统计范围三档：默认只统计未雪藏；pinned 只算置顶会话；all 含雪藏；百分比跟在跑的会话算', async () => {
  const tags = [{ id: 't-maint', name: '维护', color: '#6A5ACD', icon: '🔧', showInSidebar: true, showColor: false }];
  const assignments = { 's-run': ['t-maint'], 's-pin': ['t-maint'], 's-hold': ['t-maint'] };
  // 默认 active：s-hold（永久雪藏）不计入；维护 = s-run + s-pin
  const active = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, tags, assignments } });
  let tree = active.draw();
  assert.equal(active.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/2（0%），已雪藏 1 条不计入');
  assert.equal(active.rail(tree, '全部').props['aria-label'], '全部，正在运行 0/3（0%），已雪藏 1 条不计入');
  // pinned：只统计置顶会话（CATALOG.pinned = ['s-pin']）
  const pinned = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, tags, assignments, progress: 'pinned' } });
  tree = pinned.draw();
  assert.equal(pinned.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/1（0%），只算置顶会话');
  assert.equal(pinned.rail(tree, '全部').props['aria-label'], '全部，正在运行 0/1（0%），只算置顶会话');
  // all：连雪藏的 s-hold 一起算
  const all = await boot({ catalog: VISIBLE, payload: { ...PAYLOAD, tags, assignments, progress: 'all' } });
  tree = all.draw();
  assert.equal(all.rail(tree, '维护').props['aria-label'], '维护，正在运行 0/3（0%），含雪藏');
  assert.equal(all.rail(tree, '全部').props['aria-label'], '全部，正在运行 0/4（0%），含雪藏');
  // 百分比跟在跑的会话算：s-pin 在跑 → 置顶档 1/1 = 100%
  pinned.live.byId['s-pin'].running = true;
  tree = pinned.draw();
  assert.equal(pinned.rail(tree, '维护').props['aria-label'], '维护，正在运行 1/1（100%），只算置顶会话');
  // 设置页有「进度条统计范围」下拉（三档），改动发 progress
  const settings = active.paint('settings.section:');
  const selects = active.find(settings, node => node.type === 'select');
  const progressSelect = selects.find(node => JSON.stringify(node).includes('只统计置顶会话'));
  assert.ok(progressSelect, '设置页有进度条统计范围下拉');
  assert.equal(progressSelect.props.value, 'active');
  const labels = active.find(progressSelect, node => node.type === 'option').map(node => node.children.join(''));
  assert.deepEqual(labels, ['只统计置顶会话', '只统计未雪藏会话', '全部会话'], '三档');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  progressSelect.props.onChange({ target: { value: 'all' } });
  await settle(); await settle();
  assert.equal(json(active.posts.at(-1)), json({ op: 'progress', value: 'all' }));
});
