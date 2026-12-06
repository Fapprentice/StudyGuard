# StudyGuard 4.0（自主进化个人成长外挂系统）

面向自主成长者的**跨设备自主进化个人成长外挂系统**：生理环（手表 + 毫米波雷达）× 行为摩擦环（PC/手机账本 + JITAI）× 认知知识环（Obsidian + FSRS + 费曼）× 本地自主进化大脑（`LLM + Thompson Sampling` + `A-Mem` + `Voyager Skill Library`）。

> 4.0 架构调研与设计见会话报告，桌面端默认打开 `http://127.0.0.1:39100/host3`。

## 4.0 自主进化核心一览

- **ACL 2025 `LLM + Contextual Thompson Sampling` 全自动策略进化（`app-guard/evolution-engine.mjs`）**：分心切屏自动触发策略采样，10 分钟后基于 OS 实测有效学习秒数增量自动结算客观 Reward，持续收敛出只属于你的最优反拖延武器库（零微调成本、彻底杜绝 AI 自我确认偏误）。
- **生活事件记忆层（Life-Context Memory）**：直接对左侧无对话框感「随身意识流副脑」说“这周感冒/出差/冲刺 DDL”即可自动识别写入带 TTL 的阶段记忆，自动开启温柔保护过滤高压干预。
- **Voyager 个人高胜率技能库 & 失效契约自动淘汰**：经客观验收胜率 ≥65% 的策略自动晋升为个人核心技能；14 天零触发的僵尸 `If-Then` 契约自动归档清理。
- **A-Mem 双向反向演化 + 11 大本地 AI 无感托管引擎（`app-guard/ai-autopilot.mjs` + `app-guard/local-ai.mjs`）**：后台串行自动托管活的人格播报、AI 跨界顿悟、无感学习自动草拟 Obsidian 卡片、知识盲区诊断、2 分钟破冰微步、AI 动态编剧奇遇、Obsidian 语义双链补全、低风险 ±5 分钟心流自动调参（写入 `evolution-log.jsonl` 支持一键回滚）、Git Diff 自动写留痕、浏览器扩展右键划词大白话入库、手机局域网扫码拍照视觉入库。
- **局域网零云端三端联动 & OTA 扫码更新**：手机同 Wi-Fi 扫码下载/覆盖更新最新 APK、扫码一键直连配对（免自建云 Relay）与 Android JITAI 契约即时提醒；内置 PBKDF2 + AES-256-GCM 一键加密备份与脱敏诊断包。

## 3.1 双轨演进新增能力

- **前端原生 ESM 模块化工具箱（`app-guard/ui-modules/host3-v31.mjs`）**：与原生「◎ 极简心流（`Alt+Z`）」协同（极简模式下自动淡化退隐），右下角聚合「🔓 费曼解锁」与「✦ 3.1 工具箱」。
- **5 套系统剧本冷启动（`app-guard/growth-templates.mjs`）**：涵盖全方位成长、考研/考公、独立开发/创作、语言精进、作息与精力重塑 5 套脱敏预设剧本（含推荐约束档位与默认 `If-Then` 行为契约）。
- **「费曼考题换娱乐」闭环 & 页面分类 T2 100% 本地化**：额度告急时可通过 30 秒口述费曼抽查解锁 +10 分钟放行额度（支持本地 AI 与纯离线概念核验双兜底，每日防刷上限 4 次）；`pagebrain.mjs` 正式开放 STRATA / Ollama / LM Studio / vLLM 本地端点，实现零云端 API 费用离线闭环。
- **跨周多源因果洞察引擎（`app-guard/causal-insights.mjs`）**：融合手表睡眠/压力、有效专注与娱乐切屏时间分布，在满足冷启动门槛后自动输出睡眠门槛效应、高分心时段热力归因与黄金专注窗口建议。
- **移动端局域网直连 + 扫码配对 + JITAI 行为契约即时提醒**：新增 `/api/mobile/lan-pair`、`/api/mobile/lan-sync`、`/api/mobile/jitai-policy` 与 Android 端 `LanDirectClient.kt` / `JitaiGuard.kt`，同 Wi-Fi 免自建云 Relay 即可直连，娱乐 App 额度告急时弹出高优先级 `If-Then` 契约提醒。
- **一键加密备份 / 恢复 & 脱敏诊断包（`app-guard/backup-diagnostics.mjs`）**：支持 PBKDF2 + AES-256-GCM 口令加密导出、白名单防穿越恢复（恢复前自动留存 `pre-restore` 快照）及自动抹除 Token/API Key/用户名路径的排障诊断包下载。

## 3.0 核心升级一览

