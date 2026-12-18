# dsh-session-label-tabs

DSH 会话标签**页签**：在侧栏会话列表上方按标签分页签，点一下只看该标签的会话。

> Fork 自 [dsh-session-labels](https://github.com/fujingzhai/youxia-dsh-plugins/tree/main/dsh-session-labels)（MIT，作者 youxia）。
> 上游提供标签的增删改、悬浮打标、标题着色 / 标签符号与「视图选项 → 按标签筛选」；本仓库只做一件事：
> 把那个埋在菜单里的筛选变成**一眼可见、一点即切的页签条**。

> **稳定版 1.0.0**（2026-11-30）。单测 49/49、端到端 13/13 通过；桌面端在用的就是这一版。

## 它给你什么

侧栏会话列表上方一条页签：

```
[ 全部 44 ] [ 未打标 1 ] [ ◷ 等待中 11 ] [ 🌐 浏览器自动化 0 ] [ ⚑ 指挥使 5 ] …
```

- 点一下 = 只看该标签的会话；再点一次回到全部。
- 每个页签带角标，口径见下「会话口径」。
- 点标签 = 过滤**真实快照**（`filter = { ids, mode, untagged }`），分页、搜索、排序都跟着走，不是「隐藏几行」。

## 状态（1.0.0）

- [x] 页签条（标签再多横向滚动，悬停预览、点击定住）
- [x] 每个页签带未归档会话计数
- [x] 右键会话 → 标签（打标 / 取消）、标题着色 / 标签符号、设置页
- [x] 新会话默认带「一直跑」标签；可选「自动跟随当前标签」（默认关，设置页可开）
- [x] **智能排序**：置顶 → 没在跑的（久未回复在前）→ 正在跑 → 被雪藏 → 等待中
- [x] **雪藏（snooze）**：AI 专用，无界面入口，行上显示 🔒 HH:MM 解锁
- [x] 本地脚本通道 + CLI + 随包技能（AI 会自己打标/雪藏/改名/归档）
- [ ] 侧边栏 fork（`packages/workspace`）：已能替换并跑通页签与排序，**未启用**，见该目录 README

## 文件夹优先（1.3.0）

侧栏按工作区分组时（官方「视图选项 → 分组方式 → 按工作区 / 按工作区树」），**文件夹行和会话行走同一套逻辑**。设置 → 会话标签 → 文件夹优先，默认开；单列表视图里不生效。

```
📁 论文                          💬1 ‖          ← 里面有会话等你处理：排在「没在跑的」这一段最前，自动展开
📁 球队管理                      💬5 ◌2         ← 里面有会话在跑：排在「在跑」的那一段，自动展开
    ⟳ 球员数据同步                3 分钟
    ⟳ 赛程抓取                    刚刚
    · 训练计划                    2 天
📁 旧项目                        💬3 ☾          ← 里面的会话全被雪藏
📁 新建的空工作区                                ← 没有可见会话的文件夹排在最后
```

- **文件夹行**右端是一排小图标：会话数、等你、在跑、全部雪藏（1.6.0 起是图标，不再是文字；全部图标的说明见下面「文件夹行上的图标」）。
- **排序**和会话同一条阶梯：有置顶会话的 → 里面有没在跑的（越久没动越靠上）→ 里面只有在跑的 → 全被雪藏的 → 空文件夹。文件夹里的会话照旧智能排序。
- **点标签页签**（或悬停预览）：没有命中会话的文件夹不显示；当前打开的空白「新会话」所在的文件夹留着。
- **自动展开**：有会话在跑或等你处理的文件夹自己展开，停下来后收回去；你手动开合过的不动。
- 第一次启用会把「分组方式」从单列表换成按工作区（只换一次）。文件夹自动排序时拖动文件夹不生效，要手动拖先关掉开关。

### 文件夹自己的标签、置顶、雪藏（1.4.0）

文件夹（工作区）是和会话同等的对象：

```
📁 江湖救急                      💬1 ‖ 📌       ← 右键 → 置顶：排在所有文件夹前面
📁 标签插件dsh ●                 💬3 ◌1         ← 文件夹图标和标题按主标签着色，后面是标签色点
📁 旧项目                        ☾ 💬2          ← 整个文件夹被雪藏（AI 设的）：鼠标停上去看几点解锁
```

- **标签**：默认是里面会话标签的并集（自动汇总）。右键文件夹 → 标签，改过之后以手动为准；手动打在文件夹上的标签，里面的每个会话都算带上。「改回自动汇总」可以还原。
- **置顶**：右键文件夹 → 置顶。
- **雪藏**：只给 AI 用，没有界面入口（`node scripts/labels.mjs snooze --folder <名字|路径>`，见 [docs/snooze.md](./docs/snooze.md)）。右键里的「解除雪藏」只在雪藏时出现。你在里面的任何一个会话里说话，文件夹的雪藏一并解除。
- **筛选**：文件夹的有效标签命中了，整个文件夹留下；里面的会话按各自的有效标签筛。

### 状态入口：等我 / 在跑 / 无任务（1.5.0）

左侧栏「全部」后面多了三个入口，各带数量，点一下只看那一种，再点一下取消：

```
[ 🗂 全部 44 ] [ ⏸ 等我 3 ] [ ↻ 在跑 5 ] [ ◌ 无任务 21 ] [ ○ 未打标 1 ] [ ● 维护 12 ] …
```

- **等我**：等你处理的会话（待审批、计划待审、提问），和会话行上的橙点、文件夹行上的「等你」图标是同一个来源。
- **在跑**：回合在飞的会话（带 3 秒余量，和排序用的是同一个判断）。
- **无任务**：没有可见会话的文件夹。只在按工作区分组时出现。
- **和标签互斥**：点一个标签就离开状态视图，反之亦然。鼠标划上去照样先预览。
- 没有命中会话的文件夹不显示；当前打开的空白「新会话」和它所在的文件夹照常留着。
- 状态视图是临时看的，不记进本地存储：下次启动不会一头扎进一个空列表。

### 文件夹行上的图标（1.6.0）

用户 2026-12-18：「工作区内含几个会话，有没有在跑的，定时的，目标的，你用图标。而颜色留给标签。」

文件夹（工作区）这一行上，**状态一律用图标，颜色只留给标签**：

| 图标 | 意思 | 从哪来 |
|---|---|---|
| 💬 + 数字 | 里面有几个会话 | 插件自己的会话目录（未归档、有标题的会话） |
| ‖ 两竖 | 有会话等你处理 | 官方状态表（待审批、计划待审、提问），和会话行上的橙点同一个来源 |
| ◌ 一环（会转） | 有会话在跑 | 回合在飞，带 3 秒余量 |
| 🕓 时钟 | 有生效中的定时任务 | 官方「定时」插件的目录：投递到这个文件夹里某个会话的，或每次在它的目录里新建会话的；暂停、结束的不算 |
| ◎ 靶心 | 有会话带着没跑完的目标 | 官方的 `goal` 字段，阶段不是「已完成」的（进行中、暂停、受阻） |
| ☾ 月牙 | 雪藏 | 整个文件夹被雪藏（鼠标停上去看几点解锁），或里面的会话全被雪藏 |
| 📌 图钉 | 已置顶 | 右键 → 置顶 |

- **一个图标就是「有」，多于一个才带数字**；会话数总是带数字。从左到右：雪藏（整个文件夹被雪藏时排最前）→ 会话数 → 等你 → 在跑 → 定时 → 目标 → 全部雪藏 → 图钉。
- 图标是中性色，**不按状态上色**（1.5.0 及以前「在跑」的文件夹图标和状态文字是青色、「等你」是琥珀色，都去掉了）。鼠标停到图标组上，出一行完整的说明，比如「3 个会话 · 1 个在跑 · 等你处理 2 个 · 已置顶」；雪藏的说明里带解锁时间。
- **文件夹图标跟主标签的颜色**，和标题是同一个颜色；鼠标移上去官方把文件夹图标换成展开箭头，箭头也是这个颜色。没有标签的文件夹，图标是官方原本的颜色。显示方式选「标签符号」时标题和图标都不着色。
- 官方原来用主题色标出「当前会话所在的文件夹」。有标签色的行改成**加粗 + 同色淡填充**，颜色还是标签的；没有标签的文件夹照官方原样。
- 左侧栏的三个状态入口（等我 / 在跑 / 无任务）颜色没变：那是入口，沿用标签项上转圈 / 角标的记号色。

一键验证：`npm test`（单测）、`DSH_FOLDER_TEST=1 node scripts/e2e.mjs`（隔离宿主里验文件夹顺序、筛选、行上的图标组和标签色、三个状态入口；原有端到端同时跑；`DSH_E2E_SHOT=<目录>` 顺带截图）。

## 安装

桌面端（当前做法，实测可用）：

```powershell
# 1. 把仓库放到 ~/.dsh/plugins 下（软链或 junction 均可）
cmd /c mklink /J "$HOME\.dsh\plugins\dsh-session-label-tabs" "E:\WORK2027-longterm\标签插件dsh"

# 2. 在 profile 里登记依赖与 bundle
#    ~/.dsh/profiles/desktop/package.json
#      dependencies: "dsh-session-label-tabs": "link:../../plugins/dsh-session-label-tabs"
#      dsh.profile.bundles: 追加 "dsh-session-label-tabs"

# 3. 完全退出 DeepSeek Harness 再打开
```

> `dsh plugin --profile desktop add` 走不通：desktop profile 由 Electron 独占管理，CLI 会直接拒绝。
> 新增 bundle 也不会被 HMR 拉进来，必须重启宿主。

技能（让任意 AI 助手会用这套 CLI）：

```powershell
npm run skill:install     # 装到 ~/.agents/skills/dsh-session-labels/SKILL.md
```

## 默认配置

仓库里带着 `labels.config.default.json`（同时列在 `package.json` 的 `files` 里，随包发布）。插件首次运行把它复制成
`%USERPROFILE%\.dsh\session-labels\labels.config.json`；读不到这份默认文件时才回退成"按当前标签生成"。

## 让 AI / 脚本改样式：`labels.config.json`

标签的**排序、颜色、图标**不必点界面。改这个文件即可（与数据库同目录）：

```
%USERPROFILE%\.dsh\session-labels\labels.config.json
```

```json
{
  "order": ["实验主线", "小任务", "等待中", "指挥使", "运行中"],
  "style": {
    "实验主线": { "color": "#AF52DE", "icon": "🧪" },
    "小任务":   { "color": "#34C759", "icon": "•" },
    "等待中":   { "color": "#E5CECD", "icon": "⏳" },
    "指挥使":   { "color": "#DC2626", "icon": "⚑" }
  },
  "appearance": "tint"
}
```

- `order`：按**标签名**决定左右页签的先后；没列到的标签保持原相对顺序排在后面。
- `style`：按标签名设 `color`（`#RRGGBB`）与 `icon`（任意 1–8 个可见字符，emoji 最好用）。
  `icon` 为空字符串则用圆点。
- 普通标签可在编辑窗口或 `style` 分别设置 `showInSidebar`（显示侧栏入口）和 `showColor`（显示颜色），不填时保留原表现。关掉侧栏入口仍可打标、从筛选菜单查找。
- 无色入口排在有色入口后，各自保持原顺序。有色标签内部的标题会使用同色系的几种色调，每个会话的色调固定。「等待中」不适用这两个开关，特殊排序和雪藏规则不变。
- `appearance`：`tint`（标题着色）或 `marks`（标签符号），可不写。
- 保存后约 **1.5 秒**由 Host 的文件监听自动应用，不需要重启、不需要开界面。
- 文件内容会被算指纹记进库：**同一个内容只应用一次**，所以你之后在界面里手动改过的样式不会被反复覆盖；改文件内容才会再次生效。
- 文件不存在时会从包里的 `labels.config.default.json` 复制一份。
- 当前选中的标签存在 `localStorage`（`youxia-session-labels:filter`），**重启后仍然记得**，不会退回全量。

## 本地脚本通道（AI / 脚本打标签）

HTTP API 只认已登录的 owner，脚本直接调会 403。为此插件在启动时生成一枚本地令牌：

- 位置：`%USERPROFILE%\.dsh\session-labels\local.token`（权限 0600，只有本账户读得到；删掉即关闭该通道，重启后重新生成）
- 用法：本机回环请求带上请求头 `X-DSH-Local-Token: <令牌>`，即可通过 owner 校验
- 只对 `127.0.0.1` / `::1` 生效，外部地址带令牌也无效

```powershell
$t = (Get-Content "$HOME\.dsh\session-labels\local.token" -Raw).Trim()
Invoke-RestMethod 'http://127.0.0.1:<port>/youxia-session-labels/api' -Headers @{'X-DSH-Local-Token'=$t}
```

仓库自带 CLI（读同一枚令牌）：

```powershell
node scripts/labels.mjs find 英语                       # 按标题找会话、拿 sessionId；--json 机器可读
node scripts/labels.mjs list
node scripts/labels.mjs tag this 插件维护
node scripts/labels.mjs untag this 插件维护
node scripts/labels.mjs create 新标签 --color '#34C759' --icon '🏷'
node scripts/labels.mjs remove 新标签
```

CLI 怎么找到正在运行的 dsh：`--url` → 环境变量 `DSH_WEB_URL`（dsh 会话里的工具自带）→ 宿主落盘的
`%USERPROFILE%\.dsh\session-labels\web-<profile>.json`（dsh 每次启动端口都变；默认优先 `desktop`，多个 profile 同时开着用 `--profile` 指定）。

### 会话级操作（改标题 / 归档 / 雪藏）

标签库之外，同一路由也转发 Host 自己的会话服务：

| op | Body | 走哪个 Host 服务 |
|---|---|---|
| `title` | `{op:"title", sessionId, title}` | `ctx.sessionController.rename`（追加 `title` 事件，用户改名会钉住标题） |
| `archive` | `{op:"archive", sessionId, archived:true\|false}` | `ctx.workspaceController.archiveSession / unarchiveSession` |
| `snooze` | `{op:"snooze", sessionId, until}` | 标签库的 `snoozes`（AI 专用，见 [docs/snooze.md](./docs/snooze.md)） |
| `unsnooze` | `{op:"unsnooze", sessionId}` | 同上 |
| `folderTags` / `folderAuto` | `{op:"folderTags", workspaceId, tagIds:[…]}` / `{op:"folderAuto", workspaceId}` | 标签库的 `folders`：文件夹手动设的标签（空数组也算手动）/ 改回自动汇总（1.4.0） |
| `folderSnooze` / `folderUnsnooze` | `{op:"folderSnooze", workspaceId, until, note?}` / `{op:"folderUnsnooze", workspaceId}` | 整个文件夹雪藏（里面的会话都算雪藏）/ 解除（AI 专用） |
| `folderPin` | `{op:"folderPin", workspaceId, pinned:true\|false}` | 文件夹排到最前 |

CLI：`node scripts/labels.mjs rename <id|this> 新标题`、`... archive <id>`、`... unarchive <id>`、`... snooze <id> +2h|17:00`、`... unsnooze <id>`。
文件夹：`... tag|untag --folder <文件夹> <标签名…>`、`... autotags <文件夹>`、`... snooze|unsnooze --folder <文件夹>`、`... pin|unpin --folder <文件夹>`、`... folders`（`<文件夹>` 可写工作区 id、名字或路径）。

## 技能：让 AI 助手会改标签、雪藏、改名、归档

包里带 `skills/dsh-session-labels/SKILL.md`，内容就是上面这套 CLI 的用法。装进本机技能目录：

```powershell
npm run skill:install        # 默认装到 ~/.agents/skills/dsh-session-labels/SKILL.md，可重复执行
```

装好后对 AI 说「把英语学习压到 17 点」「给 XX 会话打上论文标签」即可。

## 新会话默认带「一直跑」标签

**新会话自动打上「一直跑」**，用完自己在会话上取消（右键会话 → 标签 → 点一下「一直跑」）。2026-12-06 用户口径，同一天先后两句：

1. 「新建的东西就不要默认给标签，我自己会给的。」——先把原来默认开的「自动跟随当前标签」关掉。
2. 「我所有的新的东西，默认给一个一直跑标签……这样子我就可以方便取消。」——再改成固定的默认标签。

哪些算新会话：

- **新出现的会话**：一建出来（还是空白）就打上，立刻出现在「一直跑」页签里。
- **早就存在的空白会话，第一次发消息时补打**。点「新建」常常复用的是工作区里原来的空白会话（2026-12-06 盘点：63 个工作区里 30 多个各躺着一个），只认「新出现」的话，这些工作区的第一个新会话就没有标签。

不碰的：

- 有内容的会话；已经手动分过类（带别的标签）的空白会话。
- 这个客户端自己打过标、又被手动取消的会话（同一次运行内不再补打）。
- 列表里很久以前建的、这一轮才出现的会话（比如工作区被重新登记）。

判定读官方列表的 `blank` 和 `updatedAt`：空白、或更新时间在最近 10 分钟内，才算「新 / 刚被用到」，免得旧的会话记录姗姗来迟时被误判。

- 按名字找「一直跑」；库里没有这个标签（被删或改名）就不打。
- 官方的会话列表一开始是空的待加载态，插件等列表和标签都读回来才开始比对，不会把整张列表当成新会话。
- 打默认标签不弹提示。
- 改之前建的会话不补打，包括 2026-12-06 下午失败时留下的空会话；它们第一次发消息时才带上。

### 可选：新会话自动跟随当前标签（默认关）

停在**某一个标签**下新建会话时，在「一直跑」之外再追加该标签。需要时在设置页打开。

- 只对单标签筛选生效：全部 / 未打标 / 多标签都不追；当前标签就是「一直跑」时不重复。
- 开关存在 `localStorage` 的 `youxia-session-labels:follow.v2`。旧的 `youxia-session-labels:follow` 不再读：12-06 之前存过的「开」不继承。

## 智能排序（视图选项 → 排序方式 → 智能排序）

宿主的「排序方式」只有「手动排序 / 最近更新」两项，且菜单写死在 Host 里、没有插槽。插件在菜单弹出时用 MutationObserver 把 **智能排序** 插到「最近更新」后面：

```
置顶会话（块内同一套规则排）
没在跑的会话（越久没回复越靠上）
正在跑的会话（回合在飞；目标启用着但没在跑的不算）
被雪藏的会话（按解锁时间）
带「等待中」标签的会话
```

实现（2026-11-26 重写）：

- 从官方 `sidebar.workspaces` 条目上取视图存储句柄（`entry.store.create()`），把 `orderBy` 写成自定义值 `yxsl-smart-sort`，并按工作区把算好的顺序写进 `sessionOrderByAccount`。官方渲染在非「最近更新」时一律读账本，宿主的顺序同步只在「手动排序」下运行——因此不再包组件、不掐 `syncSessionOrders`、不禁拖拽。
- 选中标签或「未打标」只过滤会话，保留当前排序方式。智能排序使用全量账本，从标签内开启也不清除筛选。
- 用户拖拽或选原生两项时 `orderBy` 变回 `manual` / `updated`，插件视为退出并停止写入；再选「智能排序」可随时回来。卸载插件时自动还原进入前的排序方式与手动顺序。
- 规则只有一份实现：`lib/rank.js`（置顶块 → 没在跑的（旧→新）→ 正在跑 → 被雪藏按解锁时间 → 等待中），每次用当前时间现算；
  置顶块内也是这个顺序，在页面里直接换显示顺序，不动宿主的置顶记录；
  雪藏期间行上的相对时间换成带小锁的胶囊（🔒 HH:MM 解锁）；解除后、你回话前挂琥珀色的对话气泡图标。改规则只改这个文件，再跑 `npm run build:client` 内联进客户端。
  雪藏（AI 专用）见 [docs/snooze.md](./docs/snooze.md)。测试：`npm run test:all`（单测 + 隔离实例端到端）。

## HTTP API

标签服务器在 `/youxia-session-labels/api`（仅 owner 可调，JSON）：

| 方法 | 说明 |
|---|---|
| `GET` | 读全量状态（标签、关联、显示方式） |
| `POST {op:"create", name, color, icon?, sessionId?}` | 新建标签 |
| `POST {op:"update", id, name, color, expected?}` | 改名 / 改色（`expected` 防并发覆盖） |
| `POST {op:"style", id?|name?, color?, icon?}` | 只改样式，不动关联 |
| `POST {op:"reorder", ids:[...]}` | 整条重排 |
| `POST {op:"assign", id, sessionId, enabled}` | 打标 / 取消 |
| `POST {op:"remove", id}` | 删标签及关联 |
| `POST {op:"appearance", value:"tint"|"marks"}` | 显示方式 |

## 标签色板

标签颜色统一从 [`palette.md`](./palette.md) 里挑：整套锁在 **Tailwind 400** 一个明度档，每个标签占一个色相槽位，新增标签从空档里选。

## 会话口径（角标与按标签视图统计什么）

一个会话被算进角标 / 出现在按标签的视图里，必须**同时**满足：

| # | 条件 | 判定依据 |
|---|---|---|
| 1 | 会话目录存在且有日志 | `~/.dsh/sessions/<组>/<id>/session.v4.jsonl.zstd` 或 `session.jsonl` |
| 2 | 绑定到已注册工作区 | id 出现在 `~/.dsh/storages/workspace.json` 的 `tables.workspaces[*].sessionIds` |
| 3 | 未归档 | id 不在 `global.archivedSessionIds` |
| 4 | 不是子智能体 | `identity.delegationDepth = 0` 且 `origin ≠ subagent` |
| 5 | 有标题 | `session_projcache` 的 `rows.title.val` 非空 |

- **工作区已注销的孤儿会话不算**（目录还在、侧栏没有入口，统计它们只会让数字对不上）。
- **空会话（无标题）不算**，也不建议打标——它们点了没有内容。
- 因此「全部 / 未打标 / 各标签」三个角标与列表行数始终是同一口径。

## 兼容

- 目标 DSH ≥ 0.2.2-rc.1，Node ≥ 24.9。
- 上游的页签条走 Portal 贴原生 DOM（与它现在塞「视图选项」菜单是同一套路），DSH 升级后可能需要重新适配；
  适配失败时页签条自动隐藏，标签功能不受影响。

## 许可

MIT。上游版权归 youxia；本仓库的修改同样以 MIT 发布。