# StudyGuard（可信行动—娱乐契约与专注工作台）

本地优先的**专注执行 × 娱乐预算账本 × 成果知识沉淀**桌面工作台：把「真实有效学习 / 推进」转化为可验证的娱乐额度与成长币，以**纯 Aurora 玻璃态多视图界面**与**置顶专注悬浮窗（HUD）**统一呈现。

> 桌面端默认打开 `http://127.0.0.1:39100/host3`（`Alt+Shift+S` 呼出主窗，`Alt+Shift+H` 呼出置顶专注悬浮窗 `http://127.0.0.1:39100/hud`）。

---

## 项目、时段、主动质疑与限权计划调整（4.9.2-rc.3）

在「今日任务 → 项目与时段」选择主线，确认一个项目的价值、每周结果、验收方式、时间预算、保护时段和复查条件。可选的本机 AI 起草只读取所选标题与下一步，要求已启用本机 OpenAI 兼容端点。草稿不会自动生效。保护时段按每天的本机时间填写，如 `12:00-13:00,18:00-19:00`。

- 今日可手动安排两个时段。固定、已开始、已锁定或正在专注的时段不能移动。首页手动指定主线优先于时段，重新保存今日安排可取消指定。进行中的专注始终优先。当前阶段暂不启用强制站点拦截（留待 3B 承诺模式）。
- **副脑质疑与复查（第二阶段）**：在右上角「系统设置 → 副脑质疑与复查」显式开启（默认关闭）。仅在非专注、非休息、非静默且自动托管运行时呈现，每天最多 2 次，同一主题至少间隔 24 小时；首页异议卡实际展示后才计次。支持本地规则回应或纯讨论本机 AI 辩论（无工具执行权限、校验 `evidenceId`），主动追问最多 2 轮，默认不保存讨论原文（可单独开关，关闭即清理已存原文）。支持采纳、坚持原计划（停止同事件打扰）、稍后复查、判定 AI 有误（停止同主题打扰）以及约定复查核对；连续两次由本人确认未达标且核对反例与外部依赖后触发项目价值复核。
- **限权计划调整（第三阶段）**：在「项目与时段 → 计划调整」或「系统设置 → 计划调整与授权」中由本人显式配置（默认关闭，普通聊天、模型输出、项目笔记与外部 Agent 均无写权限）。支持先执行无副作用的**模拟检查**与**前后差异预览**，可选择**单次确认模式**或**限权自动交换模式**。硬边界：仅交换同一项目内今日未开始、等长、非固定、非核心锁定且落在授权时间窗口内的两个弹性时段，单时段最多移动 30 分钟、每天至多 1 次、授权最长 7 天，不削减休息、不拉长工时、不改写原主线顺序。进入多轮讨论、明确坚持/纠错或手改计划会立即冻结并作废冲突提案；确认执行按提案 ID 幂等防重放；支持**一键撤销**（若后续已手改或时段已开始则禁止覆盖恢复，且撤销后当日不再重复排同一方案）、**暂停今天**、**立即撤权**与**关闭全部主动行为**。
- 在副脑输入「你凭什么这么说」查看本机依据，「当前异议」查看只读质疑状态，「排程授权」查看只读排程与回执状态。只有从本机主窗或 HUD 直接启动、已关联主线且通过有效分钟判定的采样才计为实测。缺失时段未知。线下确认与实测按时间并集计算。交付回执只作证据，Git 和自动记录不扣项目预算，也不会触发预算质疑或自动交换。
- 在「凭什么这么说」中排除或恢复单条记录，会立即使依赖旧证据的待处理异议失效。重新确认项目会开启新版本，清空本期项目证据、今日时段与待处理讨论。删除项目记忆后停止读取该项目。上述操作均不更改原始主线、学时与娱乐额度。
- 采样切换时间以新守护首次成功采样为准。本地 state.sqlite 保留运行标记和分日记录，旧版未标记时段不回填。切换运行包前应备份原程序和数据目录，保留回退点。

## 核心定位与保留能力

1. **纯 Aurora 统一工作台（`app-guard/host3.html` + `ui-modules/host3.css` + `host3-app.js` + `aurora-*.mjs`）**
   - 共享顶部 Aurora 玻璃态顶栏、日间晴空 / 深墨夜间双主题与全视图常驻副脑输入框（`#deskAsk` / `#deskAnswer`）。
   - 四大纯净视图：**今日**（主线焦点 + 发光 Aurora 光球 + 7 日星图卡 + 节奏轨 + 锁定今日核心任务）、**任务**（主线 / 支线 / 阶段试炼 / `If-Then` 行为契约 / FSRS 间隔回忆）、**成长**（境界概览与属性星图 / **3D Full-Art VMAX 全息奖励商店** / 成长编年史）、**知识库**（星座知识星图 + Obsidian 同步 + 双栏阅读器）。
   - 统一原生弹窗中心：`#aiHubDlg`（本地 AI / 云端 AI / 本机 CLI Agents / 加密备份与诊断 / **微内核能力插件管理**）、`#feynmanUnlockDlg`（费曼口述换娱乐额度）、`#devicesDlg`（Windows 应用白名单 + 小米手表体征）、`#ledgerDlg`（时间钱包与因果流水）。

