---
name: dsh-session-labels
description: 管理 DeepSeek Harness (dsh) 桌面版的会话——给会话打标签 / 取消标签 / 新建 / 删除标签、改会话标题、归档与取消归档、把会话雪藏到某个时间（snooze，也叫压制 / 挂起 / hang off）。用户说「给 XX 会话打上 YY 标签」「把 XX 雪藏到明天」「把 XX 压到 17 点」「XX 先挂两小时」「归档 XX」「把 XX 会话改名叫 YY」，或要按标题查 dsh 会话的 id、看现有标签时用。
---

# dsh 会话：标签、雪藏、改名、归档

全部走一个脚本。下文 `L` 代表：

```bash
L() { node "{{CLI}}" "$@"; }
```

## 1. 先找到会话

```bash
L find 英语          # 标题含「英语」的会话：id、标题、多久没动、标签、雪藏到几点
L find               # 全部可见会话
L find 英语 --json   # 机器可读
```

- 在 dsh 会话里操作当前会话：id 写 `this`。
- 命中多条就把清单给用户挑，不猜。

## 2. 标签

```bash
L tag <id> 论文 重要         # 按标签名写，一次可多个；标签不存在会报错并列出全部标签
L untag <id> 论文
L create 论文 --color '#5B8DEF' --icon '📎'
L list                       # 现有标签
L remove 论文                # 删标签，连同所有会话上的关联
```

- 新标签的颜色从插件仓库的 `palette.md` 里挑（Tailwind 400 一档）。
- 名为「等待中」的标签有排序含义（沉到最后）；其它标签只做分类。

## 3. 雪藏（snooze；也叫压制、挂起）

```bash
L snooze <id>                          # 默认：压到下一个 04:00
L snooze <id> 明天                     # 分界线是每天凌晨 4 点
L snooze <id> 明天 14:00
L snooze <id> +2h                      # 也支持 +90m / +3d
L snooze <id> 17:00                    # 当天已过就到明天
L snooze <id> --forever --note '等评审'
L unsnooze <id>
```

- 雪藏没有界面入口，只由 AI 设。输入只有两样：哪个会话、到几点。
- **默认分界线：每天凌晨 4 点**。04:00 之前还算前一天；不给时间就压到下一个 04:00，不用每次问用户。
- 没写 `--note` 会自动挂一条默认提示词「分界：每天 04:00…」，悬浮可见。
- 到点自动解除；用户在这个会话里说话也会立刻解除。
- 只在侧栏开着「智能排序」时影响排序：被雪藏的排在正在跑的之后、「等待中」之前，先解锁的在前；行上的时间换成「HH:MM 解锁」。
- 雪藏不改会话内容，不归档，不删东西。

## 4. 改名与归档

```bash
L rename <id> 新标题
L archive <id>
L unarchive <id>
```

## 5. 先问再做

- `remove`、`archive`：先列出会动到哪些会话，等用户点头。
- 用户点名要的操作（「把英语压到 17 点」）直接做，做完回一句结果。

## 6. 找不到服务时

脚本的查找顺序：`--url` → 环境变量 `DSH_WEB_URL`（dsh 会话里自带）→ 宿主落盘的 `~/.dsh/session-labels/web-<profile>.json`（默认优先 `desktop`）。

- 报「找不到正在运行的 dsh」：dsh 没开，或宿主还是不落盘的旧版本。查 dsh 是否在运行；端口在启动输出的 `dsh web: http://127.0.0.1:<端口>/` 一行里，用 `--url` 指定。
- 报「读不到 local.token」：插件没跑过。
- 多个 profile 同时开着：加 `--profile <名字>`。