- **P0 可信账本（`app-guard/quota2.mjs`）**：内部整数秒结算、`eventId` 幂等防重放、`epoch` 重置代次隔离（彻底杜绝重置后旧手机消费复活）、持久化暂停区间与应急放行、原子落盘与 `ledger-events.jsonl` 因果流水。
- **全自动无感托管引擎（Autopilot · Ambient Intelligence）**：
  - **无感深度学习自动结算**：直接读取 OS 实测有效学习秒数，每满一轮心流推荐时长自动入账 EXP 与娱乐预算（零手动点击）；
  - **自动日常打卡 & 试炼联动**：依据实测时长与手表体征自动点亮日常支线，完成主线自动推进对应阶段试炼节点；
  - **主线零空窗续接 & 自动奇遇 & 晚间自动史官封存**：主线为空时自动从试炼或短板维度续接，学习满 5 分钟自动觉醒每日奇遇，每晚 21:30 后自动撰写《宿主修行纪要》并归档 Obsidian/Logseq 兼容 Markdown 年鉴（`<dataDir>/vault/`，含 `[[概念双链]]`）；
  - **习惯回路自动重塑**：监测到某娱乐站点 30 分钟内引发 ≥3 次分心切屏时，自动进化铸造定向 `If-Then` 行为契约，并在浏览器扩展 JITAI 胶囊中即时拦截（践行当场 `+15 EXP`）。
- **12 大认知与行为科学引擎（`app-guard/growth.mjs` + `app-guard/host3.html`）**：
  - **FSRS 简化幂律遗忘曲线**（精准间隔回忆） · **Gollwitzer `If-Then` 执行意图契约** · **WOOP 心理对比障碍预演**；
  - **Csikszentmihalyi 心流通道** · **昼夜黄金时段 + 90 分钟超日节律（BRAC）** · **Banister 精力准备度（Readiness 0–100）**；
  - **Deci & Ryan SDT 三维内驱力 + 秩序度** · **Sophie Leroy 注意力残留监测** · **Bjork 交错学习调度** · **Arthur 技能生锈预警** · **Dreyfus 五阶技能境界** · **Lally 实挣护签晶盾**；
  - **斯坦福生理叹息 60 秒神经重置舱** · **40Hz 伽马双耳节拍心流声场** · **本地双语 BM25 RAG 长期记忆与交互式知识星图 SVG** · **AI 战略周报诊断（Kolb 经验学习圈）**。
- **可执行副脑 & 极速交互快捷键**：
  - 副脑支持自然语言/语音（Web Speech API）直接立项主线、铸造契约、触发奇遇或启动推进，并支持可选 Web Speech TTS 语音播报；
  - 快捷键：**`Alt+Shift+S`** 呼出/隐藏主界面｜**`Alt+Shift+H`** 唤出置顶可操控「悬浮系统眼」HUD｜**`Alt+Z`** 切换心流极简模式｜**`Ctrl+K`** 打开全局命令面板。
- **跨端三屏联动**：电脑、手表（`StudyGuard-Watch-0.1.0-debug.apk`）、手机（`StudyGuardMobile-0.1.0-debug.apk`）共享倒计时、精力值 Readiness、心流通道、超日休整提醒、事件与属性；三端已统一为深墨 × 成长刻度环 × 四芒星图标。
- **AI 系统大脑 / MCP（`app-guard/agent.mjs`）**：暴露 `growth_dashboard`、`memory_search`（本地 BM25 RAG）、`quest_create`、`quest_review` 工具，受 `observer / coach / admin` 权限边界约束。

---

## 基础规则（沿用与演进）

| 项 | 规则 |
|---|---|
| 月度额度 | 每月 1 号发 100 分钟，月末清零，不结转 |
| 兑换 | 有效学习 1 分钟 → 2 分钟额度；道具可加，上限 1:4 |
| 消耗 | 学习页不扣、白名单不扣，其余前台时间照扣 |
| 消耗分档 | 日常程序 1 分钟扣 1；游戏 1 分钟扣 2（`config.json → charge.rules` 按进程名匹配）；浏览器仍按页面分类（学习 ×0 / 中性 ×1 / 娱乐 ×2） |
| 工作 | **完全不监控**：不计时、不统计、不扣额度 |
| 有效分钟 | 每分钟 ≥2 次滚轮/点击/按键才算，鼠标移动不算；连续 45 分钟强制休息 5 分钟 |
| 任务 | 每天一个本地固定 30 分钟学习任务 + 一个 Agent 个性化随机任务（估时 5–30 分钟）；固定任务不依赖 Agent，随机项须在当天 23:00 前回填；两项自动有效分钟不重叠，且随机项不与前一天重复 |
| 任务奖励 | 第 1/2 条系数 1 / 0.7，按任务配置给额度或道具 |
| 惩罚 | 当天一条都没完成 → 跨日抽签：降比例（1:0.5，2 天）或压额度（−20 分钟） |
| 额度有效期 | 学习换来的额度不单独设有效期，跟着月度池月末清零 |

固定任务由守护本机按派发时间发布；随机项由已接入的 Agent 根据近期学习备注、历史和任务状态生成，需轮询 `jobs_pending`。两项使用不重叠的自动有效学习分钟；手机用量与手表健康数据已接入，手表数据只作学习状态/任务证据，不直接扣额度。
## 目录