2. **微内核可插拔能力架构（`plugin-kernel.mjs` + `plugin-*.mjs`）**
   - 四个可选能力作为独立插件挂载到微内核：`vision-camera`（本地摄像头视觉感知）、`watch-sync`（小米手表 5 体征与额度同步）、`obsidian-sync`（Obsidian 双向知识库）、`ai-engine`（多引擎 AI 与本地模型）。
   - 插件启停持久化至 `plugins.json`（纳入加密备份白名单）；关闭任意插件会即时回收定时器/文件监听/感知总线设备、对受控路由返回 `503 plugin_disabled`、自动隐藏对应顶栏与弹窗入口，同时核心账本、任务与专注工作台完全离线可用。

3. **多引擎 AI 副脑与可执行动作（`ai-router.mjs` + `cloud-chat.mjs` + `local-cli-agents.mjs` + `copilot-actions.mjs`）**
   - 统一路由本地 LLM（Ollama / LM Studio / vLLM / llama.cpp）、云端模型与本机 CLI Agent（Claude / Codex / Gemini 等），支持图片识图、语音输入（Web Speech / 本地 ASR）与结构化系统动作及二次确认卡片。
   - 摄像头本地视觉感知（`#deskVision` + `#deskCamSnapBtn` + `/api/camera/pulse`）：按需抓拍桌面画面给副脑分析或辅助专注状态判定，数据不出本机。

4. **置顶专注悬浮窗 HUD 与统一光球状态机（`hud.html` + `hud-app.js` + `orb-state.*` + `focus-audio.mjs`）**
   - 悬浮窗内置副脑光球、四档时长滑杆与专注**开始 / 暂停 / 继续 / 取消**控制，并支持内置白噪音与 40Hz 双耳节拍声场。
   - `orb-state.mjs` 通过 `localStorage` + `BroadcastChannel` 在主窗光球、回复迷你光球与悬浮窗之间毫秒级同步 `idle / focus / rest / thinking / listening / error` 状态。

5. **可信时间账本、每日活动实证与费曼换娱乐闭环（`quota2.mjs` + `validtime.mjs` + `daily-activity.mjs` + `growth*.mjs`）**
   - 内部整数秒结算、`eventId` 幂等防重放、`epoch` 重置代次隔离、持久化暂停与应急放行，以及 `ledger-events.jsonl` 因果审计流水。
   - `daily-activity.mjs` 按半开时间区间合并 PC 与移动端已观测时段（去重跨端重叠，不臆造缺失小时），支持每日锁定 1–3 条核心任务并仅计入锁定后经核验的真实产出或费曼通关，为离线跨周因果洞察（`causal-insights.mjs`）提供严格事实底座。
   - 额度告急时可通过 30 秒费曼口述验证解锁 `+10` 分钟放行额度（支持本地 AI 与离线概念核验双兜底，服务端强校验每日 4 次上限）。
   - 3D 全息现实奖励商店将真实专注与 Git 提交转化为成长币，支持自定义现实犒劳卡片兑换。

6. **Obsidian 双向同步与 Git 留痕（`obsidian-bridge.mjs` + `growth.mjs`）**
   - 成果与笔记按 `vault/` Markdown 格式与 Obsidian 仓库双向同步（严格校验仓库路径边界防路径穿越）；支持追踪本地 Git 仓库提交自动沉淀为成果。

7. **小米手表 5 体征与额度同步（`watch.mjs` + `relay/`）**
   - 通过精简版中转服务 `relay/` 接收手表心率、血氧、压力、皮温、睡眠快照并回推共享月度额度余量；手表数据仅作为专注精力状态与任务证据参考，不直接扣减电脑额度。

8. **安全与本地隐私基线**
   - 回环 HTTP 服务强制 `Host` 白名单防 DNS Rebinding；ASR 禁止客户端覆写 `asrBaseUrl` 防 SSRF；密码哈希采用 PBKDF2-SHA256；内置 PBKDF2 + AES-256-GCM 一键加密备份/恢复与脱敏诊断包（`backup-diagnostics.mjs`）。

---

## 基础规则

