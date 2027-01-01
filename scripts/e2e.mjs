// 一键端到端：起一个隔离的 DSH 宿主（影子 profile，共用桌面 profile 的插件树与数据），
// 用无头浏览器读真实侧栏 DOM，与独立写的裁判公式逐行比对；验完自动拆掉。
//
// 用法: npm run test:e2e
// 前提（都是本机现有环境，可用环境变量覆盖）:
//   DSH_PROFILE_DIR   桌面 profile 目录，默认 ~/.dsh/profiles/desktop
//   DSH_CLI           dsh 命令行入口，默认 %APPDATA%/npm/node_modules/@deepseek-ai/dsh/lib/bin.js
//   PLAYWRIGHT_CORE   playwright-core 包目录，默认 ~/.dsh/mcp/node_modules/playwright-core；浏览器用系统 Edge
//   DSH_PLUGIN_DIR    给了就验这个目录里的插件（比如还没覆盖到线上的一份副本），不给就验线上装的那份
//   DSH_E2E_SHOT      给了一个目录，就把左侧的入口条（收起 / 展开）、带图标组的文件夹行、「等我」「无任务」两个视图截下来（界面验收用）
// 注意:
//   - 会真实改动标签库：两个普通会话被短暂雪藏（线上窗口里能看到），结束后清除它们的「刚解除」标记。
//   - 影子宿主和线上宿主共用 workspace.json：端到端里不做会写它的操作（置顶、归档）。
//   - 影子 profile 名 e2e-shadow，脚本结束时删除。
//   - 影子宿主和正式宿主共用 ~/.dsh：会话存储、工作区列表都是同一份。官方客户端一打开就恢复「上次打开的会话」，没有这条记录时
//     会在最近用过的工作区里连上一个空白会话（没有可复用的就新建；dsh-client-ui-workspace navigation.ts 的 restoreSelection）。
//     无头页面用的是全新的浏览器存储，所以以前每跑一轮就在用户当时的工作区里多出一个空白会话（2026-12-17 晚三轮各出一个）。
//     现在每个页面预先带上一条记录（seedSelection），不再建。每段之后仍会报告「本次运行开始后新建的空白会话」，应当是 0 个。
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const profileDir = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop');
const cli = process.env.DSH_CLI || join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const pwDir = process.env.PLAYWRIGHT_CORE || join(homedir(), '.dsh', 'mcp', 'node_modules', 'playwright-core');
const pluginDir = process.env.DSH_PLUGIN_DIR || '';
const PLUGIN = 'dsh-session-label-tabs';
const SHADOW = 'e2e-shadow';
const shadowDir = join(homedir(), '.dsh', 'profiles', SHADOW);
const modulesDir = join(shadowDir, 'node_modules');
const dshHome = join(homedir(), '.dsh');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
const clock = () => new Date().toTimeString().slice(0, 8);
const check = (requirement, pass, detail = '') => { results.push({ requirement, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${requirement}${detail ? '  — ' + detail : ''}`); };
// 每一步打一个时间戳：出事时好拿会话的建立时间去对（2026-12-17 晚端到端期间多出一个空白会话，日志没有时间，钉不到哪一步）
const mark = label => console.log(`[${clock()}] ${label}`);
/**
 * 本次运行开始之后新建的空白会话（只读：扫会话元数据目录）。
 * 影子宿主和正式宿主共用同一个 ~/.dsh，用户同时在用 DSH 时这里也可能报出用户新建的。所以报出来的不能直接当成自己造的去归档：
 * 页面有没有自己建，看 seedSelection 返回的那对（页面最后连上的是不是预先带上的那个会话）；那个对上了，这里多出来的就不是页面的。
 */
function blankSessionsSince(t0) {
  const dir = join(dshHome, 'storages', 'session_projcache', 'sessions');
  const out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(readFileSync(join(dir, name), 'utf8')).record;
      const at = record.identity?.createdAt;
      if (!(at >= t0) || record.rows?.sessionListMetadata?.val?.blank !== true) continue;
      out.push({ id: name.slice(0, -5), at, cwd: record.identity?.cwd || '' });
    } catch { /* 坏文件跳过 */ }
  }
  return out.sort((a, b) => a.at - b.at);
}
const reportBlanks = (label, t0) => {
  const found = blankSessionsSince(t0);
  mark(`${label}：本次运行开始后新建的空白会话 ${found.length} 个` + (found.length ? '：' + found.map(item => `${item.id.slice(0, 16)} 建于 ${new Date(item.at).toTimeString().slice(0, 8)} 工作区 ${item.cwd}`).join('；') : ''));
  return found;
};
/**
 * 让页面预先带上「上次打开的会话」，官方客户端打开时就直接连上它，不再在最近用过的工作区里建空白会话（见文件头的说明）。
 * 挑一个最久没动的可见会话：页面打开它只是读，不碰用户正在用的。返回 { id, title }。
 */
async function seedSelection(context) {
  const { catalog } = await import(pathToFileURL(join(repoDir, 'lib', 'sessions.js')).href);
  const snap = catalog(dshHome);
  let snoozes = {}, folders = {};
  try {
    const state = JSON.parse(new DatabaseSync(join(dshHome, 'session-labels', 'labels.sqlite'), { readOnly: true }).prepare('select value from labels where id=1').get().value);
    snoozes = state.snoozes || {}; folders = state.folders || {};
  } catch { /* 读不到标签库就只在可见会话里挑 */ }
  // 不挑被雪藏着的（会话自己的，或所在文件夹被雪藏的）：那种文件夹的行上写着「全部雪藏 / 雪藏」，官方为当前会话把它展开，
  // 会和下面「雪藏的文件夹不替用户展开」那项检查混在一起
  const now = Date.now();
  const held = item => (snoozes[item.sessionId] || 0) > now || (folders[snap.workspaceOf?.[item.sessionId]]?.snooze || 0) > now;
  const oldest = [...snap.items].filter(item => !held(item)).sort((a, b) => a.updatedAt - b.updatedAt)[0];
  if (!oldest) throw new Error('会话目录是空的，挑不出一个可以预先打开的会话');
  await context.addInitScript(id => { try { localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id })); } catch {} }, oldest.sessionId);
  return { id: oldest.sessionId, title: oldest.title };
}
// 页面此刻记着的「上次打开的会话」（官方的 dsh.sessions.current）。启动恢复时它会被写成页面实际连上的那个会话。
const currentSelection = page => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') || '{}').sessionId || ''; } catch { return ''; } });

// 页面跑完：它连着的还是预先带上的那个会话，就说明这一段没有在用户的会话存储里新建会话
const noNewSession = async (page, seeded, label) => {
  let now = '';
  try { now = await currentSelection(page); } catch { /* 页面已经关了 */ }
  check(`${label}的页面没有新建会话`, now === seeded.id, now === seeded.id ? `连的是「${seeded.title}」` : `页面最后连上的是 ${now.slice(0, 16) || '（没有记录）'}，不是预先带上的那个——这一段可能新建了会话`);
};

// ---------- 影子 profile 与宿主 ----------
function removeShadow() {
  if (existsSync(modulesDir)) {
    if (lstatSync(modulesDir).isSymbolicLink()) rmdirSync(modulesDir);            // 只摘掉 junction，不动目标
    else for (const name of readdirSync(modulesDir)) {                            // 真目录：条目是指回桌面 profile 的 junction，逐个摘掉
      const entry = join(modulesDir, name);
      if (lstatSync(entry).isSymbolicLink()) rmdirSync(entry); else rmSync(entry, { recursive: true, force: true });
    }
  }
  if (existsSync(shadowDir)) rmSync(shadowDir, { recursive: true, force: true });
  // 影子宿主是被强杀的，来不及删自己落盘的网页地址文件
  rmSync(join(dshHome, 'session-labels', `web-${SHADOW}.json`), { force: true });
}
let shadowPid = null;
// 影子宿主和正式宿主共用 ~/.dsh/.credentials.yaml，启动期间会一遍遍拿它的写锁。强制结束影子宿主时它可能正持着锁，或者刚建好
// 锁文件还没写下进程号；宿主的锁实现不接管没写完整的空锁，之后正式宿主也写不了这个文件，网页登录鉴权会整段 503（12-13 出过）。
// 所以收尾时清一下：空锁、自己这个影子宿主留下的、持有者进程已经不在的，删掉；别的活进程持着的不动。
async function clearStaleCredentialsLock() {
  const lockPath = join(dshHome, '.credentials.yaml.lock');
  const readHolder = () => {
    if (!existsSync(lockPath)) return undefined;
    const text = readFileSync(lockPath, 'utf8').trim(), pid = Number(text);
    return text === '' || !Number.isInteger(pid) ? null : pid;
  };
  let holder = readHolder();
  if (holder === undefined) return 'absent';
  if (holder === null) {                              // 隔 300 毫秒再看一次，还没写完整就是没人认领的空锁
    await sleep(300);
    holder = readHolder();
    if (holder === undefined) return 'absent';
    if (holder === null) { rmSync(lockPath, { force: true }); return 'removed-empty'; }
  }
  const alive = () => { try { process.kill(holder, 0); return true; } catch { return false; } };
  if (holder === shadowPid || !alive()) { rmSync(lockPath, { force: true }); return holder === shadowPid ? 'removed-own' : 'removed-dead'; }
  return `held by ${holder}`;
}
/**
 * 影子 profile 用的配置补丁：不启动 MCP 服务器，停掉 dsh-credits。
 * 桌面配置里 basic-memory / playwright 两个 MCP 各要起一个进程；dsh-credits 每次启动都回放全部会话日志。
 * 侧栏的端到端都用不上，去掉后影子宿主起得快，也不拖累正在用的那台。
 */
function lightenPatch(from, to) {
  const text = readFileSync(from, 'utf8');
  const lines = text.split(/\r?\n/);
  const indentOf = line => line.length - line.trimStart().length;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const mcp = /^(\s+)- id: mcp-/.exec(lines[i]);
    if (mcp) {                                        // insert 段里的一个 MCP 条目：跳到缩进不比它深的下一行
      while (i + 1 < lines.length && !(lines[i + 1].trim() && indentOf(lines[i + 1]) <= mcp[1].length)) i++;
      continue;
    }
    out.push(lines[i]);
    // dsh-credits、dsh-browser-cdp 在影子宿主里停掉。
    // dsh-browser-cdp 一挂载就给共用状态发「停」（ego-browser --stop）并覆盖激活文件，会把正式宿主里正在跑的智能体浏览器停掉
    //（2026-12-13 出过，见 dsh-sidebar-browser-replacement）；侧栏端到端用不上它。
    const quiet = /^- id: (dsh-credits|dsh-browser-cdp)$/.exec(lines[i - 1]);
    if (quiet && lines[i] === '  name: ' + quiet[1]) out.push('  disabled: true');
  }
  // MCP 都删掉后 insert 段可能空了：空着不要
  for (let k = out.length - 1; k >= 0; k--) if (out[k] === '- insert:' && !(indentOf(out[k + 1] ?? '') > 2)) out.splice(k, 1);
  writeFileSync(to, out.join(text.includes('\r\n') ? '\r\n' : '\n'));
}
function prepareShadow() {
  removeShadow();
  mkdirSync(shadowDir, { recursive: true });
  for (const file of ['cordis.patch.yml', 'cordis.yml', 'package.json', 'pnpm-workspace.yaml', '.npmrc']) {
    const from = join(profileDir, file);
    if (!existsSync(from)) continue;
    if (file === 'cordis.patch.yml') lightenPatch(from, join(shadowDir, file));
    else copyFileSync(from, join(shadowDir, file));
  }
  if (!pluginDir) {
    const made = spawnSync('cmd', ['/c', 'mklink', '/J', modulesDir, join(profileDir, 'node_modules')], { encoding: 'utf8' });
    if (made.status !== 0) throw new Error('建 node_modules junction 失败: ' + made.stderr);
    return;
  }
  // 验指定目录里的插件：node_modules 做成真目录，条目逐个指回桌面 profile，只有这个插件指向给定目录
  const source = join(profileDir, 'node_modules');
  mkdirSync(modulesDir);
  for (const name of readdirSync(source)) {
    if (name === PLUGIN) continue;
    const from = join(source, name);
    if (statSync(from).isDirectory()) symlinkSync(from, join(modulesDir, name), 'junction');
    else copyFileSync(from, join(modulesDir, name));
  }
  symlinkSync(pluginDir, join(modulesDir, PLUGIN), 'junction');
  // 自检：这个条目解析后必须就是给定目录，否则验的还是线上那份
  const loaded = realpathSync(join(modulesDir, PLUGIN)), wanted = realpathSync(pluginDir);
  if (loaded !== wanted) throw new Error(`影子 profile 里的 ${PLUGIN} 解析到 ${loaded}，不是 ${wanted}`);
}
async function startHost() {
  const outPath = join(tmpdir(), `dsh-e2e-${process.pid}.log`);
  const out = [];
  // 宿主输出里有一行带令牌的地址：落盘时打码（内存里那份原样留着，下面取地址用），跑完见文件末尾的收尾
  const flush = (extra = []) => writeFileSync(outPath, Buffer.concat([...out, ...extra]).toString('utf8').replace(/token=\S+/g, 'token=<redacted>'));
  const child = spawn(process.execPath, [cli, '--profile', SHADOW, '--port', '0', '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  shadowPid = child.pid;
  child.stdout.on('data', chunk => { out.push(chunk); flush(); });
  child.stderr.on('data', chunk => { flush([chunk]); });
  const stop = () => { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); };
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const hit = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)/.exec(Buffer.concat(out).toString('utf8'));
    if (hit) return { url: hit[1], stop, outPath };
    if (child.exitCode !== null) break;
    await sleep(500);
  }
  stop();
  throw new Error('影子宿主没在 150 秒内就绪，日志: ' + outPath);
}

// ---------- 浏览器里的裁判与读取 ----------
const pad = n => String(n).padStart(2, '0');
const hhmm = ms => { const t = new Date(ms); return `${pad(t.getHours())}:${pad(t.getMinutes())}`; };

// Only this browser sees the test tag and timestamps. No POST or real label edits.
async function tagScenario(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 5000 } });
  const seeded = await seedSelection(context);
  await context.addInitScript(() => localStorage.setItem('youxia-session-labels:tidy', '1'));
  // 新浏览器存储里没有 folder.migrated 标记：第一次启用文件夹优先会把 groupBy 从单列表改成按工作区，
  // 测试自己会点「单列表」，别让迁移跟它抢（真实用户早就迁过了）。
  await context.addInitScript(() => localStorage.setItem('youxia-session-labels:folder.migrated', '1'));
  const page = await context.newPage();
  page.on('pageerror', error => console.log('PAGE-ERR', String(error).slice(0, 300)));
  page.on('console', message => { if (message.type() === 'error') console.log('CONSOLE-ERR', message.text().slice(0, 400)); });
  // 1.7.6 起分组（showInSidebar!==false，不带颜色、进左侧栏）和标签（showInSidebar===false，只上色）是两样东西
  const fixture = { id: 'tag-sort-test', name: '排序测试', color: '#4ADE80', icon: '▷', showInSidebar: true, showColor: false };
  const plain = { id: 'tag-group-test', name: '无色分组测试', color: '#F87171', icon: '🔧', showInSidebar: true, showColor: false };
  const hidden = { id: 'tag-hidden-test', name: '隐藏页签测试', color: '#60A5FA', showInSidebar: false, showColor: true };
  const colorTag = { id: 'tag-color-test', name: '颜色测试', color: '#4ADE80', icon: '', showInSidebar: false, showColor: true };
  const pickerTags = [
    ['一直跑', '▶', '#4ADE80', 'rgb(74, 222, 128)'],
    ['深度思考', '🧠', '#A78BFA', 'rgb(167, 139, 250)'],
  ];
  let expected = [], fixtureData, assignDelay = 0, heldId = null;
  const assigned = new Map();
  await page.route('**/youxia-session-labels/api', async route => {
    if (route.request().method() === 'POST') {
      const { op, sessionId, id, enabled } = route.request().postDataJSON();
      if (op !== 'assign' || !fixtureData || !expected.includes(sessionId) || ![fixture.id, plain.id, hidden.id].includes(id)) return route.abort();
      const tags = new Set(fixtureData.assignments[sessionId]);
      if (enabled) tags.add(id); else tags.delete(id);
      fixtureData.assignments[sessionId] = [...tags];
      assigned.set(sessionId, [...tags]);
      fixtureData.revision++;
      // 人为拖慢服务端：标签勾选必须当场变，不能等这次往返。
      if (assignDelay) await new Promise(resolve => setTimeout(resolve, assignDelay));
      return route.fulfill({ json: fixtureData });
    }
    if (route.request().method() !== 'GET') return route.abort();
    // 宿主中途没了（或收尾时被停掉）时 fetch 会抛；在路由回调里抛出去没人接，整个流程当场崩掉（同 scenario 的修法）
    let response, data;
    try { response = await route.fetch(); data = await response.json(); } catch { await route.abort().catch(() => {}); return; }
    if (!expected.length && data.sessions?.ready) {
      const pinned = new Set(data.sessions.pinned), archived = new Set(data.sessions.archived);
      // 真实库里可能有雪藏的会话（用户自己的）：雪藏的会被排到末尾并换掉时间显示，
      // 拿它们当排序样本会让断言不稳，所以选样本时直接跳过。
      const held = new Set(Object.entries(data.snoozes || {}).filter(([, until]) => until > Date.now()).map(([id]) => id));
      expected = data.sessions.items
        .filter(x => !x.blank && !archived.has(x.sessionId) && !pinned.has(x.sessionId) && !held.has(x.sessionId))
        .sort((a, b) => a.updatedAt - b.updatedAt).slice(0, 8).map(x => x.sessionId);
    }
    for (const [i, id] of expected.entries()) {
      data.sessions.items.find(x => x.sessionId === id).updatedAt = 1000 + i;
      data.assignments[id] = [fixture.id, colorTag.id];
    }
    for (const [i, [name, icon, color]] of pickerTags.entries()) {
      let tag = data.tags.find(tag => tag.name === name);
      if (!tag) data.tags.push(tag = { id: 'picker-' + i, name });
      Object.assign(tag, { icon, color, showInSidebar: true, showColor: false });
    }
    data.tags.unshift(plain, hidden, colorTag, fixture);
    data.appearance = 'tint';
    // 夹具只验「会话自己挂着的标签」：把真实库里的文件夹手动标签 / 会话覆盖清空，
    // 免得样本会话落在「手动维护标签的文件夹」里、有效标签被文件夹的盖住（1.7.11 起以文件夹为准）。
    data.folders = {};
    data.overrides = {};
    // 给一条不参与排序断言的会话造压制 + 原因：只验证悬浮卡片渲染，不动 expected 的行。
    if (expected.length) {
      const spare = data.sessions.items.find(x => !expected.includes(x.sessionId) && !x.blank);
      if (spare) {
        heldId = spare.sessionId;
        data.snoozes = { ...(data.snoozes || {}), [heldId]: Date.now() + 3600000 };
        data.notes = { ...(data.notes || {}), [heldId]: '测试压制原因' };
      }
    }
    if (expected.length) data.assignments[expected.at(-1)] = [plain.id];
    for (const [id, tags] of assigned) data.assignments[id] = tags;
    if (fixtureData) data.revision = Math.max(data.revision, fixtureData.revision);
    fixtureData = data;
    await route.fulfill({ response, json: data });
  });
  const sidebar = page.locator('.yxsl-shellbody');
  const rows = () => sidebar.locator('[data-row-key^="session:"]').evaluateAll(els => els.map(el => el.dataset.rowKey.slice(8)));
  const mode = () => page.evaluate(() => JSON.parse(localStorage.getItem('dsh.workspace.view.v5') || '{}').orderBy);
  try {
    mark('回归：开页面');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const tag = page.locator('.yxsl-railitem[title="排序测试"]');
    await tag.waitFor({ timeout: 45000 });
    // 页签先出现、会话列表后画：先等列表出来（按工作区分组时是工作区行，单列表时是会话行），否则下面的「切单列表」会扑空。
    await page.waitForFunction(() => document.querySelectorAll('[data-row-key^="workspace:"], [data-row-key^="session:"]').length > 0, null, { timeout: 60000 });
    if (expected.length < 3) throw new Error('Not enough fixture sessions');
    if (await page.locator('[data-row-key^="workspace:"]').count()) {
      mark('回归：视图选项 → 单列表');
      await page.getByLabel('视图选项').first().click();
      await page.getByText('单列表').first().click();
    }
    mark('回归：页面就绪');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('dsh.workspace.view.v5') || '{}').orderBy === 'yxsl-smart-sort');
    const track = tag.locator('.yxsl-activity');
    const geometry = await track.evaluate(bar => {
      const button = bar.parentElement.getBoundingClientRect(), icon = bar.previousElementSibling.getBoundingClientRect(), strip = bar.getBoundingClientRect();
      return { rail: bar.closest('.yxsl-railscroll').getBoundingClientRect().width, button: button.width, width: strip.width, height: strip.height,
        centered: Math.abs((strip.left + strip.right - icon.left - icon.right) / 2) < 0.5, belowIcon: strip.top >= icon.bottom,
        ratio: parseFloat(bar.firstElementChild.style.width), summary: bar.title };
    });
    // 进度条统计范围可能是 pinned（默认）：这个夹具分组里没有置顶会话时 summary 是「暂无会话」，只要比例在 0–100 内即可。
    check('标签栏加宽到 34px，图标居中，进度条可见范围加大', geometry.rail === 34 && geometry.button === 30 && geometry.width === 20 && geometry.height === 3 && geometry.centered && geometry.belowIcon && geometry.ratio >= 0 && geometry.ratio <= 100 && (geometry.summary.startsWith('正在运行') || geometry.summary === '暂无会话'), JSON.stringify(geometry));
    // No real turns or approvals are started: exercise the CSS in the actual rail
    // with a local SVG fixture. The adapter test covers status-driven mounting.
    const glyph = tag.locator('.yxsl-railglyph');
    await glyph.evaluate(el => el.insertAdjacentHTML('beforeend', '<svg data-status-fixture class="yxsl-running-ring" width="16" height="20"><circle cx="8" cy="10" r="7"/></svg><svg data-status-fixture class="yxsl-waiting-mark" width="8" height="8"></svg>'));
    const ring = glyph.locator('circle');
    const waitingMark = glyph.locator('.yxsl-waiting-mark[data-status-fixture]');
    const animation = () => ring.evaluate(el => getComputedStyle(el).animationName);
    const before = await animation();
    const waitingStyle = await waitingMark.evaluate(el => ({ animation: getComputedStyle(el).animationName, color: getComputedStyle(el).backgroundColor }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    check('运行边框慢转，等待角标静止，减少动态效果时都不动', before === 'yxsl-orbit' && waitingStyle.animation === 'none' && waitingStyle.color === 'rgb(251, 191, 86)' && await animation() === 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await glyph.locator('[data-status-fixture]').evaluateAll(els => els.forEach(el => el.remove()));
    await tag.click();
    await page.waitForFunction(ids => {
      const shown = [...document.querySelectorAll('.yxsl-shellbody [data-row-key^="session:"]')].map(el => el.dataset.rowKey.slice(8));
      return ids.every(id => shown.includes(id));
    }, expected.slice(0, -1));
    const coloredIds = expected.slice(0, -1);
    const selected = (await rows()).filter(id => coloredIds.includes(id));
    const orderBy = await mode();
    check('标签页：点选后保留智能排序，行序仍旧到新', orderBy === 'yxsl-smart-sort' && selected.join() === coloredIds.join(), '模式='+orderBy+'；'+selected.length+' 条测试会话');
    // 2026-12-09：用户要求「完全鲜艳」，标题直接用标签本色，不再做同色系深浅变化。
    const titleColors = () => sidebar.locator('.yxsl-title-color').evaluateAll(els => els.map(el => getComputedStyle(el).color));
    const shades = new Set(await titleColors());
    const fixtureRgb = 'rgb(74, 222, 128)';
    check('颜色标签的标题就是标签本色（不做深浅混色）', shades.size === 1 && shades.has(fixtureRgb), [...shades].join(' / ') || '没有染色标题');
    const rail = await page.locator('.yxsl-railitem').evaluateAll(els => els.map(el => el.title));
    check('侧栏只显示分组（group），不显示颜色标签（label）', !rail.includes(hidden.name) && !rail.includes(colorTag.name) && rail.includes(plain.name) && rail.includes(fixture.name));
    await page.locator('.yxsl-railitem[title="无色分组测试"]').click();
    const plainRow = sidebar.locator('[data-row-key="session:' + expected.at(-1) + '"]');
    await plainRow.waitFor();
    check('无色分组仍可过滤，不染标题也不退出智能排序', (await plainRow.locator('.yxsl-title-color').count()) === 0 && (await mode()) === 'yxsl-smart-sort');
    const picker = page.locator('.yxsl-tagpicker');
    const button = plainRow.locator('.yxsl-row-action');
    await plainRow.hover();
    await button.click({ timeout: 5000 });
    await picker.waitFor({ timeout: 5000 });
    const item = name => picker.getByRole('menuitemcheckbox', { name, exact: true });
    const checkedOf = name => item(name).evaluate(el => el.getAttribute('aria-checked'));
    // 悬停验证放到最后：那时视图会切到「全部」，被压制的会话才在列表里。
    assignDelay = 1500;
    const started = Date.now();
    await item(hidden.name).click({ timeout: 5000 });
    const instant = await checkedOf(hidden.name);
    const elapsed = Date.now() - started;
    assignDelay = 0;
    check('勾选标签当场生效，不等服务端往返', instant === 'true' && elapsed < 900, elapsed + 'ms；服务端故意延迟 1500ms');
    // 服务端回来以后勾还必须还在（乐观叠加被真实结果接管，不能弹回去）。
    await page.waitForFunction(name => [...document.querySelectorAll('.yxsl-tagpicker [role="menuitemcheckbox"]')]
      .some(el => (el.textContent || '').includes(name) && el.getAttribute('aria-checked') === 'true'), hidden.name, { timeout: 10000 });
    check('服务端返回后勾选状态保持', true, '叠加已由服务端结果接管');
    // 还原：把这次测试勾上去的标签取消，后续断言仍从原始状态开始。
    await item(hidden.name).click({ timeout: 5000 });
    await page.waitForFunction(name => [...document.querySelectorAll('.yxsl-tagpicker [role="menuitemcheckbox"]')]
      .some(el => (el.textContent || '').includes(name) && el.getAttribute('aria-checked') === 'false'), hidden.name, { timeout: 10000 });
    const icons = await picker.getByRole('menuitemcheckbox').evaluateAll(rows => rows.map(row => {
      const slot = row.querySelector('.yxsl-filtericon');
      return !!slot?.querySelector('svg, .yxsl-tag-glyph');
    }));
    const wrench = await item(plain.name).locator('.yxsl-tag-glyph').textContent();
    const fallback = await item(hidden.name).locator('.yxsl-filtericon svg').count();
    // 两栏：左「分组」右「标签」，两栏各自多选。
    const cols = await picker.evaluate(el => {
      const groups = [...el.querySelectorAll('[role="group"]')].map(g => ({
        label: g.getAttribute('aria-label'),
        rows: g.querySelectorAll('[role="menuitemcheckbox"]').length,
      }));
      return groups;
    });
    check('弹层分成「分组」和「标签」两栏', cols.length === 2 && cols[0].label === '分组' && cols[1].label === '标签' && cols.every(c => c.rows > 0), JSON.stringify(cols));
    check('会话标签弹层每行都有图标，已有图标优先，不影响侧栏开关', icons.length > 0 && icons.every(Boolean) && wrench === plain.icon && fallback === 1,
      icons.filter(Boolean).length + '/' + icons.length + ' 个标签行');
    const symbols = await Promise.all(pickerTags.map(async ([name, , , color]) => {
      const svg = await item(name).locator('.yxsl-filtericon svg').evaluate(el => ({
        shape: el.querySelector('path').getAttribute('d'), color: getComputedStyle(el).color,
        size: [el.getBoundingClientRect().width, el.getBoundingClientRect().height],
      }), undefined, { timeout: 5000 });
      const rail = await page.locator('.yxsl-railitem[title="' + name + '"] .yxsl-tag-symbol').evaluate(el => ({
        shape: el.querySelector('path').getAttribute('d'), color: getComputedStyle(el).color, size: el.getBoundingClientRect().width,
      }), undefined, { timeout: 5000 });
      return { ...svg, matches: svg.color === color && svg.size.join() === '16,16' && rail.shape === svg.shape && rail.color === color && rail.size === 14 };
    }));
    check('一直跑和深度思考在侧栏与会话弹层分别显示播放键和大脑', symbols.every(item => item.matches) && symbols[0].shape !== symbols[1].shape);
    await item(fixture.name).click({ timeout: 5000 });
    await picker.getByRole('menuitemcheckbox', { name: fixture.name, checked: true }).waitFor({ timeout: 5000 });
    await item(hidden.name).click({ timeout: 5000 });
    await picker.getByRole('menuitemcheckbox', { name: hidden.name, checked: true }).waitFor({ timeout: 5000 });
    await item(fixture.name).click({ timeout: 5000 });
    await picker.getByRole('menuitemcheckbox', { name: fixture.name, checked: false }).waitFor({ timeout: 5000 });
    check('开一次浮层可连续加两个标签、取消一个', (assigned.get(expected.at(-1)) || []).join() === [plain.id, hidden.id].join());
    await page.getByRole('menuitem', { name: '完成', exact: true }).click({ timeout: 5000 });
    await picker.waitFor({ state: 'hidden', timeout: 5000 });
    await plainRow.click({ button: 'right', timeout: 5000 });
    await page.getByRole('menuitem', { name: '标签', exact: true }).click({ timeout: 5000 });
    await picker.getByRole('menuitemcheckbox', { name: hidden.name, checked: true }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden', timeout: 5000 });
    check('完成和 Esc 能关闭；右键重开保留已勾选标签', true);

    // 光标移出弹层就收起。
    await plainRow.hover();
    await plainRow.locator('.yxsl-row-action').click({ timeout: 5000 });
    await picker.waitFor({ timeout: 5000 });
    await page.mouse.move(5, 5);
    await picker.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    check('光标移出标签框就收起', !(await picker.isVisible().catch(() => false)));

    // 悬停卡片：切到「全部」视图，让那条被压制的会话渲染出来，再把鼠标停上去。
    await page.locator('.yxsl-railitem[title="全部"]').click();
    const heldRow = sidebar.locator('[data-row-key="session:' + heldId + '"]');
    await heldRow.waitFor({ timeout: 10000 });
    await heldRow.locator('[class*="title"]').first().hover().catch(() => heldRow.hover());
    await sleep(1500);
    // 悬浮卡片是宿主从 `sidebar.session.row.hover` 插槽渲染到 body 的，不在行元素里面。
    const hoverText = await page.evaluate(() => {
      const card = document.querySelector('.yxsl-hover');
      return card ? card.textContent.replace(/\s+/g, ' ').trim() : null;
    }).catch(() => null);
    check('会话悬浮卡片里能看到雪藏标志和原因', !!hoverText && hoverText.includes('测试压制原因') && (hoverText.includes('解锁') || hoverText.includes('压制')), hoverText || '没找到悬浮卡片');
  } finally { await noNewSession(page, seeded, '回归这一段'); await context.close(); }
}

async function scenario(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 7000 } });
  const seeded = await seedSelection(context);
  // 一加载就开着智能排序
  await context.addInitScript(() => { try { localStorage.setItem('youxia-session-labels:tidy', '1'); } catch {} });
  const page = await context.newPage();
  const posted = [];
  // 前半段把快照里「宿主置顶顺序排第一的那个会话」改成最新：规则要把它排到置顶块后面。
  // 只改这个隔离页面读到的数据，不写任何东西——确定性地验「置顶块在页面里直接换成规则顺序」。
  let forceReorder = true;
  await page.route('**/youxia-session-labels/api', async route => {
    const req = route.request();
    if (req.method() === 'GET' && forceReorder) {
      // 宿主中途没了（或收尾时被停掉）时 fetch 会直接抛。在路由回调里抛出去没人接，整个流程当场崩掉，finally 里的
      // 停宿主、拆影子 profile 都跑不到（2026-12-17 出过一次：影子目录和网页地址文件留在盘上）。这里接住、断开这条请求就算了。
      let res, json;
      try { res = await route.fetch(); json = await res.json(); } catch { await route.abort().catch(() => {}); return; }
      const first = json.sessions && json.sessions.items.find(item => item.sessionId === (json.sessions.pinned || [])[0]);
      if (first) first.updatedAt = Date.now();
      await route.fulfill({ response: res, json });
      return;
    }
    if (req.method() === 'POST') posted.push(JSON.parse(req.postData() || '{}').op);
    await route.continue();
  });
  page.on('pageerror', error => console.log('PAGE-ERR', String(error).slice(0, 160)));
  // React 渲染报错会被错误边界接住、不冒泡成 pageerror，只打在控制台：必须一并抓，否则侧栏空了也看不到原因。
  page.on('console', message => { if (message.type() === 'error') console.log('CONSOLE-ERR', message.text().slice(0, 400)); });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-row-key^="session:"]', { timeout: 120000 });
  // 新浏览器默认按工作区分组：切到单列表
  if (await page.$$eval('[data-row-key^="workspace:"]', els => els.length)) {
    await page.getByLabel('视图选项').first().click();
    await page.getByText('单列表').first().click();
    await sleep(1500);
  }
  // API 调用从页面内发（页面带登录态；脚本在页面外直连会被 webserver 回 401）
  const api = command => page.evaluate(async body => {
    const res = await fetch('/youxia-session-labels/api', { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return res.json();
  }, command || null);
  const rows = () => page.$$eval('[data-row-key^="session:"]', els => els.map(e => e.getAttribute('data-row-key').slice(8)));
  const rowText = id => page.$eval(`[data-row-key="session:${id}"]`, el => el.innerText.replace(/\s+/g, ' ').trim()).catch(() => null);
  // 行上官方的相对时间元素（雪藏期间应被换成解锁时间）
  const timeInfo = id => page.$eval(`[data-row-key="session:${id}"]`, el => {
    const time = el.querySelector('[class*="timestamp"]') || el.querySelector('[class*="Rows_time"]');
    return time ? { text: time.textContent.trim(), display: getComputedStyle(time).display } : null;
  }).catch(() => null);
  const label = id => page.$eval(`[data-yxsl-snooze="${id}"]`, el => el.textContent).catch(() => null);
  // 图标跟着页面的下一次重绘出来；机器满载时重绘会晚几百毫秒。只查一次就判的话会误报（12-13 满载时出过一次），所以最多等 4 秒
  const releasedBadge = async id => {
    for (const until = Date.now() + 4000; ; await sleep(100)) {
      if (await page.$(`[data-yxsl-released="${id}"]`).then(el => !!el).catch(() => false)) return true;
      if (Date.now() >= until) return false;
    }
  };

  // 裁判公式（独立于插件实现，按 docs/snooze.md）。侧栏的实时状态（等你回答 / 回合进行中）裁判读不到，隔离宿主里也没有。
  // 同一条规则分别用在置顶的和非置顶的会话上：没在跑的（旧→新）→ 被雪藏（先解锁在前）→ 等待中。
  const oracle = (state, dom) => {
    const now = Date.now(), rendered = new Set(dom);
    const items = state.sessions.items.filter(item => !item.blank && rendered.has(item.sessionId));
    const pinned = new Set(state.sessions.pinned);
    const waitTag = state.tags.find(tag => tag.name.trim() === '等待中');
    const isWaiting = id => !!waitTag && (state.assignments[id] || []).includes(waitTag.id);
    const byStale = (a, b) => (a.updatedAt - b.updatedAt) || (a.sessionId < b.sessionId ? -1 : 1);
    const snoozes = state.snoozes || {};
    const held = item => !isWaiting(item.sessionId) && snoozes[item.sessionId] > now;
    const rank = pool => [
      ...pool.filter(item => !isWaiting(item.sessionId) && !(snoozes[item.sessionId] > now)).sort(byStale),
      ...pool.filter(held).sort((a, b) => (snoozes[a.sessionId] - snoozes[b.sessionId]) || byStale(a, b)),
      ...pool.filter(item => isWaiting(item.sessionId)).sort(byStale),
    ].map(item => item.sessionId);
    const free = items.filter(item => !pinned.has(item.sessionId));
    const idle = item => !isWaiting(item.sessionId) && !(snoozes[item.sessionId] > now);
    return {
      pinned, pinnedOrder: rank(items.filter(item => pinned.has(item.sessionId))), expected: rank(free),
      snoozed: free.filter(held).map(item => item.sessionId), idle: free.filter(idle).sort(byStale).map(item => item.sessionId),
    };
  };
  const titleOf = (state, id) => { const item = state.sessions.items.find(x => x.sessionId === id); return (item && (item.title || id)) || id; };
  const snap = async () => { const state = await api(); const dom = await rows(); return { state, dom, o: oracle(state, dom) }; };
  const diff = ({ state, dom, o }) => {
    const known = new Set(state.sessions.items.map(item => item.sessionId));
    const got = dom.filter(id => known.has(id) && !o.pinned.has(id));
    const exp = o.expected;
    let i = 0;
    while (i < got.length && i < exp.length && got[i] === exp[i]) i++;
    return (i >= got.length && i >= exp.length) ? null : `第 ${i} 行起：DOM [${got.slice(Math.max(0, i - 1), i + 3).map(id => titleOf(state, id)).join(' , ')}] 期望 [${exp.slice(Math.max(0, i - 1), i + 3).map(id => titleOf(state, id)).join(' , ')}]`;
  };

  await sleep(12000);                                   // 等几轮 5 秒轮询
  let s = await snap();
  check('智能排序：置顶 → 没在跑的（旧→新）→ 正在跑 → 雪藏 → 等待中', !diff(s), diff(s) || `非置顶 ${s.o.expected.length} 行与裁判公式一致`);
  // 置顶块：在页面里直接换成规则顺序，不发重排请求、不动宿主的置顶记录
  const domPinned = s.dom.filter(id => s.o.pinned.has(id));
  const hostPinned = s.state.sessions.pinned.filter(id => s.o.pinnedOrder.includes(id));
  check('置顶块按规则排在页面里直接生效，且不发任何重排请求',
    domPinned.join('|') === s.o.pinnedOrder.join('|') && (hostPinned.length < 2 || domPinned.join('|') !== hostPinned.join('|')) && !posted.includes('arrangePins'),
    `页面里 [${domPinned.map(id => titleOf(s.state, id)).join(' , ')}]；宿主的置顶顺序是 [${hostPinned.map(id => titleOf(s.state, id)).join(' , ')}]；发过的请求 ${posted.join(',') || '无'}`);
  // 静止时不该抖：连采 2 秒多，行序必须一次都不变
  const seen = new Set();
  for (let i = 0; i < 15; i++) { seen.add((await rows()).join('|')); await sleep(150); }
  check('静止时行序不抖（2 秒多内连采 15 次，行序完全相同）', seen.size === 1, `出现过 ${seen.size} 种行序`);
  forceReorder = false;
  await sleep(7000);                                    // 等一轮轮询，数据回到真实的

  // 两个测试对象：普通段里最旧的，和中间的一个
  s = await snap();
  const plain = s.o.idle;
  if (plain.length < 3) { check('有可用的普通会话做测试对象', false, `只有 ${plain.length} 个`); await context.close(); return; }
  const [A, B] = [plain[0], plain[Math.floor(plain.length / 2)]];
  // 测试对象身上可能已有「刚解除」标记（比如用户自己的雪藏刚到期）：先记下原值，收尾时原样还原
  const releasedBefore = { [A]: s.state.released?.[A], [B]: s.state.released?.[B] };
  const timeBefore = await timeInfo(A);
  const untilA = Date.now() + 20000, untilB = Date.now() + 60000;
  await api({ op: 'snooze', sessionId: A, until: untilA });
  await api({ op: 'snooze', sessionId: B, until: untilB });
  await api({ op: 'note', sessionId: A, text: '测试压制原因' });
  await sleep(7000);
  s = await snap();
  check('被雪藏的沉到普通段之后，并按解锁时间先后排', !diff(s), diff(s) || `A=${titleOf(s.state, A)}（先解锁）B=${titleOf(s.state, B)}`);
  // 进度条按当前统计范围（progress）写说明：pinned = 只算置顶会话；active = 已雪藏 N 条不计入；all = 含雪藏。
  const bar = await page.locator('.yxsl-railitem[title="全部"] .yxsl-activity').getAttribute('title').catch(() => '');
  const heldCount = Object.values(s.state.snoozes || {}).filter(until => until > Date.now()).length;
  const scope = s.state.progress || 'pinned';
  const suffix = scope === 'all' ? '，含雪藏' : scope === 'pinned' ? '，只算置顶会话' : (heldCount ? '，已雪藏 ' + heldCount + ' 条不计入' : '');
  check('进度条统计范围「' + scope + '」的说明对', !!bar && (!suffix || bar.includes(suffix)) && (scope !== 'active' || !bar.includes('只算置顶会话')), bar || '没找到');
  const labelA = await label(A);
  check('雪藏期间行上写了解封时间（带锁图标）', !!labelA && labelA.includes(hhmm(untilA)) && labelA.includes('解锁') && (await page.$(`[data-yxsl-snooze="${A}"] svg`)) !== null, labelA || '没找到');
  const pillTitle = await page.$eval(`[data-yxsl-snooze="${A}"]`, el => el.getAttribute('title')).catch(() => '');
  check('雪藏原因只出现在悬浮提示里', !!pillTitle && pillTitle.includes('测试压制原因') && !(labelA || '').includes('测试压制原因'), pillTitle || '没找到');
  // 悬浮卡片用的是和行上同一个 SnoozePill 组件，原因来自 state.notes（见 tagScenario 的共享组件检查）。
  const timeHeld = await timeInfo(A);
  check('雪藏期间原来的相对时间换成了解锁时间', !!timeHeld && timeHeld.display === 'none', timeHeld ? `时间元素「${timeHeld.text}」display=${timeHeld.display}` : '没找到时间元素');

  // 到点回位：到点之前裁判仍把它算雪藏、行序也一致，所以要等「裁判不再算它雪藏」之后再比
  while (Date.now() < untilA - 1500) await sleep(100);
  let back = null;
  const limit = untilA + 6000;
  while (Date.now() < limit) {
    s = await snap();
    if (!s.o.snoozed.includes(A) && !diff(s)) { back = Date.now() - untilA; break; }
    await sleep(100);
  }
  check('到期后及时回位（适时演算）', back !== null && back < 1500, back === null ? '超时' : `到点后 ${back}ms`);
  check('回位后：解封时间消失、相对时间恢复', (await label(A)) === null && (await timeInfo(A))?.display !== 'none');
  check('到期解除后、还没回话：行上挂「刚解除」图标', await releasedBadge(A));
  s = await snap();
  check('宿主把到期的雪藏搬进了 released', s.state.snoozes[A] === undefined && typeof s.state.released[A] === 'number');
  check('另一个还压着，行上仍有解封时间', s.o.snoozed.includes(B) && (await label(B)) !== null);

  // 手动解除
  await api({ op: 'unsnooze', sessionId: B });
  let backB = false;
  for (const until = Date.now() + 8000; Date.now() < until;) { s = await snap(); if (!s.o.snoozed.includes(B) && !diff(s)) { backB = true; break; } await sleep(200); }
  check('手动解除后恢复排序', backB, diff(s) || '');
  check('手动解除后、还没回话：行上挂「刚解除」图标', await releasedBadge(B));
  await noNewSession(page, seeded, '回归这一段');
  await context.close();
  return [A, B, releasedBefore];
}

/**
 * 文件夹优先（按工作区分组的真实侧栏）。只读：不发任何写请求，不改标签库。
 * 裁判公式独立于插件实现：文件夹落在它里面最靠前的那一段（置顶 → 没在跑的 → 被雪藏的），同一段里越久没动的在前，
 * 没有可见会话的文件夹都排在有会话的后面。隔离宿主里没有在跑的会话，也没有「等待中」标签，这两段验不到。
 */
async function folderScenario(browser, url) {
  mark('文件夹优先：开页面');
  const context = await browser.newContext({ viewport: { width: 1400, height: 9000 } });
  const seeded = await seedSelection(context);
  await context.addInitScript(() => { try { localStorage.setItem('youxia-session-labels:tidy', '1'); } catch {} });
  const page = await context.newPage();
  const posted = [];
  // 1.7.0 那一段要临时改页面看到的数据：只在这个浏览器发出的请求的返回里改，不写宿主，真实标签库不动。
  // 客户端只认「修订号变大」的快照，所以改写时把修订号往上抬。
  let override = null;
  await page.route('**/youxia-session-labels/api', async route => {
    const req = route.request();
    if (req.method() === 'POST') posted.push(JSON.parse(req.postData() || '{}').op);
    if (req.method() === 'GET' && override) {
      const response = await route.fetch(), data = await response.json();
      override(data);
      await route.fulfill({ response, json: data });
      return;
    }
    await route.continue();
  });
  page.on('pageerror', error => console.log('PAGE-ERR', String(error).slice(0, 160)));
  page.on('console', message => { if (message.type() === 'error') console.log('CONSOLE-ERR', message.text().slice(0, 400)); });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-row-key^="workspace:"]', { timeout: 120000 });
  const api = () => page.evaluate(async () => (await fetch('/youxia-session-labels/api')).json());
  // 悬停「全部」展开的飞出层（1.7.6 起）：等我 / 在跑 / 无任务 / 未打标 / 无分组 / 各分组都在这里；左侧页签条只剩 全部、无分组、各分组。
  const flyClick = async title => {
    await page.mouse.move(5, 5);
    await sleep(80);
    await page.locator('.yxsl-railitem[title="全部"]').hover();
    await sleep(250);
    const found = await page.evaluate(title => {
      const el = [...document.querySelectorAll('.yxsl-railflyitem')].find(item => item.querySelector('.yxsl-railflyname')?.textContent === title);
      if (!el) return false;
      el.click();
      return true;
    }, title);
    if (!found) throw new Error('飞出层里找不到「' + title + '」');
    await sleep(1500);
  };
  // 官方把分组键（工作区 id；未分组是空串）写在 data-row-key 上。被藏起来的行是 display:none，offsetParent 为 null。
  // dots / tinted / tagged / colored / tagColor：文件夹行上的标签（标题后的色点、标题和文件夹图标按主标签着色）
  // icons / icon*：行上的图标组（1.6.0）。mark：行上完整的说明文字（只在悬停提示里，不画出来）
  const dom = () => page.$$eval('[data-row-key^="workspace:"]', els => els.map(el => {
    const title = el.querySelector(':scope > span > span[class*="title"]') || el.querySelector(':scope > span:nth-of-type(3) > span');
    const icons = el.querySelector(':scope > .yxsl-ficons');
    return {
      key: el.getAttribute('data-row-key').slice(10),
      shown: el.offsetParent !== null,
      mark: el.getAttribute('data-yxsl-fold'),
      icons: el.getAttribute('data-yxsl-ficons'),
      iconCount: icons ? icons.querySelectorAll('.yxsl-ficon').length : 0,
      iconAt: icons ? [...el.children].indexOf(icons) : -1,
      childCount: el.children.length,
      iconTitle: icons ? icons.title : '',
      iconColor: icons ? getComputedStyle(icons).color : '',
      folderColor: getComputedStyle(el.querySelector(':scope > span:first-child')).color,
      titleColor: title ? getComputedStyle(title).color : '',
      colored: el.classList.contains('yxsl-foldcolor'),
      tagColor: el.style.getPropertyValue('--yxsl-color') || '',
      legacy: el.hasAttribute('data-yxsl-foldstate') || el.hasAttribute('data-yxsl-foldpin') || getComputedStyle(el, '::after').content !== 'none'
        || getComputedStyle(el.querySelector(':scope > span:first-child')).opacity !== '1',
      expanded: el.getAttribute('aria-expanded') === 'true',
      dots: title ? Number(title.style.getPropertyValue('--yxsl-ntags') || 0) : -1,
      tinted: title ? title.classList.contains('yxsl-title-color') : null,
      tagged: title ? title.classList.contains('yxsl-foldtags') : null,
    };
  }));
  await sleep(12000);
  const state = await api();
  const now = Date.now(), pinned = new Set(state.sessions.pinned || []);
  const held = id => (state.snoozes?.[id] || 0) > now;
  // 文件夹自己那一层（1.4.0）：自己置顶的排最前（段号 -1），自己雪藏的落在「雪藏」段、里面的会话都算雪藏
  const own = ws => state.folders?.[ws] || {};
  const ownHeld = ws => (own(ws).snooze || 0) > now;
  // 工作区在归属表里第一次出现的序号：同一段、同一时间戳时按它保持原来的相对顺序。seats：每个文件夹里的可见会话
  const firstIndex = new Map(), folders = new Map(), seats = {};
  for (const [sessionId, ws] of Object.entries(state.sessions.workspaceOf || {})) {
    if (!firstIndex.has(ws)) firstIndex.set(ws, firstIndex.size);
    const item = state.sessions.items.find(entry => entry.sessionId === sessionId);
    if (!item) continue;
    (seats[ws] || (seats[ws] = [])).push(sessionId);
    const slot = folders.get(ws) || { band: 9, at: Infinity, total: 0, held: 0 };
    slot.total++;
    if (held(sessionId) || ownHeld(ws)) slot.held++;
    const band = own(ws).pinned === true ? -1 : ownHeld(ws) || held(sessionId) ? 3 : pinned.has(sessionId) ? 0 : 1;
    if (band < slot.band || (band === slot.band && item.updatedAt < slot.at)) { slot.band = band; slot.at = item.updatedAt; }
    folders.set(ws, slot);
  }
  const oracle = [...folders.entries()].filter(([, slot]) => slot.total)
    .sort((a, b) => a[1].band - b[1].band || (a[1].band === -1 ? 0 : a[1].at - b[1].at) || firstIndex.get(a[0]) - firstIndex.get(b[0]))
    .map(([ws]) => ws);
  const total = key => folders.get(key)?.total || 0;
  const allHeld = key => !ownHeld(key) && !!total(key) && folders.get(key).held === total(key);
  const nameOf = key => key.slice(0, 8) + (folders.get(key)?.total ? '' : '(空)');
  // ── 1.6.0「定时」「目标」两个图标的裁判数据：只读两份本机文件，不经过页面，不改任何东西 ──
  // 定时任务表（storages/schedule.json）：状态 active 的任务，投递到某个会话的算在那个会话头上；
  // 「每次新建会话」的算在它新建的那个目录对应的工作区头上。暂停、结束的不算（和官方会话行上的定时记号同口径）。
  // 会话摘要缓存（storages/session_projcache/sessions/<会话号>.json）：goal 的阶段不是 complete 的 = 没跑完的目标。
  const pathKey = path => String(path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const byPath = new Map(Object.entries(state.sessions.workspaces || {}).filter(([, item]) => item?.path).map(([id, item]) => [pathKey(item.path), id]));
  const scheduledSessions = new Set(), scheduledFolders = new Set();
  try {
    const book = JSON.parse(readFileSync(join(dshHome, 'storages', 'schedule.json'), 'utf8'));
    const table = book.tables?.tasks || {};
    for (const raw of Array.isArray(table) ? table : Object.values(table)) {
      const task = raw?.value || raw, target = task?.target;
      if (task?.status !== 'active' || !target) continue;
      if (target.kind === 'session' && target.sessionId) scheduledSessions.add(target.sessionId);
      else if (target.create?.cwd && byPath.has(pathKey(target.create.cwd))) scheduledFolders.add(byPath.get(pathKey(target.create.cwd)));
    }
  } catch { /* 读不到定时任务表就当没有定时任务 */ }
  const openGoals = new Set();
  try {
    const dir = join(dshHome, 'storages', 'session_projcache', 'sessions');
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const current = JSON.parse(readFileSync(join(dir, name), 'utf8'))?.record?.rows?.goal?.val?.current;
      if (current?.goal?.phase && current.goal.phase !== 'complete') openGoals.add(name.slice(0, -5));
    }
  } catch { /* 读不到摘要缓存就当没有目标 */ }
  const scheduledIn = key => (seats[key] || []).filter(id => scheduledSessions.has(id)).length + (scheduledFolders.has(key) ? 1 : 0);
  const goalsIn = key => (seats[key] || []).filter(id => openGoals.has(id)).length;
  // 行上应该有哪几个图标。隔离宿主里没有在跑、等用户处理的会话，所以不会有 wait / run：
  // 自己雪藏的「雪藏」排最前 → 会话数 → 定时 → 目标 → 整份都被雪藏的「雪藏」 → 自己置顶的图钉
  const markOf = key => {
    const out = [];
    if (ownHeld(key)) out.push('held');
    if (total(key)) out.push('count');
    if (scheduledIn(key)) out.push('sched');
    if (goalsIn(key)) out.push('goal');
    if (allHeld(key)) out.push('held');
    if (own(key).pinned === true) out.push('pin');
    return out;
  };
  const titled = key => state.sessions.workspaces?.[key]?.title || nameOf(key);

  const rows = await dom();
  const real = rows.filter(row => row.key !== '');
  const withSessions = real.filter(row => total(row.key));
  const gotOrder = withSessions.map(row => row.key).join('|'), wantOrder = oracle.join('|');
  const at = (() => { let i = 0; while (i < withSessions.length && i < oracle.length && withSessions[i].key === oracle[i]) i++; return i; })();
  check('文件夹和会话同一条阶梯：置顶 → 没在跑的（旧→新）→ 雪藏的', gotOrder === wantOrder,
    gotOrder === wantOrder ? `有会话的文件夹 ${oracle.length} 个；雪藏到整份都压住的 ${withSessions.filter(row => ownHeld(row.key) || allHeld(row.key)).length} 个`
      : `第 ${at} 个起：页面 [${withSessions.slice(Math.max(0, at - 1), at + 3).map(row => nameOf(row.key)).join(' , ')}] 期望 [${oracle.slice(Math.max(0, at - 1), at + 3).map(nameOf).join(' , ')}]`);
  const last = real.map(row => total(row.key) ? real.indexOf(row) : -1).reduce((m, v) => Math.max(m, v), -1);
  check('没有可见会话的文件夹都排在有会话的后面', real.slice(last + 1).every(row => !total(row.key)),
    `文件夹 ${real.length} 个，其中空的 ${real.filter(row => !total(row.key)).length} 个`);
  // 行上画的是图标（1.6.0），文字只留在悬停提示里。说明文字和图标要互相对得上：自己雪藏的以「雪藏」开头、带解锁时间；整份被雪藏的带「全部雪藏」
  const wrongMark = real.filter(row => {
    const expect = markOf(row.key), text = row.mark || '';
    return row.icons !== (expect.join(' ') || null)
      || ownHeld(row.key) !== text.startsWith('雪藏')
      || allHeld(row.key) !== text.includes('全部雪藏')
      || (ownHeld(row.key) && !/ 解锁|永久/.test(text))
      || !!total(row.key) !== text.includes(total(row.key) + ' 个会话')
      || own(row.key).pinned === true !== text.includes('已置顶');
  });
  const hasIcon = name => real.filter(row => (row.icons || '').split(' ').includes(name));
  check('文件夹行上的图标：有会话的带会话数；整份都被雪藏的、自己雪藏的带雪藏图标（自己雪藏的排最前）；自己置顶的带图钉；其余什么都不画', !wrongMark.length,
    wrongMark.slice(0, 3).map(row => `${nameOf(row.key)} 页面「${row.icons || '无'}」应为「${markOf(row.key).join(' ') || '无'}」`).join('；')
      || `带图标的文件夹 ${real.filter(row => row.icons).length} 个（雪藏 ${hasIcon('held').length}、图钉 ${hasIcon('pin').length}）`);
  const shaped = real.filter(row => {
    if ((row.iconCount > 0) !== !!row.icons) return true;
    if (!row.icons) return false;
    return row.iconCount !== row.icons.split(' ').length || row.iconAt !== row.childCount - 2 || row.iconTitle !== row.mark;
  });
  const iconColors = new Set(real.filter(row => row.icons).map(row => row.iconColor));
  check('图标组是插进行里的一个节点、在官方的操作按钮前面；一个图标一小格；悬停说明和图标对得上；所有图标组是同一个中性色', !shaped.length && iconColors.size <= 1,
    shaped.slice(0, 3).map(row => `${nameOf(row.key)} ${row.iconCount} 个 / 排第 ${row.iconAt}（共 ${row.childCount}）`).join('；') || `颜色 ${[...iconColors].join(' / ') || '（页面上没有图标组）'}`);
  check('行上不再有状态文字、状态配色、雪藏时图标变淡、图钉字符（旧版本的一样都不留）', real.every(row => !row.legacy),
    `还带着的 ${real.filter(row => row.legacy).length} 个`);
  // 这两项在真实数据上验没验到：本机 2026-12-18 有 4 条生效的定时任务、6 个没跑完的目标；哪一项是 0 就只是「没有可验的」，不算对错
  mark(`「定时」：生效的任务投递到 ${scheduledSessions.size} 个会话${scheduledFolders.size ? `、${scheduledFolders.size} 个目录里会新建会话` : ''}；页面上带时钟的文件夹 ${hasIcon('sched').length} 个${hasIcon('sched').length ? '：' + hasIcon('sched').map(row => titled(row.key)).join('、') : ''}`);
  const visibleIds = new Set(Object.values(seats).flat());
  mark(`「目标」：没跑完的目标在 ${[...openGoals].filter(id => visibleIds.has(id)).length} 个可见会话上；页面上带靶心的文件夹 ${hasIcon('goal').length} 个${hasIcon('goal').length ? '：' + hasIcon('goal').map(row => titled(row.key)).join('、') : ''}`);
  // 需要注意的文件夹（行上有在跑 / 等你的图标）自己展开是应该的；此外最多只该有「当前打开的会话」所在的那个（官方启动恢复时会展开它，
  // 它是哪种文件夹都由官方决定，不算插件的）
  const expanded = real.filter(row => row.expanded);
  const unexplained = expanded.filter(row => !/在跑|等你/.test(row.mark || ''));
  check('不需要注意的文件夹不替用户展开（最多只有官方为当前会话展开的那一个）', unexplained.length <= 1 && !expanded.some(row => (allHeld(row.key) || ownHeld(row.key)) && !unexplained.includes(row)),
    `展开着的：${expanded.map(row => nameOf(row.key) + (row.mark ? '「' + row.mark + '」' : '')).join(' , ') || '无'}`);

  // 点一个有会话的标签页签：只有「自己里面有命中会话」的文件夹留着（当前空白「新会话」所在的文件夹官方会保留，也算；
  // 1.4.0 起文件夹自己手动带这个标签的也算）
  const tag = (state.tags || []).find(item => item.showInSidebar !== false
    && Object.entries(state.assignments || {}).some(([sessionId, ids]) => ids.includes(item.id) && (state.sessions.items || []).some(entry => entry.sessionId === sessionId)));
  if (!tag) check('有带会话的侧栏标签可用来验筛选', false, '标签库里没有带可见会话的侧栏标签');
  else {
    await page.$eval(`.yxsl-railitem[title="${tag.name}"]`, el => el.click());
    await sleep(1500);
    // 2026-12-18 修过一处判错：这里原来把「带着这个标签的会话」全算进去，不管它可见不可见。按标签看的时候不掺已归档的、
    // 没标题的会话（那是规则），所以只数可见会话——当天「余额插件」里带标签的那个会话被归档了，文件夹照规则藏起来，脚本却判它漏掉
    // 1.7.0 起「一个会话算不算带某个标签」：所在文件夹手动设过标签（folders 里是数组，空数组也算）就以文件夹为准，否则看会话自己的
    const follows = (view, ws) => Array.isArray(view.folders?.[ws]?.tags);
    const wantOf = (view, tagId) => {
      const out = new Set();
      for (const [sessionId, ids] of Object.entries(view.assignments || {})) {
        if (!ids.includes(tagId) || !visibleIds.has(sessionId)) continue;
        const ws = view.sessions.workspaceOf?.[sessionId];
        if (ws && !follows(view, ws)) out.add(ws);
      }
      for (const [ws, folder] of Object.entries(view.folders || {})) if (Array.isArray(folder?.tags) && folder.tags.includes(tagId)) out.add(ws);
      return out;
    };
    const want = wantOf(state, tag.id);
    const after = (await dom()).filter(row => row.key !== '');
    // shownButUnwanted：显示着、名单里没有的。其中「里面是当前空白新会话」的官方会保留，说得通；说不通的才是真多出来的（extra）
    const shownButUnwanted = after.filter(row => row.shown && want.has(row.key) === false);
    const lost = after.filter(row => !row.shown && want.has(row.key));
    const extra = [];
    for (const row of shownButUnwanted) {
      const text = await page.evaluate(key => {
        const all = [...document.querySelectorAll('[data-row-key^="workspace:"], [data-row-key="session:"]')];
        const start = all.findIndex(el => el.getAttribute('data-row-key') === 'workspace:' + key);
        const titles = [];
        for (let i = start + 1; i < all.length && !all[i].getAttribute('data-row-key').startsWith('workspace:'); i++) titles.push(all[i].textContent);
        return titles.join(' ');
      }, row.key);
      if (!/新会话|New Session/.test(text)) extra.push(nameOf(row.key));
    }
    // 2026-12-17 修过一处判错：以前写成「显示着但名单里没有的一个都不许有」，可上面明明写着当前空白新会话所在的文件夹说得通；
    // 当前会话所在的工作区一换，这一项就会冤枉失败（当天实际出过）。
    check('点标签页签：只有里面有命中会话的文件夹显示', !lost.length && !extra.length,
      `「${tag.name}」应显示 ${want.size} 个文件夹；漏掉 ${lost.map(row => nameOf(row.key)).join(' , ') || '无'}；多出 ${extra.join(' , ') || '无'}；当前新会话所在、名单外的 ${shownButUnwanted.length - extra.length} 个`);
    const marks = after.filter(row => row.shown && row.key !== '');
    const wrong = marks.filter(row => row.icons !== (markOf(row.key).join(' ') || null));
    check('筛选时文件夹行上的图标照常显示', !wrong.length, `显示着的 ${marks.length} 个文件夹` + (wrong.length ? `；不对的：${wrong.map(row => nameOf(row.key) + '「' + (row.icons || '无') + '」应为「' + (markOf(row.key).join(' ') || '无') + '」').join(' , ')}` : ''));
    await page.$eval('.yxsl-railitem[title="全部"]', el => el.click());
    await sleep(1500);
    const back = (await dom()).filter(row => row.key !== '');
    check('回到「全部」：文件夹全部回来', back.every(row => row.shown), `隐藏着的 ${back.filter(row => !row.shown).length} 个`);

    // ── 1.7.0：文件夹手动设过标签就以文件夹为准，里面的会话跟着文件夹走 ──
    // 样本：一个「自己带这个标签的可见会话」，所在的文件夹还是自动汇总的。给它所在的文件夹依次换成三种手动设置（只改页面看到的）：
    //   清空 → 从这个分组出去、算「未打标」；换成别的标签 → 进那个标签、不在这个里；恢复原样 → 回来
    const candidates = Object.entries(state.assignments || {}).filter(([sessionId, ids]) => ids.includes(tag.id) && visibleIds.has(sessionId)
      && state.sessions.workspaceOf?.[sessionId] && !follows(state, state.sessions.workspaceOf[sessionId]));
    // 文件夹收着的时候官方不画里面的会话行。优先挑「会话行此刻画着」的样本，这样连会话一起验；都收着的话只验到文件夹这一层
    //（2026-12-18 第二轮就栽在这：样本所在的文件夹收着，脚本却去找那一行）
    const drawnNow = new Set(await page.$$eval('[data-row-key^="session:"]', els => els.map(el => el.getAttribute('data-row-key').slice(8))));
    const pick = candidates.find(([sessionId]) => drawnNow.has(sessionId)) || candidates[0];
    let ruleSample = null;
    const other = (state.tags || []).find(item => item.id !== tag.id && item.name !== '等待中' && item.showInSidebar !== false);
    if (!pick) mark('文件夹以自己为准（1.7.0）：没验到——带这个标签的可见会话所在的文件夹都是手动的');
    else {
      const [pickSession, pickWs] = [pick[0], state.sessions.workspaceOf[pick[0]]];
      const real = state.folders?.[pickWs] || {};
      const sessionTitle = (state.sessions.items || []).find(entry => entry.sessionId === pickSession)?.title || pickSession;
      let stage = 0;
      override = data => {
        data.revision = (Number(data.revision) || 0) + stage;
        if (stage === 1) data.folders = { ...(data.folders || {}), [pickWs]: { ...real, tags: [] } };
        if (stage === 2 && other) data.folders = { ...(data.folders || {}), [pickWs]: { ...real, tags: [other.id] } };
      };
      // 文件夹收起来时官方不画里面的会话行：找不到这一行就是没显示（2026-12-18 第一轮就栽在直接找行上报错）
      const shown = async key => { const el = await page.$(`[data-row-key="${key}"]`); return el ? el.evaluate(node => node.offsetParent !== null) : false; };
      const wsShown = () => shown('workspace:' + pickWs), sessionShown = () => shown('session:' + pickSession);
      const click = async title => { await page.$eval(`.yxsl-railitem[title="${title}"]`, el => el.click()); await sleep(1500); };
      // 客户端每 5 秒读一次接口：换完设置等它读到再点
      const settle = async () => { await sleep(7000); };
      const wroteBefore = posted.length;
      const who = `${titled(pickWs)} 里的「${sessionTitle}」`;
      ruleSample = { pickWs, pickSession };
      const sessionDrawn = drawnNow.has(pickSession);
      if (!sessionDrawn) mark(`文件夹以自己为准（1.7.0）：样本「${sessionTitle}」所在的文件夹「${titled(pickWs)}」是收着的，会话行没画出来——「进来」的方向只验到文件夹这一层`);
      // 在视图里 = 文件夹行显示着（它留着，说明里面有命中的会话，或者它自己带着这个标签）；会话行画着的话也要求它显示
      const inView = async () => (await wsShown()) && (!sessionDrawn || (await sessionShown()));
      stage = 1; await settle();
      const view1 = await api();
      await click(tag.name);
      const gone = !(await wsShown()) && !(await sessionShown());
      check('文件夹手动清空标签：里面的会话跟着从这个分组出去（用户 2026-12-18：「拿掉分组了怎么还在分组」）', gone,
        `${who}${gone ? '已经不在' : '还在'}「${tag.name}」里`);
      const rows1 = (await dom()).filter(row => row.key !== '');
      const want1 = wantOf(view1, tag.id);
      const lost1 = rows1.filter(row => !row.shown && want1.has(row.key));
      const extra1 = [];
      for (const row of rows1.filter(row => row.shown && want1.has(row.key) === false)) {
        const text = await page.evaluate(key => {
          const all = [...document.querySelectorAll('[data-row-key^="workspace:"], [data-row-key="session:"]')];
          const start = all.findIndex(el => el.getAttribute('data-row-key') === 'workspace:' + key);
          const titles = [];
          for (let i = start + 1; i < all.length && !all[i].getAttribute('data-row-key').startsWith('workspace:'); i++) titles.push(all[i].textContent);
          return titles.join(' ');
        }, row.key);
        if (!/新会话|New Session/.test(text)) extra1.push(nameOf(row.key));
      }
      check('清空之后，其余文件夹照规则显示', !lost1.length && !extra1.length,
        `「${tag.name}」应显示 ${want1.size} 个文件夹；漏掉 ${lost1.map(row => nameOf(row.key)).join(' , ') || '无'}；多出 ${extra1.join(' , ') || '无'}`);
      await flyClick('未打标');
      const untaggedNow = await inView();
      check('清空之后，里面的会话算「未打标」', untaggedNow, `${who}${untaggedNow ? '在' : '不在'}「未打标」里`);
      if (!other) mark('文件夹手动换成别的标签（1.7.0）：没验到——标签库里没有第二个侧栏标签');
      else {
        stage = 2; await settle();
        await click(other.name);
        const moved = await inView();
        check('文件夹手动换成别的标签：里面的会话跟着换过去', moved, `${who}${moved ? '进了' : '不在'}「${other.name}」里`);
        await click(tag.name);
        const stayed = (await wsShown()) || (await sessionShown());
        check('换过之后，原来的分组里不再有它', !stayed, `${who}${stayed ? '还在' : '不在'}「${tag.name}」里`);
      }
      stage = 3; await settle();
      await click(tag.name);
      const backAgain = await inView();
      check('文件夹恢复原样（自动汇总）：会话自己的标签回来', backAgain, `${who}${backAgain ? '回到了' : '没回到'}「${tag.name}」里`);
      await click('全部');
      check('这一段没有往宿主写任何东西（只在页面的请求里改）', posted.length === wroteBefore, `写入 ${posted.length - wroteBefore} 次`);
    }
    // ── 1.7.0：会话行上的色点，和文件夹行同一个画法、同一个口径（用户 2026-12-18：「不管是项目还是会话，一视同仁显示」）──
    // 把样本文件夹点开（只动这个无头页面里的展开状态，看完点回去），里面每个显示着的会话行，标题后面的点数 = 有效标签里开着颜色的个数（最多三个）
    if (ruleSample) {
      const { pickWs } = ruleSample;
      const folderRow = page.locator(`[data-row-key="workspace:${pickWs}"]`).first();
      const wasOpen = await folderRow.getAttribute('aria-expanded');
      if (wasOpen !== 'true') await folderRow.click();
      await sleep(800);
      const dotRows = await page.$$eval('[data-row-key^="session:"]', els => els.filter(el => el.offsetParent !== null).map(el => {
        const title = el.querySelector(':scope > span:nth-of-type(2)');
        return { key: el.getAttribute('data-row-key').slice(8), dots: title ? Number(title.style.getPropertyValue('--yxsl-ntags') || 0) : -1, marked: title ? title.classList.contains('yxsl-foldtags') : false };
      }));
      const fresh = await api();
      const colored = new Set((fresh.tags || []).filter(item => item.name !== '等待中' && item.showInSidebar === false && item.showColor !== false).map(item => item.id));
      const expected = id => {
        const ws = fresh.sessions.workspaceOf?.[id];
        const ids = Array.isArray(fresh.folders?.[ws]?.tags) ? fresh.folders[ws].tags : (fresh.assignments?.[id] || []);
        return Math.min(3, [...new Set(ids)].filter(tag => colored.has(tag)).length);
      };
      const titleOfSession = id => (fresh.sessions.items || []).find(entry => entry.sessionId === id)?.title || id;
      const wrong = dotRows.filter(row => row.dots !== expected(row.key) || row.marked !== (expected(row.key) > 0));
      const withDots = dotRows.filter(row => row.dots > 0);
      // 标签库里没有颜色标签、或样本会话本来就不带颜色标签：那就不要求样本那行画点（否则数据一变就误报）；
      // 只要样本会话的有效标签里有颜色标签，它就必须画出来。
      const sampleHasColor = expected(ruleSample.pickSession) > 0;
      check('会话行上的色点：和文件夹行同一个口径——有效标签里的颜色标签（不进左侧栏的）最多三个，画在标题后面；分组不带颜色不画',
        !wrong.length && (!sampleHasColor || withDots.some(row => row.key === ruleSample.pickSession)),
        `显示着的会话行 ${dotRows.length} 个，带色点的 ${withDots.length} 个（${withDots.map(row => `「${titleOfSession(row.key)}」${row.dots} 个`).join('、')}）；标签库里的颜色标签 ${colored.size} 个；不对的 ${wrong.slice(0, 3).map(row => `「${titleOfSession(row.key)}」画了 ${row.dots} 个，应为 ${expected(row.key)} 个`).join('，') || '无'}`);
      // 截图（DSH_E2E_SHOT）：文件夹正点开着，把它和里面的会话行截下来
      if (process.env.DSH_E2E_SHOT) {
        await page.mouse.move(900, 600);
        await sleep(300);
        const box = await folderRow.boundingBox();
        if (box) await page.screenshot({ path: join(process.env.DSH_E2E_SHOT, 'session-row-1.png'), clip: { x: Math.max(0, box.x - 36), y: Math.max(0, box.y - 40), width: 460, height: 150 } });
        mark('已截会话行上的色点 → ' + process.env.DSH_E2E_SHOT);
      }
      ruleSample.wasOpen = wasOpen === 'true';
      if (wasOpen !== 'true') await folderRow.click();
      await sleep(500);
    }
  }

  const seen = new Set();
  for (let i = 0; i < 12; i++) { seen.add((await dom()).map(row => row.key + (row.shown ? '' : '?')).join('|')); await sleep(150); }
  check('静止时文件夹顺序不抖（约 2 秒内连采 12 次完全相同）', seen.size === 1, `出现过 ${seen.size} 种`);

  // ── 状态入口（等我 / 在跑 / 无任务）与未打标：1.7.6 起都在悬停「全部」的飞出层里；左侧页签条 = 全部、无分组、标签库里的所有分组。还是只读。 ──────────────
  // 隔离宿主里没有在跑、也没有等用户处理的会话（官方状态表不经过接口，造不出来），「等我」「在跑」只能验到：
  // 入口在、说法对、点下去除了当前新会话所在的文件夹其余都藏起来。「无任务」能完整验——显示着的正好是没有可见会话的文件夹。
  // 某个文件夹行底下显示着的文字（到下一个文件夹行为止）：用来认「里面只有当前那条空白新会话」的文件夹
  const folderText = key => page.evaluate(key => {
    const all = [...document.querySelectorAll('[data-row-key^="workspace:"], [data-row-key="session:"]')];
    const start = all.findIndex(el => el.getAttribute('data-row-key') === 'workspace:' + key);
    const titles = [];
    for (let i = start + 1; i < all.length && !all[i].getAttribute('data-row-key').startsWith('workspace:'); i++) titles.push(all[i].textContent);
    return titles.join(' ');
  }, key);
  // 显示着的文件夹里，说不通为什么显示的（里面连当前新会话都没有的）
  const unexplainedShown = async rows => {
    const out = [];
    for (const row of rows) if (!/新会话|New Session/.test(await folderText(row.key))) out.push(nameOf(row.key));
    return out;
  };
  const flyInfo = title => page.evaluate(title => {
    const el = [...document.querySelectorAll('.yxsl-railflyitem')].find(item => item.querySelector('.yxsl-railflyname')?.textContent === title);
    return el ? { pressed: el.getAttribute('aria-pressed') === 'true', label: el.getAttribute('aria-label') || '',
      meters: el.querySelectorAll('.yxsl-activity').length, badges: el.querySelectorAll('.yxsl-running-ring, .yxsl-waiting-mark').length } : null;
  }, title);
  const railNames = await page.$$eval('.yxsl-railitem', els => els.map(el => el.getAttribute('title')));
  const groupNames = (state.tags || []).filter(item => item.showInSidebar !== false).map(item => item.name);
  check('左侧栏入口顺序：全部、无分组，然后是标签库里的所有分组（单一源头）', railNames.join('|') === ['全部', '无分组', ...groupNames].join('|'), railNames.join(' | '));
  // 界面验收用（DSH_E2E_SHOT=<目录>）：把左侧的入口条和会话列表截下来。收起时只有图标，鼠标移上去展开才看得到名字和数量，两种都截。
  // 截图不动用户的窗口（这是无头页面），所以「自己打开自己测、截图才算数」在这里做。
  const shotDir = process.env.DSH_E2E_SHOT || '';
  const shotSide = async (name, width = 460) => { if (shotDir) await page.screenshot({ path: join(shotDir, name), clip: { x: 0, y: 0, width, height: 640 } }); };
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true });
    await page.mouse.move(700, 400);
    await sleep(400);
    await shotSide('rail-collapsed.png');
    await page.locator('.yxsl-rail').hover({ position: { x: 10, y: 10 } });
    await sleep(500);
    await shotSide('rail-hover.png', 360);
    await page.mouse.move(700, 400);
    await sleep(400);
    mark('已截入口条（收起 / 展开）→ ' + shotDir);
    // 文件夹行上的图标组（1.6.0）：挑几个有看头的文件夹——图标跟着标签色的、带「定时 / 目标」图标的——各截它上下四行。
    // 视口很高（9000），整个列表都在画面里，按行自己的位置裁。再挑一个把鼠标停上去截一张：官方悬停时把文件夹图标换成展开箭头，
    // 看箭头跟不跟标签色（无头浏览器不一定认「鼠标悬停」这个媒体查询，所以截这一张时临时补一条同样的规则，只在这个页面上）
    const shotBody = await page.locator('.yxsl-shellbody').boundingBox();
    const clipFor = (box, rows = 2) => ({ x: Math.max(0, shotBody.x - 36), y: Math.max(0, box.y - rows * 32 - 8), width: Math.min(520, shotBody.width + 36), height: (rows * 2 + 1) * 32 + 16 });
    const worth = real.filter(row => row.shown && row.icons && (row.colored || /sched|goal/.test(row.icons)));
    const picks = [];
    for (const test of [row => row.colored && /sched|goal/.test(row.icons), row => /goal/.test(row.icons), row => row.colored, row => /sched/.test(row.icons)]) {
      const hit = worth.find(row => test(row) && !picks.includes(row));
      if (hit) picks.push(hit);
    }
    for (const [index, pick] of picks.entries()) {
      const row = page.locator(`[data-row-key="workspace:${pick.key}"]`).first();
      const box = await row.boundingBox();
      if (!box) continue;
      await page.mouse.move(900, 600);
      await sleep(300);
      await page.screenshot({ path: join(shotDir, `folder-row-${index + 1}.png`), clip: clipFor(box) });
      if (index === 0) {
        const standIn = await page.addStyleTag({ content: '[data-row-key^="workspace:"]:hover > span:nth-child(2){display:inline-flex!important}[data-row-key^="workspace:"]:hover > span:first-child{display:none!important}' });
        await row.hover();
        await sleep(300);
        await page.screenshot({ path: join(shotDir, 'folder-row-hover.png'), clip: clipFor(box, 1) });
        await page.mouse.move(900, 600);
        await standIn.evaluate(el => el.remove());
      }
    }
    mark(`已截文件夹行的图标组：${picks.map(row => `${titled(row.key)}「${row.icons}」${row.colored ? ' 标签色' : ''}`).join('、')} → ${shotDir}`);
  }
  const statusLabels = {};
  for (const [title, word] of [['等我', '个会话等你处理'], ['在跑', '个会话正在运行'], ['无任务', '个文件夹没有会话']]) {
    const info = await flyInfo(title);
    statusLabels[title] = info?.label || '';
    check(`「${title}」入口（飞出层）：读出来的是数量；没有进度条，不叠转圈和角标`, !!info && !info.pressed && new RegExp(`^${title}，\\d+ ${word}$`).test(info.label) && info.meters === 0 && info.badges === 0,
      `${info?.label}；进度条 ${info?.meters}，角标 ${info?.badges}`);
  }
  for (const title of ['等我', '在跑']) {
    await flyClick(title);
    const after = (await dom()).filter(row => row.key !== '' && row.shown);
    const extra = await unexplainedShown(after);
    const info = await flyInfo(title);
    check(`点「${title}」：隔离宿主里没有这种会话，除了当前新会话所在的文件夹，其余文件夹都藏起来；入口是选中态`, !!info?.pressed && !extra.length,
      `显示着的文件夹 ${after.length} 个；说不通的 ${extra.join(' , ') || '无'}`);
    if (shotDir && title === '等我') await shotSide('status-waiting.png');
  }
  await page.$eval('.yxsl-railitem[title="全部"]', el => el.click());
  await sleep(800);
  const emptyFolders = real.filter(row => row.key && !total(row.key));
  await flyClick('无任务');
  const emptyRows = (await dom()).filter(row => row.key !== '');
  const emptyShown = emptyRows.filter(row => row.shown);
  const emptyExtra = await unexplainedShown(emptyShown.filter(row => total(row.key)));
  const emptyMissing = emptyFolders.filter(row => !emptyRows.find(candidate => candidate.key === row.key)?.shown);
  // 会话行：除了当前那条空白新会话（官方保留），一条都不该显示
  const shownSessionTexts = await page.$$eval('[data-row-key^="session:"]', els => els.filter(el => el.offsetParent !== null).map(el => el.textContent.trim()));
  const unexplainedSessions = shownSessionTexts.filter(text => !/新会话|New Session/.test(text));
  check('点「无任务」：只显示没有可见会话的文件夹，会话一条都不留', !emptyExtra.length && !emptyMissing.length && !unexplainedSessions.length,
    `空的 ${emptyFolders.length} 个，显示着的文件夹 ${emptyShown.length} 个；漏掉 ${emptyMissing.map(row => nameOf(row.key)).join(' , ') || '无'}；说不通的文件夹 ${emptyExtra.join(' , ') || '无'}；说不通的会话行 ${unexplainedSessions.length} 条`);
  const emptySaid = Number((statusLabels['无任务'].match(/无任务，(\d+) /) || [])[1]);
  check('「无任务」入口上的数 = 没有可见会话的文件夹数', emptySaid === emptyFolders.length, `入口 ${emptySaid}；页面上 ${emptyFolders.length}`);
  await shotSide('status-empty-folders.png');
  await page.$eval('.yxsl-railitem[title="全部"]', el => el.click());
  await sleep(1200);
  const restored = (await dom()).filter(row => row.key !== '');
  check('从「无任务」回到「全部」：文件夹全部回来', restored.every(row => row.shown), `隐藏着的 ${restored.filter(row => !row.shown).length} 个`);
  // 状态视图不记进本地存储：刷新后不该一头扎进空列表。这里只查存储里那份筛选不带 status（不真刷新页面）
  const savedFilter = await page.evaluate(() => localStorage.getItem('youxia-session-labels:filter'));
  check('状态视图不记进本地存储', !savedFilter || !Object.hasOwn(JSON.parse(savedFilter), 'status'), String(savedFilter).slice(0, 80));

  // ── 1.4.0：文件夹自己的标签、置顶（还是只读：标签默认自动汇总，不写标签库就能验） ──────────────
  // 裁判公式：文件夹的有效标签 = 手动设过的（folders[ws].tags 是数组）就用它，否则是里面会话标签的并集；
  // 行上只画开了颜色的标签（最多三个点），标题按主标签着色（「标签符号」显示方式下只画点不着色）
  const members = {};
  for (const [sessionId, ws] of Object.entries(state.sessions.workspaceOf || {})) {
    if ((state.sessions.items || []).some(entry => entry.sessionId === sessionId)) (members[ws] || (members[ws] = [])).push(sessionId);
  }
  const effective = ws => {
    const manual = state.folders?.[ws]?.tags;
    const ids = Array.isArray(manual) ? manual : [...new Set((members[ws] || []).flatMap(id => state.assignments?.[id] || []))];
    return state.tags.filter(tag => ids.includes(tag.id));
  };
  const colored = ws => effective(ws).filter(tag => tag.name === '等待中' || (tag.showInSidebar === false && tag.showColor !== false));
  const marked = await dom();
  // 主标签：有效标签里第一个开了颜色的。行上的颜色变量 = 它的颜色（#8E8E93 这个灰换成 #6E6E73，和会话标题同一个换法）
  const main = ws => state.appearance === 'marks' ? null : colored(ws)[0] || null;
  const tintOf = tag => String(tag.color).toUpperCase() === '#8E8E93' ? '#6e6e73' : String(tag.color).toLowerCase();
  // 「未分组」那一行（键是空串）不是文件夹，没有这些标记
  const wrongTag = marked.filter(row => row.key).filter(row => {
    const exp = colored(row.key).length, lead = main(row.key);
    return row.tagged !== (exp > 0) || row.dots !== Math.min(3, exp) || row.tinted !== !!lead
      || row.colored !== !!lead || (row.tagColor ? row.tagColor.toLowerCase() : '') !== (lead ? tintOf(lead) : '')
      || (!!lead && row.folderColor !== row.titleColor);
  });
  check('文件夹行上的标签：标题和文件夹图标着成主标签的同一个颜色、标题后面画色点（最多三个）；没标签的文件夹图标是官方原本的颜色', !wrongTag.length,
    wrongTag.slice(0, 3).map(row => `${nameOf(row.key)} 色点=${row.dots} 着色=${row.tinted} 图标着色=${row.colored}「${row.tagColor}」 图标色=${row.folderColor} 标题色=${row.titleColor} 应为色点=${Math.min(3, colored(row.key).length)} 颜色「${main(row.key) ? tintOf(main(row.key)) : '无'}」`).join('；')
      || `带标签的文件夹 ${marked.filter(row => row.tagged).length} 个，其中图标跟着标签色的 ${marked.filter(row => row.colored).length} 个`);
  // 右键文件夹：标签、置顶；解除雪藏只在雪藏时出现（隔离宿主里没有雪藏着的文件夹）。打开标签选择器也是只读的。
  const target = marked.find(row => row.key && row.shown && total(row.key));
  if (!target) check('有可以右键的文件夹', false, '没有带可见会话的文件夹');
  else {
    const row = page.locator(`[data-row-key="workspace:${target.key}"]`).first();
    mark(`右键文件夹 ${nameOf(target.key)}（${target.key}）`);
    await row.click({ button: 'right', timeout: 5000 });
    await page.getByRole('menu').first().waitFor({ timeout: 5000 });
    const labels = await page.$$eval('[role="menu"] [role="menuitem"]', els => els.map(el => el.textContent.trim()));
    const heldFolder = (state.folders?.[target.key]?.snooze || 0) > Date.now();
    check('右键文件夹有「标签」「置顶 / 取消置顶」，解除雪藏只在雪藏时出现',
      labels.includes('标签') && labels.includes(state.folders?.[target.key]?.pinned === true ? '取消置顶' : '置顶') && labels.includes('解除雪藏') === heldFolder,
      labels.join(' | '));
    mark('点菜单里的「标签」');
    await page.getByRole('menuitem', { name: '标签', exact: true }).click({ timeout: 5000 });
    const picker = page.locator('.yxsl-tagpicker');
    await picker.waitFor({ timeout: 5000 });
    const pickerInfo = await picker.evaluate(el => ({
      label: el.getAttribute('aria-label'), head: el.querySelector('.yxsl-filterlabel')?.textContent,
      checked: [...el.querySelectorAll('[role="menuitemcheckbox"][aria-checked="true"]')].map(item => item.querySelector('.yxsl-grow')?.textContent),
    }));
    const wantNames = effective(target.key).map(tag => tag.name);
    check('文件夹的标签选择器：列的是有效标签（自动汇总 = 里面会话标签的并集）', pickerInfo.label === '修改文件夹标签'
      && JSON.stringify(pickerInfo.checked) === JSON.stringify(wantNames) && /自动汇总|手动维护/.test(pickerInfo.head || ''),
      `「${nameOf(target.key)}」勾着 ${pickerInfo.checked.join('、') || '无'}；应为 ${wantNames.join('、') || '无'}；${pickerInfo.head}`);
    mark('按 Esc 关掉选择器');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
  mark('文件夹优先：这一段结束');
  check('文件夹优先这一段没有发任何写请求', posted.length === 0, posted.join(',') || '无');
  await noNewSession(page, seeded, '文件夹优先这一段');
  await context.close();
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

// ---------- 主流程 ----------
let host = null, browser = null, tested = null;
const runStart = Date.now();
try {
  prepareShadow();
  host = await startHost();
  console.log('影子宿主已就绪');
  mark('影子宿主就绪');
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await launchEdge(chromium);
  if (process.env.DSH_FOLDER_TEST === '1') { await folderScenario(browser, host.url); reportBlanks('文件夹优先这一段之后', runStart); }
  if (process.env.DSH_TAG_VIEW_TEST === '1') await tagScenario(browser, host.url);
  else tested = await scenario(browser, host.url);
  reportBlanks('全部跑完', runStart);
} catch (error) {
  check('端到端流程跑完', false, String(error).slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  host?.stop();
  removeShadow();
  console.log('凭据锁:', await clearStaleCredentialsLock());
}
// 收尾：把两个测试对象身上的「刚解除雪藏」标记还原成测试前的样子（原先没有就去掉，原先有就写回原值）
if (tested) {
  const [A, B, releasedBefore] = tested;
  const db = new DatabaseSync(join(dshHome, 'session-labels', 'labels.sqlite'));
  try {
    const path = "'$.released.\"' || ? || '\"'";
    for (const id of [A, B]) {
      if (typeof releasedBefore[id] === 'number') db.prepare(`UPDATE labels SET value = json_set(value, ${path}, ?) WHERE id = 1`).run(id, releasedBefore[id]);
      else db.prepare(`UPDATE labels SET value = json_remove(value, ${path}) WHERE id = 1`).run(id);
    }
  } finally { db.close(); }
}
const failed = results.filter(item => !item.pass);
// 全过就把自己那份宿主日志删掉；有没过的留着排查（里面的令牌已打码，宿主也已停）
if (!failed.length && host?.outPath) rmSync(host.outPath, { force: true });
console.log(`\n端到端 ${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
