# dsh-message-clock

给 [DeepSeek Harness](https://github.com/deepseek-ai) 用的“消息时钟”插件：**让模型每次请求都知道当下时间，让界面每条轮次都有时间戳。**

A clock / timestamp plugin for DeepSeek Harness — the model gets the current local time on every step, and the UI shows a live clock plus a timestamp on every completed turn.

## 功能 / Features

| 位置 | 说明 |
| --- | --- |
| 运行时上下文（Host） | 每次装配模型请求时注入一行 `当前时间：2026-11-01 周日 09:36:47 UTC+08:00 [Asia/Shanghai] (epoch 1793497007)`，每一步重新采样，不会缓存旧时间。 |
| 输入框下方（Client） | `⏱ 09:36:57` 实时时钟，每秒刷新，等宽数字，跟随主题色。 |
| 每轮对话末尾（Client） | `🕒 09:33:11 → 09:36:57` 该轮的开始/结束本地时间。 |
| 定时器（Host 工具） | `set_timer` / `list_timers` / `cancel_timer`：模型可以自己定“10 分钟后提醒我”，到点自动把提醒投递回本会话并叫醒模型。 |
| 计时器（Host 工具） | `start_stopwatch` / `stop_stopwatch`：“我去上个厕所，帮我记多久”——开始计时后不打扰你，你在悬浮面板点「完成」，模型收到用时。 |
| 历史消息时间（Host 工具） | `message_times`：模型需要“我们几点聊的”“这事做了多久”时，读会话日志里每条消息的真实时间戳，不再凭空猜。 |

- 全部使用 Harness 主题 token（`--dsw-alias-label-secondary`），不写死颜色，深浅色主题自动适配。
- 读不到时间时**返回 null**，绝不编造时间戳。

## 安装 / Install

本插件是标准的 DSH bundle，由 `plugin_manager` 安装：

```text
plugin_manager install_bundle target "<本仓库的绝对路径>"
```

或者把它放进 profile 的依赖后，用 Loader 补丁 `message-clock` 启用（`cordis.patch.yml` 已随包提供）。

### 从 npm 安装 / From npm

已发布到 npm：<https://www.npmjs.com/package/dsh-message-clock>

```bash
npm i dsh-message-clock
```

装好后把 `node_modules/dsh-message-clock` 交给 `plugin_manager install_bundle`，或在 profile 里把它作为依赖并用 Loader 补丁启用。

### 从 GitHub Release 安装 / From GitHub Release

下载 <https://github.com/elunstark/dsh/releases/download/v1.2.0/dsh-message-clock-1.2.0.tgz> 解压后指向解压目录安装。

安装成功后 Loader 里会出现一行：

```yaml
- insert:
    - id: message-clock
      name: 'dsh-message-clock'
```

## 目录结构 / Layout

```
dsh-message-clock/
├── package.json        # manifest：exports / files / dsh.bundle / dsh.client
├── cordis.patch.yml    # Loader 插入补丁
├── index.js            # Host 半：时间上下文 + 定时器与秒表工具 + 面板 HTTP 桥
├── client.js           # Client 半：composer.dock 实时时钟 + chat.turnTail 轮次时间戳
├── locale/
│   ├── en.json         # 插件管理页标题/描述（英文）
│   └── zh.json         # 插件管理页标题/描述（中文）
└── icon.svg            # 插件图标
```

## 实现要点 / How it works

Host 半（`index.js`）：

```js
export const inject = ['systemPrompt', 'tools', 'schedule', 'webServer', 'sessionPersistence'];

export function apply(ctx) {
  ctx.systemPrompt.context({
    name: 'message-clock',
    order: 60,
    text: () => `当前时间：${formatLocalTime(new Date())}`,
  });
  ctx.tools.register(setTimer);      // ctx.schedule.create
  ctx.tools.register(listTimers);    // ctx.schedule.list
  ctx.tools.register(cancelTimer);   // ctx.schedule.delete
  ctx.tools.register(messageTimes);  // ctx.sessionPersistence.open(id, 'read')
  ctx.webServer.register({ kind: 'exact', path: '/mc-panel-v3/timers', handler }); // 面板数据桥
}
```

`ctx.systemPrompt.context()` 的 `text` 是函数，每次组装 prompt 时求值，所以拿到的是**这一步**的时间，而不是会话开始的时间。

所有 Host 资源都通过 `ctx.tools.register` / `ctx.webServer.register` 注册，返回值是 disposer，插件重载时自动回收；跨重载需要保留的状态（暂停表、秒表、路由登记）挂在 `globalThis[Symbol.for('dsh-message-clock.state')]` 上，避免二次加载时重复注册路由。

Client 半（`client.js`）注册两个 Slot：

- `conversation.composer.dock` → `message-clock-live`
- `conversation.chat.turnTail` → `message-clock-turn`

## 定时器 / Timers

模型可以自己定闹钟，不需要你手动操作：

```text
set_timer(duration: "10m", label: "泡面")
set_timer(duration: "15:30", label: "开会")     # 下一个 15:30
set_timer(duration: "1h30m", label: "炖汤")
list_timers()                                    # 看还有哪些在跑
cancel_timer(id: "schedule-…")                   # 取消（不传 id 取消全部）
```

`duration` 支持 `90s` / `10m` / `1h30m` / `2 小时` / `25`（纯数字=分钟），也支持绝对时刻 `15:30`、`2026-12-03 09:00`。

触发链路：`set_timer` → `ctx.schedule.create({ after_seconds })` → 到点由宿主把提醒作为一条消息投递回本会话 → 会话被唤醒，模型用你设定的 `reminder` 提醒你。因为走的是宿主的 `schedule` 服务，提醒是**持久化**的：进程重启后仍在，错过的提醒会在下次启动时补发。

## 计时器 / Stopwatch

有些事不知道要花多久（上厕所、打电话、下楼取快递），这时要的不是闹钟，而是**秒表**：

```text
start_stopwatch(label: "上厕所")            # 开始计时，不会到点提醒
stop_stopwatch()                            # 模型自己停表（也可指定 id）
```

开始后，悬浮面板顶部出现一行：

```text
⏱ 计时中（1）
上厕所                              00:42
                          [完成]  [丢弃]
```

你回来点「完成」，模型会在 1 秒内收到：

```text
⏱ 用户在悬浮面板上点了「完成」
事项：上厕所
用时：4 分 12 秒（开始 15:59:09，结束 16:03:21）
```

点「丢弃」则作废这条记录。计时**不会**打断你，也不会到点叫你——主动权在你手里。

## 历史消息时间 / Message times

模型上下文里默认只有“现在几点”，没有“上一条消息是几点说的”。需要回溯时，让它查日志：

```text
message_times(limit: 12)     # 默认 12 条，最多 50
```

返回最近几条你与助手的真实时间戳：

```text
🕒 最近 3 条消息（现在 2026-12-02 周三 16:27:15 …）
2026-12-02 周三 16:20:51 …  用户  加上
2026-12-02 周三 16:20:51 …  我    [调用 plugin_manager]
2026-12-02 周三 16:23:13 …  用户  同步就好了…
```

实现：`ctx.sessionPersistence.open(sessionId, 'read')` 以只读方式打开会话日志（不会抢占其他进程的写所有权），只读末尾 3000 个事件，筛出 `user/message` 与 `assistant/message`；注入的运行时上下文（`source.kind === 'runtime-context'`）会被跳过，不会污染结果。

## 悬浮倒计时窗 / Floating panel

有定时器在跑时，输入框下方会出现一张固定悬浮卡（也可在右上角收起），每个定时器一行：

```text
⏰ 悬浮窗演示   07:58    ⏸  ✕
```

- `⏸` 暂停：从 `ctx.schedule` 删掉该定时器，剩余秒数冻存在内存里；再按 `▶` 按原剩余时间重建。
- `✕` 取消：删除定时器。
- 每个动作都会通过 `ctx.schedule.create({ after_seconds: 1 })` **立刻唤醒会话**，把“用户按了暂停/取消、还剩多久”告诉模型，模型随即追问原因（做完了 / 有事先停）。

链路：Client 组件轮询同源 HTTP（`GET /mc-panel-v3/timers?sessionId=…`，返回 `{ timers, stopwatches }`），按钮 `POST /mc-panel-v3/action`；两条路由由 Host 半用 `ctx.webServer.register` 挂在 Web GUI 的同一个 origin 上。客户端拿不到 Host 服务，所以只能走这条桥。

## 已知限制 / Limitations

- Chat 的消息行类型（`conversation.chat.node`）是封闭集合，无法插入自定义消息行，因此时间戳显示在“轮尾”而不是每条消息旁边。
- `turnTail` 的时间来自 `TurnLocation` 对象；不同 Harness 版本字段命名可能不同，插件会自适应扫描，读不到时不渲染。
- 历史消息的**发送时刻**不会自动进入模型上下文（这是 Harness 的行为）；需要精确定位时让模型调用 `message_times` 查日志，它只能看到本会话最近 3000 个事件里的消息。
- 定时器由宿主进程投递：DSH 完全退出期间到点的提醒要等下次启动才补发，不会弹系统通知。
- 暂停状态只存在内存里：DSH 重启后，被暂停的定时器不会自动恢复（运行中的定时器不受影响，它们是持久化的）。
- 计时器（秒表）同样只在内存里：DSH 重启会丢掉正在计时的秒表。
- 悬浮窗走 `ctx.webServer` 同源路由，因此只在 Web GUI 里可见；升级插件后需要刷新页面（F5）才能看到新的面板 UI。

## 更新记录 / Changelog

### 1.4.0

- 新增 `message_times` 工具：模型可按需读取本会话最近若干条消息的真实时间戳（发送时刻、角色、预览），回答“我们几点聊的”“这件事做了多久”。
- 新增 `sessionPersistence` 注入，以只读方式打开会话日志，不干扰正在写入的进程。
- 已过滤注入的运行时上下文（`source.kind === 'runtime-context'`），结果里只留你与助手的真实发言。

### 1.3.0

- 新增计时器（秒表）：`start_stopwatch` / `stop_stopwatch`，适合“记录这件事花了多久”。
- 悬浮面板新增「计时中」区：实时走秒、`完成` / `丢弃` 两个按钮；点完成后模型立刻收到用时。
- 面板路由升级到 `/mc-panel-v3`，并改为「路由注册一次 + 每次加载切换活 handler」，解决了重载后旧处理器被进程缓存、改代码不生效的问题。

### 1.2.0

- 新增悬浮倒计时窗：实时剩余时间 + 暂停 / 继续 / 取消。
- 面板动作会立刻唤醒会话，模型随即追问取消或暂停的原因。
- 新增 `timer_status` 工具与 `webServer` 注入；面板数据走同源 HTTP 桥。
- 修复热重载后路由与 Host 调用失效的问题（状态挂到 `globalThis`，每次加载刷新 live ctx）。

### 1.1.0

- 新增 Host 工具：`set_timer` / `list_timers` / `cancel_timer`，模型可自行设定闹钟式定时器。
- 定时器走宿主 `schedule` 服务：绑定当前会话、持久化、到点自动投递提醒并唤醒会话。
- 运行时上下文补充定时器用法说明；`inject` 增加 `tools`、`schedule`。

### 1.0.1

- README 补充 npm / GitHub Release 两种安装方式（npm 页面同步显示）。
- 无功能性变更，代码与 1.0.0 完全一致。

### 1.0.0

- Host：`ctx.systemPrompt.context` 每步注入当前本地时间。
- Client：`conversation.composer.dock` 实时时钟；`conversation.chat.turnTail` 每轮起止时间戳。

## License

MIT