| 项 | 规则 |
|---|---|
| 月度额度 | 每月 1 号发 100 分钟，月末清零，不结转 |
| 兑换 | 有效学习 1 分钟 → 2 分钟额度；道具可加，上限 1:4 |
| 消耗 | 仅前台娱乐应用规则和新鲜可见的娱乐页按倍率计费，白名单、空闲、暂停免扣。超额单列，不抵扣新奖励 |
| 工作 | **不监控**：不计时、不统计、不扣额度 |
| 有效分钟 | 每分钟 ≥2 次滚轮/点击/按键计入，连续 45 分钟触发休息提醒 |
| 任务 | 每日主线、日常支线与阶段试炼结合实测有效分钟与成果留痕结算 |

---

## 目录结构

```
.
├─ main.js                Electron 桌面入口（Fuses、托盘、快捷键与打包自检）
├─ app-guard/             守护服务、Web 工作台与核心业务模块
│  ├─ guard.mjs           HTTP 服务、进程计时、白名单与命令行入口（已拆出 `guard-probe-win.mjs` / `guard-ext-mcp.mjs` / `guard-legacy-system.mjs` / `guard-dev-auth.mjs` / `guard-agent-jobs.mjs` / `guard-autopilot-loop.mjs` / `guard-page-engine.mjs`）
│  ├─ plugin-kernel.mjs   微内核插件注册表与路由门控（搭配 `plugin-camera.mjs` / `plugin-watch.mjs` / `plugin-obsidian.mjs` / `plugin-ai-hub.mjs`）
│  ├─ host3.html          纯 Aurora 多视图主工作台
│  ├─ hud.html            置顶专注悬浮窗
│  ├─ ui-modules/         前端资源（host3.css / host3-app.js / aurora-hub.mjs / aurora-cmd.mjs / aurora-voice.mjs / aurora-kb.mjs / aurora-devices.mjs / aurora-fx.mjs / aurora-vision.mjs / aurora-wellness.mjs / hud-app.js / orb-state.* / focus-audio.mjs）
│  ├─ routes-*.mjs        API 路由（growth / ai / copilot / integration / system）
│  ├─ ai-router.mjs / cloud-chat.mjs / local-cli-agents.mjs / local-ai.mjs / local-ai-runtime.mjs / copilot-actions.mjs
│  ├─ growth*.mjs         任务、专注会话、FSRS、商店、知识星图与成果引擎
│  ├─ quota2.mjs / validtime.mjs / daily-activity.mjs / causal-insights.mjs / state-db.mjs / storage.mjs / secret-store.mjs
│  ├─ obsidian-bridge.mjs / watch.mjs / backup-diagnostics.mjs / pagebrain.mjs
│  ├─ verify-package-resources.mjs  打包资源静态依赖校验
│  ├─ extension/          Chrome / Edge 浏览器扩展
│  └─ config.json         默认配置
├─ relay/                 小米手表体征与额度快照中转服务及测试
├─ android/               小米手表 5 / Android 工程源码
└─ build/                 electron-builder 输出目录
```

---

## 运行与验证

```powershell
npm install
npm start                                      # 启动 Electron 桌面应用
node app-guard/guard.mjs --all                 # 启动守护循环 + Web 工作台（默认 39100）
node app-guard/guard.mjs --ui 39100            # 仅启动 Web 工作台（不计时）
npm run verify                                 # 全量门禁：ESLint(--no-inline-config) + 打包资源校验 + 全部单元测试
npm run dist                                   # 打包 Windows x64 portable（输出至 build/）
```

### 本地数据目录

运行数据默认位于 `%APPDATA%\study-guard\data`（可通过环境变量 `GUARD_DATA_DIR` 指定隔离目录）：
- `monthly.json` / `quota-audit.jsonl` / `ledger-events.jsonl`：月度额度池与可信账本流水
- `validtime.json` / `tasks.json` / `growth-*.json`：有效学习采样、任务、成长档案与知识库成果
- `watch-state.json`：手表健康快照缓存
- `plugins.json`：微内核能力插件启停状态
- `config.json` / `agent.json`：配置与本机 Agent 令牌

> 备份时请先退出 StudyGuard，或直接使用工作台内「设置 → 本地 AI / 备份中心 → 加密备份」导出 AES-256-GCM 加密归档。

---

## 小米手表 5 同步（可选）

小米手表 5 端 App 通过 `MiHealthService` 采集心率、血氧、压力、睡眠与皮肤温度，经 `relay/` 回传至本机，并在工作台右上角「终端白名单与手表体征 → 手表体征」查看。
- 自动同步每 15 分钟运行一次（Wi-Fi 或 eSIM 均可）；
- 需在 relay 的 `RELAY_DEVICE_TOKENS` 中配置对应设备 token，并在本机配置 `mobile.publishDevices` 中加入设备名（如 `watch-grasslte`）以回推共享月度额度快照。
