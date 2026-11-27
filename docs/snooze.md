# 压制（snooze）：AI 专用，无界面入口

## 一句话

会话可以被「压」到某个时间点之后；压着的时候排在**普通会话之后、「等待中」之前**，行上的「上次反馈时间」直接换成 **（HH:MM 解锁）**；到点自动回到普通分组。

## 谁用

只有 AI 用。界面上没有按钮，也不需要 —— 你在一个专门的 AI 窗口里，把会话 id 和「压多久」告诉它，它调 API 即可。

## AI 怎么调

```powershell
# 压制 +2 小时 / 到今晚 21:00 / 到指定 ISO 时间
node scripts/labels.mjs snooze <sessionId|this> +2h
node scripts/labels.mjs snooze session-xxxx 21:00
node scripts/labels.mjs snooze session-xxxx 2026-11-28T09:00:00

# 解除
node scripts/labels.mjs unsnooze <sessionId|this>
```

或直接走 HTTP（本机回环 + `X-DSH-Local-Token`）：

```
POST /youxia-session-labels/api
{ "op": "snooze", "sessionId": "session-…", "until": 1790000000000 }
{ "op": "unsnooze", "sessionId": "session-…" }
GET  /youxia-session-labels/api   → 返回里带 "snoozes": { "<id>": <毫秒时间戳> }
```

## 排序与显示

```
置顶
未压制（普通）
被压制      ← 按解锁时间升序；行上显示（14:00 解锁）
等待中      ← 永远最后
```

- 时间格式：当天只显示 `HH:MM`，跨天显示 `M/D HH:MM`。
- 解锁时间一到，下一次刷新（5 秒轮询 / 窗口聚焦）自动回到普通分组，行上的时间还原成相对时间。
- 存储：`~/.dsh/session-labels/labels.sqlite` 的 state 里 `snoozes` 字段（和标签同一份数据），不会写到会话文件里。

## 状态

- [x] 存储层 `snooze` / `unsnooze`（校验必须是将来时间）
- [x] HTTP API 暴露，返回快照带 `snoozes`
- [x] CLI `scripts/labels.mjs snooze|unsnooze`（支持 +90m / +2h / +3d / 14:00 / ISO）
- [x] fork 侧边栏排序三段 + 行上「（HH:MM 解锁）」
- [x] 旧插件那套排序同步（若回退到旧侧栏，则只有排序没有显示改写）——回退排序同为「普通 → 被压制（按解锁时间）→ 等待中」，行上不显示解锁时间
## 组内三段（2026-11-27 追加）

不再按「目标模式 / 任务模式」分开写逻辑，只看会话的**当前状态**：

| 段 | 判定 | 依据字段 |
|---|---|---|
| ① 需要我反馈 | 目标受阻/暂停，或会话停在等你回答上 | `goals[id] ∈ {blocked, paused}` 或 `byId[id].pendingInteraction !== undefined` |
| ② 正在跑 | 目标在转圈，或回合进行中 | `goals[id] === 'active'` 或 `byId[id].running` |
| ③ 其余 | 按「越久没动越靠上」 | `updatedAt` 升序 |

整体顺序：置顶 → ① → ② → ③ → 被压制（按解锁时间）→ 等待中。

所以「目标受阻/暂停」会自动弹回①，目标在跑就落到②，不会出现「目标一直不反馈却占着前排」。
