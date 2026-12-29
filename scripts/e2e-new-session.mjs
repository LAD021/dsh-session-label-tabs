// 一键端到端「新建会话」：起一个隔离的 DSH 宿主（独立 DSH_HOME + 影子 profile，线上宿主和线上数据都不碰），
// 用无头浏览器真点「新建会话」，断言：加载阶段不碰别的会话、会话能打开、再点一次是复用、第一条消息能落地、
// 新会话默认带默认标签「一直跑」（库里还在时）+ 当前停留的分组（1.7.6 之后的分组/标签分家 + 跟随分组语义）。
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
//   - 标签库是从线上拷的：有「一直跑」就按它断言，没有就按「默认视图下不带标签」断言（1.7.6 之后两种都支持）。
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

/**
 * 新建会话的自动打标（1.7.6 之后的语义）：
 *  - 默认视图（全部）下新建：只带默认标签「一直跑」（库里还在的话；现在的库没有它 → 不带标签）；
 *  - 停在某个分组下新建：新会话默认带上这个分组；
 *  - 别的会话一个都不动；创建 / 复用 / 第一条消息落地照旧要过。
 */
// 隔离 home 不带凭据，官方会弹「开始使用」引导弹层并盖住侧栏按钮：点它的「关闭」按钮。找不到就算了。
async function dismissOnboarding(page) {
  const dialog = page.locator('[role="presentation"]:has-text("开始使用"), [role="dialog"]:has-text("开始使用")');
  try {
    if (await dialog.count() === 0) return false;
    const close = dialog.getByRole('button', { name: '关闭' }).first();
    if (await close.count() > 0) await close.click({ timeout: 3000 });
    else await page.keyboard.press('Escape');
    await sleep(800);
    return true;
  } catch { return false; }
}

async function scenario(browser, url, baseline, { name }) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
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
    await dismissOnboarding(page);
    // 启动时选中的那个空白会话（可能是客户端刚建的，也可能复用了早就存在的）：先在里面发一条，它才不会再被「新建会话」复用
    const bootPicked = (await snap()).picked[0]?.id ?? null;
    // 页面偶尔还没把输入框画出来：等不到就点一次「新建会话」再找
    const box = page.locator('[contenteditable="true"]').first();
    try { await box.click({ timeout: 15000 }); }
    catch { await dismissOnboarding(page); await page.locator('button[aria-label="新建会话"]').first().click(); await sleep(3000); await box.click({ timeout: 15000 }); }
    await box.type('占位', { timeout: 8000 });
    await box.press('Enter');
    await sleep(4000);
    // 等这一轮收尾（隔离 home 不带凭据，一定以 error 结束）。没收尾就点「新建」，可能又被当成空白会话复用
    for (let i = 0; bootPicked && i < 15 && !sessionEvents(bootPicked).some(e => e.type === 'turn/end'); i++) await sleep(2000);
    await sleep(1500);
    await dismissOnboarding(page);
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
    const defaultName = '一直跑';
    const hasDefault = Object.values(tagNames).includes(defaultName);
    check('加载阶段只动启动时选中的那个空白会话（默认视图下：只带默认标签「一直跑」，库里没有就不带），别的会话一个都没动',
      boot.length > 0 && bootTags.every(tags => JSON.stringify(tags) === JSON.stringify(hasDefault ? [defaultName] : [])) && othersTouched.length === 0,
      `启动选中 ${boot.length} 个（其中客户端新建 ${startup.length} 个），它们的标签 ${JSON.stringify(bootTags)}，库里${hasDefault ? '有' : '没有'}「一直跑」，别的会话被动了 ${othersTouched.length} 个${othersTouched.length ? '：' + othersTouched.slice(0, 3).join(', ') : ''}`);
    // 停在第一个分组页签上（「全部」「无分组」是自动入口，data-key 以 __ 开头，跳过）
    const keys = await page.$$eval('.yxsl-railitem', els => els.map(el => ({ title: el.getAttribute('title') || '', key: el.getAttribute('data-key') || '' })));
    const pick = keys.find(item => item.key && !item.key.startsWith('__') && tagNames[item.key] === item.title);
    if (!pick) throw new Error('左侧栏里没有可点的分组页签');
    const tagName = pick.title;
    await page.locator(`.yxsl-railitem[data-key="${pick.key}"]`).click();
    await sleep(1200);
    // 用侧栏顶部的「新建会话」按钮建（隔离 home 里没有别的带日志会话，按分组筛选后文件夹行会被全藏起来，用文件夹行上的按钮点不到）
    const create = page.locator('button[aria-label="新建会话"]').first();
    if (await create.count() === 0) throw new Error('侧栏顶部没有「新建会话」按钮');
    await dismissOnboarding(page);
    await create.click();
    await sleep(5000);
    const afterOpen = await snap();
    const created = newSessions();
    check('停在分组页签时点「新建会话」：新会话被选中、输入框可编辑', afterOpen.picked[0]?.text === '新会话' && afterOpen.composer && created.length === 1, `页签「${tagName}」，新建 ${created.length} 个，选中 ${JSON.stringify(afterOpen.picked)}`);
    await dismissOnboarding(page);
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
    const expected = [...new Set([...(hasDefault ? [defaultName] : []), tagName])];
    check(`停在分组「${tagName}」下新建：新会话默认归进这个分组${hasDefault ? '（以及默认标签）' : ''}`,
      JSON.stringify(tagged) === JSON.stringify(expected), `实际 ${JSON.stringify(tagged)}，期望 ${JSON.stringify(expected)}`);
    check('控制台没有「new session failed」', !consoleLines.some(line => /new session failed/.test(line)), consoleLines.filter(l => /failed/.test(l)).slice(0, 2).join(' | '));
    return new Set([...baseline, ...newSessions()]);
  } catch (error) {
    try {
      const shot = join(tmpdir(), 'dsh-e2e-newsession-fail.png');
      await page.screenshot({ path: shot });
      const dialogs = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"], [role="presentation"], [role="alertdialog"]')].map(el => ({ text: (el.textContent || '').trim().slice(0, 120), buttons: [...el.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40)) })).filter(d => d.text));
      check(`场景 ${name} 跑完`, false, String(error?.message ?? error).slice(0, 1200) + ' | 截图 ' + shot + ' | 弹窗 ' + JSON.stringify(dialogs.slice(0, 4)) + ' | 控制台 ' + JSON.stringify(consoleLines.slice(-4)));
    } catch { check(`场景 ${name} 跑完`, false, String(error?.message ?? error).slice(0, 1200)); }
    return baseline;
  } finally { await context.close(); }
}

// 用系统 Edge。Playwright 的 msedge 通道只看得到某些安装位置；找不到时按常见路径回退（EDGE_PATH 可覆盖）。
async function launchEdge(chromium) {
  try { return await chromium.launch({ headless: true, channel: 'msedge' }); }
  catch (error) {
    const candidates = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
    const executablePath = candidates.find(path => existsSync(path));
    if (!executablePath) throw error;
    return chromium.launch({ headless: true, executablePath });
  }
}

let host, browser;
let failed = 0;
try {
  let baseline = prepareHome();
  console.log('影子宿主用的插件目录:', prepareShadow());
  host = await startHost();
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await launchEdge(chromium);
  baseline = await scenario(browser, host.url, baseline, { name: '新建会话' });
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
