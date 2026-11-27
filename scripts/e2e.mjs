// 一键端到端：起一个隔离的 DSH 宿主（影子 profile，共用桌面 profile 的插件树与数据），
// 用无头浏览器读真实侧栏 DOM，与独立写的裁判公式逐行比对；验完自动拆掉。
//
// 用法: npm run test:e2e
// 前提（都是本机现有环境，可用环境变量覆盖）:
//   DSH_PROFILE_DIR   桌面 profile 目录，默认 ~/.dsh/profiles/desktop
//   DSH_CLI           dsh 命令行入口，默认 %APPDATA%/npm/node_modules/@deepseek-ai/dsh/lib/bin.js
//   PLAYWRIGHT_CORE   playwright-core 包目录，默认 ~/.dsh/mcp/node_modules/playwright-core；浏览器用系统 Edge
//   DSH_PLUGIN_DIR    给了就验这个目录里的插件（比如还没覆盖到线上的一份副本），不给就验线上装的那份
// 注意:
//   - 会真实改动标签库：两个普通会话被短暂压制（线上窗口里能看到），结束后清除它们的「刚解除」标记。
//   - 第二个宿主不要执行会写 workspace.json 的操作：arrangePins（重排置顶）的请求在浏览器层拦截应答，不让影子宿主真写。
//   - 影子 profile 名 e2e-shadow，脚本结束时删除。
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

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
const check = (requirement, pass, detail = '') => { results.push({ requirement, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${requirement}${detail ? '  — ' + detail : ''}`); };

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
function prepareShadow() {
  removeShadow();
  mkdirSync(shadowDir, { recursive: true });
  for (const file of ['cordis.patch.yml', 'cordis.yml', 'package.json', 'pnpm-workspace.yaml', '.npmrc']) {
    const from = join(profileDir, file);
    if (existsSync(from)) copyFileSync(from, join(shadowDir, file));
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
  const child = spawn(process.execPath, [cli, '--profile', SHADOW, '--port', '0', '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', chunk => { out.push(chunk); writeFileSync(outPath, Buffer.concat(out)); });
  child.stderr.on('data', chunk => { writeFileSync(outPath, Buffer.concat([...out, chunk])); });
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

async function scenario(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 7000 } });
  // 一加载就开着智能排序
  await context.addInitScript(() => { try { localStorage.setItem('youxia-session-labels:tidy', '1'); } catch {} });
  const page = await context.newPage();
  const posted = [];
  let forceSettle = true;        // 线上的置顶顺序多半已合规；前半段把快照里的置顶顺序倒过来，确定性地验客户端只请求一次
  const arrange = [];
  await page.route('**/youxia-session-labels/api', async route => {
    const req = route.request();
    if (req.method() === 'GET' && forceSettle) {
      const res = await route.fetch();
      const json = await res.json();
      if (json.sessions) json.sessions.pinned = [...(json.sessions.pinned || [])].reverse();
      await route.fulfill({ response: res, json });
      return;
    }
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      posted.push(body.op);
      // 不让影子宿主真去改置顶顺序（会和线上宿主互相覆盖）
      if (body.op === 'arrangePins') { arrange.push(body); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }); return; }
    }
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
  // 行上官方的相对时间元素（压制期间应被换成解锁时间）
  const timeInfo = id => page.$eval(`[data-row-key="session:${id}"]`, el => {
    const time = el.querySelector('[class*="timestamp"]') || el.querySelector('[class*="Rows_time"]');
    return time ? { text: time.textContent.trim(), display: getComputedStyle(time).display } : null;
  }).catch(() => null);
  const label = id => page.$eval(`[data-yxsl-snooze="${id}"]`, el => el.textContent).catch(() => null);
  const releasedBadge = id => page.$(`[data-yxsl-released="${id}"]`).then(el => !!el).catch(() => false);

  // 裁判公式（独立于插件实现，按 docs/snooze.md）。侧栏的实时状态（等你回答 / 回合进行中）裁判读不到，隔离宿主里也没有。
  const oracle = (state, dom) => {
    const now = Date.now(), rendered = new Set(dom);
    const items = state.sessions.items.filter(item => !item.blank && rendered.has(item.sessionId));
    const pinned = new Set(state.sessions.pinned);
    const waitTag = state.tags.find(tag => tag.name.trim() === '等待中');
    const isWaiting = id => !!waitTag && (state.assignments[id] || []).includes(waitTag.id);
    const byStale = (a, b) => (a.updatedAt - b.updatedAt) || (a.sessionId < b.sessionId ? -1 : 1);
    const snoozes = state.snoozes || {};
    const free = items.filter(item => !pinned.has(item.sessionId) && !isWaiting(item.sessionId));
    const ordinary = free.filter(item => !(snoozes[item.sessionId] > now)).sort(byStale).map(item => item.sessionId);
    const snoozed = free.filter(item => snoozes[item.sessionId] > now).sort((a, b) => (snoozes[a.sessionId] - snoozes[b.sessionId]) || byStale(a, b)).map(item => item.sessionId);
    const waiting = items.filter(item => !pinned.has(item.sessionId) && isWaiting(item.sessionId)).sort(byStale).map(item => item.sessionId);
    return { ordinary, snoozed, waiting, expected: [...ordinary, ...snoozed, ...waiting], pinned };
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
  check('智能排序：置顶 → 没在跑的（旧→新）→ 正在跑 → 压制 → 等待中', !diff(s), diff(s) || `非置顶 ${s.o.expected.length} 行与裁判公式一致`);
  await sleep(8000);
  const sameIds = list => [...list].sort().join('|');
  check('置顶块也按规则排：现状不对时只请求一次 arrangePins，给出的顺序是同一组置顶会话',
    arrange.length === 1 && sameIds(arrange[0].order || []) === sameIds(s.state.sessions.pinned),
    `请求 ${arrange.length} 次（快照里的置顶顺序被倒过来）`);
  forceSettle = false;

  // 两个测试对象：普通段里最旧的，和中间的一个
  const plain = s.o.ordinary;
  if (plain.length < 3) { check('有可用的普通会话做测试对象', false, `只有 ${plain.length} 个`); await context.close(); return; }
  const [A, B] = [plain[0], plain[Math.floor(plain.length / 2)]];
  // 测试对象身上可能已有「刚解除」标记（比如用户自己的压制刚到期）：先记下原值，收尾时原样还原
  const releasedBefore = { [A]: s.state.released?.[A], [B]: s.state.released?.[B] };
  const timeBefore = await timeInfo(A);
  const untilA = Date.now() + 20000, untilB = Date.now() + 60000;
  await api({ op: 'snooze', sessionId: A, until: untilA });
  await api({ op: 'snooze', sessionId: B, until: untilB });
  await sleep(7000);
  s = await snap();
  check('被压制的沉到普通段之后，并按解锁时间先后排', !diff(s), diff(s) || `A=${titleOf(s.state, A)}（先解锁）B=${titleOf(s.state, B)}`);
  const labelA = await label(A);
  check('压制期间行上写了解封时间（带锁图标）', !!labelA && labelA.includes(hhmm(untilA)) && labelA.includes('解锁') && (await page.$(`[data-yxsl-snooze="${A}"] svg`)) !== null, labelA || '没找到');
  const timeHeld = await timeInfo(A);
  check('压制期间原来的相对时间换成了解锁时间', !!timeHeld && timeHeld.display === 'none', timeHeld ? `时间元素「${timeHeld.text}」display=${timeHeld.display}` : '没找到时间元素');

  // 到点回位：到点之前裁判仍把它算压制、行序也一致，所以要等「裁判不再算它压制」之后再比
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
  check('宿主把到期的压制搬进了 released', s.state.snoozes[A] === undefined && typeof s.state.released[A] === 'number');
  check('另一个还压着，行上仍有解封时间', s.o.snoozed.includes(B) && (await label(B)) !== null);

  // 手动解除
  await api({ op: 'unsnooze', sessionId: B });
  let backB = false;
  for (const until = Date.now() + 8000; Date.now() < until;) { s = await snap(); if (!s.o.snoozed.includes(B) && !diff(s)) { backB = true; break; } await sleep(200); }
  check('手动解除后恢复排序', backB, diff(s) || '');
  check('手动解除后、还没回话：行上挂「刚解除」图标', await releasedBadge(B));
  await context.close();
  return [A, B, releasedBefore];
}

// ---------- 主流程 ----------
let host = null, browser = null, tested = null;
try {
  prepareShadow();
  host = await startHost();
  console.log('影子宿主已就绪');
  const { chromium } = createRequire(import.meta.url)(pwDir);
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  tested = await scenario(browser, host.url);
} catch (error) {
  check('端到端流程跑完', false, String(error).slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  host?.stop();
  removeShadow();
}
// 收尾：把两个测试对象身上的「刚解除压制」标记还原成测试前的样子（原先没有就去掉，原先有就写回原值）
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
console.log(`\n端到端 ${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
