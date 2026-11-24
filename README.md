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

标签颜色统一从 [`palette.md`](./palette.md) 的七个槽位里挑（人民币色系：红 / 棕金 / 橄榄 / 绿 / 蓝 / 紫 + 中性灰），不要随手引入新色相。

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