```
D:\d\dist
├─ app-guard\            守护主程序
│  ├─ guard.mjs          路由 / 计时 / 计费 / 任务结算
│  ├─ mobile.mjs         手机用量拉取、分类与增量扣池
│  ├─ watch.mjs          手表健康快照拉取与学习状态
│  ├─ quota2.mjs         月度额度池账本
│  ├─ validtime.mjs      有效分钟采样
│  ├─ taskv2.mjs         任务证据判定与奖励计算
│  ├─ system.mjs         成长 / 随机奖励 / 道具
│  ├─ brain.mjs          人格与措辞
│  ├─ pagebrain.mjs      页面判定 T0/T1/T2
│  ├─ agent.mjs          Agent 接口与 MCP 工具
│  ├─ extension\         浏览器扩展（Chrome / Edge）
│  └─ config.json        默认配置
├─ learn-tracker\学习计划系统.html   单文件界面
├─ relay\                手机用量云中转（Docker + Node）
├─ android\              Android 采集端（Kotlin）
├─ docs\                 规格与历史交接资料
└─ build\                当前 portable 构建产物（重新构建可覆盖）
```

## 运行

```
node app-guard\guard.mjs --all              # 守护 + 面板（默认 39100）
node app-guard\guard.mjs --quota2           # 看月度池与今日有效分钟
node app-guard\guard.mjs --tasks            # 看今日任务与判定理由
```

数据在 `%APPDATA%\study-guard\data`：
- `monthly.json` 月度池（base / earned / used / penalty / bonus）
- `mobile.json` PC 端手机同步 token（不要公开分享）
- `mobile-state.json` 手机累计用量的已核对/已扣费状态
- `watch-state.json` 手表健康快照缓存（心率/血氧/压力/皮肤温度/睡眠/血压）
- `quota-audit.jsonl` 额度流水审计（时间、类型、变动分钟、变动后余额、来源）
- `validtime.json` 今日有效分钟采样
- `tasks.json` 今日任务与历史
- `system.json` 等级、背包、消息
- `study.json` 学习记录
- `config.json` 配置（`quota2` / `task2` 两段是 v2 新增）
- `agent.json` Agent 访问令牌与权限配置

整目录备份前先退出 StudyGuard；其中可能含页面分类 API Key、Agent 访问令牌和个人学习状态。备份文件应保存在受保护的位置，不要公开分享。恢复时先关闭应用，再复制回此目录。

## 打包

```
cd /d D:\d\dist
npm run dist
```

electron 必须锁 `45.4.1`（写 `^` 会装 45.5.0，本地缓存里没有）。
`node_modules\electron\dist` 是从缓存 zip 手动解压的。

## 从 v1 迁移

1. 备份 `%APPDATA%\study-guard\data`
2. `config.json` 增加 `quota2` / `task2` 两段，删掉 `task.rewardPerDone`、`study.targetMinutes`、`system.loot`（旧池会覆盖默认值）
3. 首次启动自动建 `monthly.json`（100 分钟）与 `validtime.json`
4. 旧任务按「有效分钟」重新判定；想立刻换成 v2 任务，点界面「换一批」

## 手机用量（可选）

Android 端（`android/StudyGuardMobile-0.1.0-debug.apk`）只采集各应用前台时长与启动次数，经自有云 relay（`relay/`）回传；PC 按“学习 ×0、视频 ×2、游戏 ×3、娱乐 ×1”从同一月度池扣减，启动次数只记录。首次拉取建立基线，不追溯历史。

部署、接口和权限说明见 [docs/手机同步-接口与部署.md](docs/手机同步-接口与部署.md)。

## 手表健康（可选）

小米手表 5 端 App（`android/StudyGuard-Watch-0.1.0-debug.apk`）通过系统 `MiHealthService` 采集心率、血氧、压力、睡眠，读取皮肤温度传感器；血压在未校准/未开放时显示“未校准”。数据经同一个云 relay 回传，PC 在“额度守护 → 手表健康”里查看，并按睡眠/压力/心率给出“状态平稳 / 睡眠不足 / 压力偏高 / 心率偏高”的辅助判断。

- 手表端主界面显示共享月度额度余量、六项健康指标、同步/测量按钮。
- 自动同步用 JobScheduler 每 15 分钟运行一次；有 Wi-Fi 或 eSIM 网络即可，不要求 eSIM 已激活。
- 手表设备名默认 `watch-grasslte`，需要在 relay 的 `RELAY_DEVICE_TOKENS` 中有对应 token，并在 PC 配置 `mobile.publishDevices` 中加入该设备名，PC 才会把额度快照推给它。
- 手表数据只作为学习状态和任务证据，不参与扣费。

探针和接口细节见 [docs/手表探针-结果.md](docs/手表探针-结果.md)。

## 已知取舍

- **单日不封顶 + 兑换不设有效期**：月初猛学 5 小时可换 600 分钟，够用到月底，此时 100 分钟基础额度意义不大。
- **额度主要在这台电脑上执行**：手机和手表数据只做辅助判断，不能替代电脑侧拦截。
- 成就 18 个只播报、没有奖励；开箱没有保底。
