// 渲染冒烟：真的把浏览器半边跑一遍（假 React + 迷你渲染器），
// 目标是让"页签条渲染时抛异常"这类问题在部署前就暴露。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
let activeReact = null;

const PAYLOAD = {
  revision: 3,
  appearance: 'tint',
  tags: [
    { id: 't1', name: '等待中', color: '#E5CECD', icon: '⏳' },
    { id: 't2', name: '小任务', color: '#34C759', icon: '' },
  ],
  assignments: { 'session-a': ['t1'], 'session-b': ['t1', 't2'] },
  sessions: {
    ready: true, archived: [],
    items: [
      { sessionId: 'session-a', title: '会话A', updatedAt: 2 },
      { sessionId: 'session-b', title: '会话B', updatedAt: 1 },
    ],
  },
};

async function boot() {
  const source = await readFile(join(root, 'client.js'), 'utf8');
  let captured = null;
  const createElement = (type, props, ...children) => ({ type, props: props || {}, children });
  class Component {
    constructor(props) { this.props = props; this.state = {}; }
    setState(partial) { this.state = { ...this.state, ...partial }; }
  }
  let hookIndex = 0;
  const hookState = [];
  const React = {
    createElement, Fragment: 'Fragment', Component,
    useState: initial => {
      const slot = hookIndex++;
      if (!(slot in hookState)) hookState[slot] = initial;
      return [hookState[slot], next => { hookState[slot] = typeof next === 'function' ? next(hookState[slot]) : next; }];
    },
    __resetHooks: () => { hookIndex = 0; },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect: () => {},
    useRef: value => ({ current: value }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  const sandbox = {
    window: { __ModuleLoader__: { load: o => { captured = o; } }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {}, location: { href: 'http://localhost/' } },
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, classList: { add() {}, remove() {} } }),
      head: { append() {} }, body: { appendChild() {} },
      querySelector: () => null, querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    requestAnimationFrame: fn => setTimeout(fn, 0),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    fetch: async () => ({ ok: true, json: async () => structuredClone(PAYLOAD) }),
    setInterval: () => 0, clearInterval: () => {}, queueMicrotask: fn => fn(), console, setTimeout, clearTimeout, structuredClone, JSON, Math, Date, URL, Promise, Array, Object, Map, Set, String, Number, Boolean, Error, RegExp,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  const module = captured.factory(specifier => {
    if (specifier === 'react') return React;
    if (specifier === 'react-dom') return { createPortal: () => null };
    throw new Error('unexpected require: ' + specifier);
  });
  activeReact = React;
  return module;
}

function render(node) {
  if (node === null || node === undefined || node === false) return null;
  if (typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(render).filter(v => v !== null);
  const { type, props, children } = node;
  if (type === 'Fragment') return render(children);
  if (typeof type === 'function') {
    if (type.prototype && typeof type.prototype.render === 'function') {
      const instance = new type({ ...props, children });
      instance.props = { ...props, children };
      instance.state = instance.state || {};
      return render(type.prototype.render.call(instance));
    }
    if (activeReact && activeReact.__resetHooks) activeReact.__resetHooks();
    return render(type({ ...props, children }));
  }
  return { type, className: props?.className, props, children: render(children) };
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(child => walk(child, visit)); return; }
  visit(node);
  walk(node.children, visit);
}

test('悬停某个标签会浮出该标签下的会话，和点开一样', async () => {
  const module = await boot();
  const original = { component: () => null, children: { 'sidebar.session.row.trailing': true } };
  const ctx = {
    effect: fn => { fn(); return () => {}; },
    get: () => ({ admit: () => ({}) }),
    slots: {
      inject(name, callback) { if (name === 'sidebar.workspaces') callback(); return () => {}; },
      register() { return () => {}; },
      entries(name) { return name === 'sidebar.workspaces' ? [original] : []; },
      subscribe() { return () => {}; },
    },
    contextMenus: { register: () => () => {}, close() {}, notify() {}, open() {}, active: null },
    uiWorkspace: {},
  };
  module.apply(ctx);
  await new Promise(resolve => setTimeout(resolve, 10));
  const Browser = original.component;
  const props = {
    wide: true,
    useSessions: selector => selector({ ids: ['session-a', 'session-b'], byId: { 'session-a': {}, 'session-b': {} } }),
    actions: {}, searchSessions: async () => ({ items: [] }), open: () => {},
  };

  const tree = render(Browser(props));
  const buttons = [];
  walk(tree, node => { if (String(node?.className || '').includes('yxsl-railitem')) buttons.push(node); });
  assert.equal(buttons.length, 4, '页签条应该有 全部 / 未打标 / 等待中 / 小任务 四项');

  let preview = null;
  walk(tree, node => { if (String(node?.className || '').includes('yxsl-tagpreview')) preview = node; });
  assert.equal(preview, null, '不悬停时不该有预览浮层');

  // 悬停「等待中」(t1)
  const target = buttons.find(node => node.props?.title === '等待中');
  assert.ok(target, '找不到「等待中」页签');
  target.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ top: 40, right: 26 }) } });

  const tree2 = render(Browser(props));
  const rows = [];
  let preview2 = null;
  walk(tree2, node => {
    if (String(node?.className || '').includes('yxsl-tagpreviewrow')) rows.push(node);
    if (String(node?.className || '').includes('yxsl-tagpreview')) preview2 = preview2 || node;
  });
  assert.ok(preview2, '悬停后应该出现预览浮层');
  const titles = rows.map(node => {
    const child = node.children.find(c => String(c?.className || '').includes('yxsl-tagpreviewtitle'));
    const text = child?.children;
    return Array.isArray(text) ? text.flat().join('') : String(text);
  });
  assert.deepEqual(titles, ['会话A', '会话B'], '预览里应该是这个标签下的会话');
});

test('侧栏收起（wide=false）时不改结构', async () => {
  const module = await boot();
  const original = { component: () => null, children: { 'sidebar.session.row.trailing': true } };
  const ctx = {
    effect: fn => { fn(); return () => {}; },
    get: () => ({ admit: () => ({}) }),
    slots: {
      inject(name, callback) { if (name === 'sidebar.workspaces') callback(); return () => {}; },
      register() { return () => {}; },
      entries(name) { return name === 'sidebar.workspaces' ? [original] : []; },
      subscribe() { return () => {}; },
    },
    contextMenus: { register: () => () => {}, close() {}, notify() {}, open() {}, active: null },
    uiWorkspace: {},
  };
  module.apply(ctx);
  await new Promise(resolve => setTimeout(resolve, 10));
  const tree = render(original.component({ wide: false, useSessions: s => s({ ids: [], byId: {} }), actions: {}, searchSessions: async () => ({ items: [] }) }));
  let hasRail = false;
  walk(tree, node => { if (String(node?.className || '').includes('yxsl-rail')) hasRail = true; });
  assert.equal(hasRail, false, '收起态不应插入页签条');
});
