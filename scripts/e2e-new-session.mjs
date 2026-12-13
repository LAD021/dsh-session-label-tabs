// 一键端到端「新建会话」：起一个隔离的 DSH 宿主（独立 DSH_HOME + 影子 profile，线上宿主和线上数据都不碰），
// 用无头浏览器真点「新建会话」，断言：加载阶段不碰别的会话、会话能打开、再点一次是复用、第一条消息能落地、
// 新会话自动带上「一直跑」（打开「自动跟随」时再带当前页签的标签）、复用没标签的空白会话时第一次发消息补打。
// 两个场景、两个客户端：甲（默认）跑完留一个「自动打标后被手动取消」的空白会话；乙（打开自动跟随）启动时复用的就是它。
// 与 e2e.mjs 的区别：那个影子宿主共用线上 workspace.json，所以不建会话；这里把侧栏要的只读数据拷进隔离 home，
// 会话日志、标签库都写在隔离 home 里，测完整个目录删掉。
//
// 用法: node scripts/e2e-new-session.mjs          （或 npm run test:newsession）
// 前提（同 e2e.mjs，可用环境变量覆盖）:
//   DSH_PROFILE_DIR   桌面 profile 目录，默认 ~/.dsh/profiles/desktop
//   DSH_CLI           dsh 命令行入口，默认 %APPDATA%/npm/node_modules/@deepseek-ai/dsh/lib/bin.js
//   PLAYWRIGHT_CORE   playwright-core 包目录，默认 ~/.dsh/mcp/node_modules/playwright-core；浏览器用系统 Edge
//   DSH_PLUGIN_DIR    给了就验这个目录里的插件（还没覆盖到线上的副本）
// 注意:
//   - 隔离 home 不带凭据，所以第一轮一定以 MISSING_CREDENTIAL 收尾；这里只断言消息落地、回合结束，不断言模型回答。
//   - 不拷 schedule.json，影子宿主不会跑定时任务；MCP 与 dsh-credits 照 e2e.mjs 的做法去掉。
//   - 断言读隔离 home 里的标签库（SQLite），不数浏览器请求：新会话的默认标签 2026-12-11 起由宿主事件打，
//     浏览器里看不到；只有「老的空白会话第一次被用」那条补打仍从浏览器发出。
//   - 标签库是从线上拷的，里面有「一直跑」；线上把这个标签删掉或改名，这里会失败。
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const profileDir = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop');
const cli = process.env.DSH_CLI || join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const pwDir = process.env.PLAYWRIGHT_CORE || join(homedir(), '.dsh', 'mcp', 'node_modules', 'playwright-core');
const pluginDir = process.env.DSH_PLUGIN_DIR || '';
const PLUGIN = 'dsh-session-label-tabs';
const SHADOW = 'e2e-newsession-shadow';
const liveHome = join(homedir(), '.dsh');
const home = join(tmpdir(), `dsh-e2e-newsession-${process.pid}`);
const shadowDir = join(home, 'profiles', SHADOW);
const modulesDir = join(shadowDir, 'node_modules');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
const check = (requirement, pass, detail = '') => { results.push({ requirement, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${requirement}${detail ? '  — ' + detail : ''}`); };

// 隔离 home 只带侧栏要的只读数据；会话日志从空目录开始，新会话都落在这里
function prepareHome() {
  mkdirSync(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true });
  mkdirSync(join(home, 'session-labels'), { recursive: true });
  mkdirSync(join(home, 'sessions'), { recursive: true });
  for (const file of ['workspace.json', 'workspace-visibility.json']) {
    const from = join(liveHome, 'storages', file);
    if (existsSync(from)) copyFileSync(from, join(home, 'storages', file));
  }
  const cache = join(liveHome, 'storages', 'session_projcache', 'sessions');
  for (const file of readdirSync(cache)) copyFileSync(join(cache, file), join(home, 'storages', 'session_projcache', 'sessions', file));
  for (const file of ['labels.sqlite', 'labels.config.json', 'local.token']) {
    const from = join(liveHome, 'session-labels', file);
    if (existsSync(from)) copyFileSync(from, join(home, 'session-labels', file));
  }
  return new Set(Object.values(JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).tables.workspaces).flatMap(w => w.sessionIds || []));
}

// 影子 profile 照 e2e.mjs：去掉 MCP、停掉 dsh-credits，起得快也不拖累线上的那台
function lightenPatch(from, to) {
  const text = readFileSync(from, 'utf8');
  const lines = text.split(/\r?\n/);
  const indentOf = line => line.length - line.trimStart().length;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const mcp = /^(\s+)- id: mcp-/.exec(lines[i]);
    if (mcp) {
      while (i + 1 < lines.length && !(lines[i + 1].trim() && indentOf(lines[i + 1]) <= mcp[1].length)) i++;
      continue;
    }
    out.push(lines[i]);
    if (/^ {2}name: dsh-credits$/.test(lines[i]) && /^- id: dsh-credits$/.test(lines[i - 1])) out.push('  disabled: true');
  }
  for (let k = out.length - 1; k >= 0; k--) if (out[k] === '- insert:' && !(indentOf(out[k + 1] ?? '') > 2)) out.splice(k, 1);
  writeFileSync(to, out.join(text.includes('\r\n') ? '\r\n' : '\n'));
}
function prepareShadow() {
  mkdirSync(shadowDir, { recursive: true });
  for (const file of ['cordis.patch.yml', 'cordis.yml', 'package.json', 'pnpm-workspace.yaml', '.npmrc']) {
    const from = join(profileDir, file);
    if (!existsSync(from)) continue;
    if (file === 'cordis.patch.yml') lightenPatch(from, join(shadowDir, file));
    else copyFileSync(from, join(shadowDir, file));
  }
  const source = join(profileDir, 'node_modules');
  mkdirSync(modulesDir);
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    if (name === PLUGIN) continue;
    if (statSync(from).isDirectory()) symlinkSync(from, join(modulesDir, name), 'junction');
    else copyFileSync(from, join(modulesDir, name));
  }
  symlinkSync(pluginDir || realpathSync(join(source, PLUGIN)), join(modulesDir, PLUGIN), 'junction');
  return realpathSync(join(modulesDir, PLUGIN));
}
async function startHost() {
  const out = [];
  // DSH_HOME 指向隔离 home：profile、数据、标签库全在里面
  const child = spawn(process.execPath, [cli, '--profile', SHADOW, '--port', '0', '--no-open'], { env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.on('data', chunk => out.push(chunk));
  const stop = () => { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 已退出 */ } };
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const hit = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(Buffer.concat(out).toString('utf8'));
    if (hit) return { url: hit[1], stop };
    if (child.exitCode !== null) break;
    await sleep(500);
  }
  stop();
  throw new Error('影子宿主没在 180 秒内就绪：' + Buffer.concat(out).toString('utf8').slice(-600).replace(/token=\S+/g, 'token=<redacted>'));
}
function sessionEvents(id) {
  const root = join(home, 'sessions');
  for (const group of existsSync(root) ? readdirSync(root) : []) {
    const log = join(root, group, id, 'session.v4.jsonl.zstd');
    if (existsSync(log)) return zstdDecompressSync(readFileSync(log)).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  }
  return [];
}

/** 标签库现状：直接读隔离 home 里的 SQLite（只读）。
 *  2026-12-11 起新会话的默认标签由宿主挂在 session/created 上打，浏览器里看不到这个请求，
 *  所以断言看库，不看请求；只有「老的空白会话第一次被用」那条补打仍然从浏览器发出。 */
async function storeState() {
  for (let attempt = 0; ; attempt++) {
    let db;
    try {
      db = new DatabaseSync(join(home, 'session-labels', 'labels.sqlite'), { readOnly: true });
      return JSON.parse(db.prepare('select value from labels').get().value);
    } catch (error) {
      // 宿主正在写的那一刻会短暂拿不到锁，等一下再读
      if (attempt >= 19) throw error;
      await sleep(250);
    } finally { db?.close(); }
  }
}

async function scenario(browser, url, baseline, { name, follow }) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.addInitScript(value => { if (value !== null) localStorage.setItem('youxia-session-labels:follow.v2', value); }, follow);
  const page = await context.newPage();
  const before = (await storeState()).assignments;   // 页面打开之前的分配情况
  const consoleLines = [];
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) consoleLines.push(message.text()); });
  const snap = () => page.evaluate(() => {
    const picked = [...document.querySelectorAll('.yxsl-shellbody [data-row-key^="session:"][aria-selected="true"]')].map(el => ({ id: el.dataset.rowKey.slice(8), text: (el.textContent || '').trim().slice(0, 30) }));
    const box = document.querySelector('main [contenteditable="true"], main textarea, [contenteditable="true"]');
    return { picked, composer: box ? box.getAttribute('contenteditable') === 'true' : false };
  });
  const newSessions = () => [...new Set(Object.values(JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')).tables.workspaces).flatMap(w => w.sessionIds || []))].filter(id => !baseline.has(id));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('.yxsl-railitem').first().waitFor({ timeout: 90000 });
    await sleep(6000);
    // 启动时选中的那个空白会话（可能是客户端刚建的，也可能复用了早就存在的）：先在里面发一条，它才不会再被「新建会话」复用
    const bootPicked = (await snap()).picked[0]?.id ?? null;
    // 页面偶尔还没把输入框画出来：等不到就点一次「新建会话」再找
    const box = page.locator('[contenteditable="true"]').first();
    try { await box.click({ timeout: 15000 }); }
    catch { await page.locator('button[aria-label="新建会话"]').first().click(); await sleep(3000); await box.click({ timeout: 15000 }); }
    await box.type('占位', { timeout: 8000 });
    await box.press('Enter');
    await sleep(4000);
    // 等这一轮收尾（隔离 home 不带凭据，一定以 error 结束）。没收尾就点「新建」，可能又被当成空白会话复用
    for (let i = 0; bootPicked && i < 15 && !sessionEvents(bootPicked).some(e => e.type === 'turn/end'); i++) await sleep(2000);
    await sleep(1500);
    const startup = newSessions();
    baseline = new Set([...baseline, ...startup]);
    const state = await storeState();
    const tagNames = Object.fromEntries(state.tags.map(tag => [tag.id, tag.name]));
    const tagsOf = async id => [...new Set(((await storeState()).assignments?.[id] || []).map(tagId => tagNames[tagId] ?? tagId))];
    // 启动选中的那个空白会话要么一建出来就被打标，要么（复用了早就存在的）第一次发消息时补打；
    // 别的会话（包括各工作区早就躺着的空白会话）一个都不该被碰
    const boot = [...new Set([...startup, bootPicked].filter(Boolean))];
    const othersTouched = [...new Set([...Object.keys(before), ...Object.keys(state.assignments)])]
      .filter(id => !boot.includes(id) && JSON.stringify(before[id] ?? []) !== JSON.stringify(state.assignments[id] ?? []));
    const bootTags = [];
    for (const id of boot) bootTags.push(await tagsOf(id));
    const reused = follow === '1' && startup.length === 0;   // 第二个场景必须复用上一个场景留下的那个，才测得到「第一次被用」
    check(follow === '1' ? '乙启动时复用了甲留下的没标签空白会话：第一次发消息就补打「一直跑」，别的会话一个都没动' : '加载阶段只给启动时选中的那个空白会话打上「一直跑」，别的会话一个都没动',
      boot.length > 0 && bootTags.every(tags => JSON.stringify(tags) === JSON.stringify(['一直跑'])) && othersTouched.length === 0 && (follow !== '1' || reused),
      `启动选中 ${boot.length} 个（其中客户端新建 ${startup.length} 个），它们的标签 ${JSON.stringify(bootTags)}，别的会话被动了 ${othersTouched.length} 个${othersTouched.length ? '：' + othersTouched.slice(0, 3).join(', ') : ''}`);
    // 停在第一个标签页签上（全部 / 未打标不算，它们不是单标签筛选）
    const tag = page.locator('.yxsl-railitem:not([title="全部"]):not([title="未打标"])').first();
    const tagName = ((await tag.getAttribute('title')) ?? '').trim();
    await tag.click();
    await sleep(1200);
    const row = page.locator('[data-row-key^="workspace:"]').first();
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await sleep(600);
    const create = row.getByRole('button', { name: /新建/ }).first();
    if (await create.count() === 0) throw new Error('第一个工作区行上没有「新建会话」按钮');
    await create.click();
    await sleep(5000);
    const afterOpen = await snap();
    const created = newSessions();
    check('停在标签页签时点「新建会话」：新会话被选中、输入框可编辑', afterOpen.picked[0]?.text === '新会话' && afterOpen.composer && created.length === 1, `页签「${tagName}」，新建 ${created.length} 个，选中 ${JSON.stringify(afterOpen.picked)}`);
    await row.hover();
    await create.click();
    await sleep(4000);
    check('再点一次「新建会话」复用同一个空白会话，不再新建', newSessions().length === created.length, `新建数 ${created.length}`);
    const box2 = page.locator('[contenteditable="true"]').first();
    await box2.click({ timeout: 5000 });
    await box2.type('只回复:收到', { timeout: 8000 });
    await box2.press('Enter');
    let events = [];
    for (let i = 0; i < 20 && !events.some(e => e.type === 'turn/end'); i++) { await sleep(2000); events = sessionEvents(created[0]); }
    const said = events.filter(e => e.type === 'user/message' && e.data?.source?.kind === 'user').map(e => (e.data.content ?? []).map(c => c.text ?? '').join(''));
    check('第一条消息落地：会话日志里有用户消息和 turn/end', said.some(t => t.includes('只回复:收到')) && events.some(e => e.type === 'turn/end'), `事件 ${events.length} 条，回合结束原因 ${JSON.stringify(events.find(e => e.type === 'turn/end')?.data?.reason?.kind ?? null)}`);
    const tagged = await tagsOf(created[0]);
    const expected = follow === '1' ? [...new Set(['一直跑', tagName])] : ['一直跑'];
    check(follow === '1' ? `打开过「新会话自动跟随标签」：新会话带「一直跑」和当前页签「${tagName}」` : '新会话自动带上「一直跑」，没有别的标签',
      JSON.stringify(tagged) === JSON.stringify(expected), `实际 ${JSON.stringify(tagged)}，期望 ${JSON.stringify(expected)}`);
    check('控制台没有「new session failed」', !consoleLines.some(line => /new session failed/.test(line)), consoleLines.filter(l => /failed/.test(l)).slice(0, 2).join(' | '));
    if (follow !== '1') {
      // 给下一场景留一个「没标签的空白会话」：再点一次「新建」会建出新的空白会话（它会被自动打标），然后把标签取消掉
      await row.hover();
      await create.click();
      await sleep(5000);
      const left = newSessions().filter(id => !created.includes(id));
      const runTag = Object.entries(tagNames).find(([, label]) => label === '一直跑')?.[0];
      const tagsBefore = left.length === 1 ? await tagsOf(left[0]) : null;
      const undone = left.length === 1 ? await page.evaluate(async ({ id, tag }) => (await fetch('./youxia-session-labels/api', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'assign', id: tag, sessionId: id, enabled: false }) })).status, { id: left[0], tag: runTag }) : 0;
      const tagsAfter = left.length === 1 ? await tagsOf(left[0]) : null;
      check('留一个没标签的空白会话给下一场景（先被自动打上「一直跑」，再手动取消）',
        left.length === 1 && JSON.stringify(tagsBefore) === JSON.stringify(['一直跑']) && undone === 200 && tagsAfter.length === 0,
        `新空白会话 ${left.length} 个，取消前 ${JSON.stringify(tagsBefore)}，取消标签 HTTP ${undone}，取消后 ${JSON.stringify(tagsAfter)}`);
    }
    return new Set([...baseline, ...newSessions()]);
  } catch (error) {
    check(`场景 ${name} 跑完`, false, String(error?.message ?? error).slice(0, 300));
    return baseline;
  } finally { await context.close(); }
}

let host, browser;
let failed = 0;
try {
  let baseline = prepareHome();
  console.log('影子宿主用的插件目录:', prepareShadow());
  host = await startHost();
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  baseline = await scenario(browser, host.url, baseline, { name: '默认', follow: null });
  await scenario(browser, host.url, baseline, { name: '手动打开开关', follow: '1' });
} catch (error) {
  console.log('E2E FAILED:', error?.stack || error);
  failed = 1;
} finally {
  try { await browser?.close(); } catch { /* 已关 */ }
  try { host?.stop(); } catch { /* 已停 */ }
  await sleep(1500);
  try { rmSync(home, { recursive: true, force: true }); } catch (error) { console.log('清理隔离 home 失败（可手删）:', home, String(error?.message ?? error)); }
}
failed += results.filter(r => !r.pass).length;
console.log(`\n${results.filter(r => r.pass).length}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
