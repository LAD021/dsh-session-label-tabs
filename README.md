# dsh-session-label-tabs

DSH 会话标签**页签**：在侧栏会话列表上方按标签分页签，点一下只看该标签的会话。

> Fork 自 [dsh-session-labels](https://github.com/fujingzhai/youxia-dsh-plugins/tree/main/dsh-session-labels)（MIT，作者 youxia）。
> 上游提供标签的增删改、悬浮打标、标题着色 / 标签符号与「视图选项 → 按标签筛选」；本仓库只做一件事：
> 把那个埋在菜单里的筛选变成**一眼可见、一点即切的页签条**。

## 目标

侧栏会话列表上方一条页签：

```
[ 全部 ] [ 未打标 ] [ 等待中 ] [ 运行中 ] [ 小任务 ] [ 实验主线 ] [ 指挥使 ]
```

- 点一下 = 只看该标签的会话；再点「全部」回到不筛选。
- 选中态高亮、标签多时横向滚动、右键页签可多选（并集 / 交集）。
- 筛选复用上游已经在用的 `filter = { ids, mode, untagged }`：它喂给原生列表的是**过滤后的快照**，
  分页、远程搜索、手动排序保护都跟着走，不是「隐藏几行」。

## 状态

- [x] 从上游 0.1.4 源码 fork，改包名与 bundle patch
- [ ] 页签条渲染（Portal 挂在会话列表容器前）
- [ ] 设置项：是否显示页签、哪些标签上页签、位置
- [ ] 适配失败时自动不显示（不得影响原有标签功能）

## 安装（开发中）

```powershell
dsh plugin --profile desktop add "link:<本仓库路径>"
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
  `icon` 为空字符串则回到彩色圆点。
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

### 会话级操作（改标题 / 归档 / 压制）

标签库之外，同一路由也转发 Host 自己的会话服务：

| op | Body | 走哪个 Host 服务 |
|---|---|---|
| `title` | `{op:"title", sessionId, title}` | `ctx.sessionController.rename`（追加 `title` 事件，用户改名会钉住标题） |
| `archive` | `{op:"archive", sessionId, archived:true\|false}` | `ctx.workspaceController.archiveSession / unarchiveSession` |
| `snooze` | `{op:"snooze", sessionId, until}` | 标签库的 `snoozes`（AI 专用，见 [docs/snooze.md](./docs/snooze.md)） |
| `unsnooze` | `{op:"unsnooze", sessionId}` | 同上 |

CLI：`node scripts/labels.mjs rename <id|this> 新标题`、`... archive <id>`、`... unarchive <id>`、`... snooze <id> +2h|17:00`、`... unsnooze <id>`。

## 技能：让 AI 助手会改标签、压制、改名、归档

包里带 `skills/dsh-session-labels/SKILL.md`，内容就是上面这套 CLI 的用法。装进本机技能目录：

```powershell
npm run skill:install        # 默认装到 ~/.agents/skills/dsh-session-labels/SKILL.md，可重复执行
```

装好后对 AI 说「把英语学习压到 17 点」「给 XX 会话打上论文标签」即可。

## 新会话自动跟随标签

停在**某一个标签**下新建会话时，自动把该标签打到新会话上（默认开启，设置页可关）。

- 只对单标签筛选生效：全部 / 未打标 / 多标签都不跟。
- 判定方式是「侧栏会话列表里出现了之前没见过的 id」，所以：
  - 空会话（没发第一条消息）不会立刻进列表，实际多在第一条消息落地时打标；
  - 同时段在别处新建的会话也可能被带上标签——介意就把开关关掉。
- 开关存在 `localStorage` 的 `youxia-session-labels:follow`。

## 智能排序（视图选项 → 排序方式 → 智能排序）

宿主的「排序方式」只有「手动排序 / 最近更新」两项，且菜单写死在 Host 里、没有插槽。插件在菜单弹出时用 MutationObserver 把 **智能排序** 插到「最近更新」后面：

```
置顶会话（块内同一套规则排）
没在跑的会话（越久没回复越靠上）
正在跑的会话（回合在飞，或刚停不到一分钟；目标启用着但没在跑的不算）
被压制的会话（按解锁时间）
带「等待中」标签的会话
```

实现（2026-11-26 重写）：

- 从官方 `sidebar.workspaces` 条目上取视图存储句柄（`entry.store.create()`），把 `orderBy` 写成自定义值 `yxsl-smart-sort`，并按工作区把算好的顺序写进 `sessionOrderByAccount`。官方渲染在非「最近更新」时一律读账本，宿主的顺序同步只在「手动排序」下运行——因此不再包组件、不掐 `syncSessionOrders`、不禁拖拽。
- 用户拖拽或选原生两项时 `orderBy` 变回 `manual` / `updated`，插件视为退出并停止写入；再选「智能排序」可随时回来。卸载插件时自动还原进入前的排序方式与手动顺序。
- 规则只有一份实现：`lib/rank.js`（置顶块 → 没在跑的（旧→新）→ 正在跑 → 被压制按解锁时间 → 等待中），每次用当前时间现算；
  置顶块内也是这个顺序，由宿主重新置顶来落实（`arrangePins`，只动需要挪动的）；
  压制期间行上的相对时间换成带小锁的胶囊（🔒 HH:MM 解锁）；解除后、你回话前挂琥珀色的对话气泡图标。改规则只改这个文件，再跑 `npm run build:client` 内联进客户端。
  压制（AI 专用）见 [docs/snooze.md](./docs/snooze.md)。测试：`npm run test:all`（单测 + 隔离实例端到端）。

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