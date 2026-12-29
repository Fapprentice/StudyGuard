# 浏览器页面分类扩展

把当前网页的标题、标签和正文片段上报给本地额度守护（`guard.mjs`），
由 `pagebrain.mjs` 判成 **学习 / 中性 / 娱乐** 三档，守护再据此决定计费倍率：

| 判定 | 倍率 | 效果 |
|---|---|---|
| 学习 | ×0 | 不扣额度 |
| 中性 | ×0 | 不扣 |
| 娱乐 | 默认 ×1 | 按 page.weights.entertain 计费，保留已有倍率 |

## 安装（Chrome 或 Edge 都一样）

### 一键安装（推荐）

界面 → **Agent 接入** → 「浏览器插件」卡片 → 点对应浏览器的「一键安装」。
它会一次做完：把扩展复制到固定目录 `%APPDATA%\study-guard\extension`、
按当前守护端口改写 `manifest.json` 的 `host_permissions` 并写入 `config.json`、
打开浏览器扩展页、把扩展目录路径放进剪贴板。

浏览器出于安全限制，不允许程序替你点最后那一下「加载已解压的扩展程序」，
所以还需要在扩展页里：

1. 右上角打开「开发者模式」
2. 点「加载已解压的扩展程序」
3. 路径已经复制好了，直接 `Ctrl+V` → 确定

加载成功扩展会主动向守护报到，卡片自动变成「已装好 · 正在上报」，不用手动确认。
图标角标：`学` 绿 / `中` 灰 / `娱` 橙。

### 手动安装

1. 打开 `chrome://extensions` 或 `edge://extensions`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选这个 `extension` 文件夹
4. 装好后图标上会出现角标

装完先打开随便一个网页，等 2 秒，点扩展图标就能看到判定结果。

> 端口不是 39100 时，一键安装会自动补 `host_permissions` 和 `config.json`；
> 手动装的话要自己加，否则角标会一直是 `!`。

## 判定错了怎么办

点扩展图标 → 底部三个按钮「学习 / 中性 / 娱乐」。
点一下会把整个网站记成那一类（写进 `pageoverride.json`），再点一次取消。

额度面板（`http://127.0.0.1:39100/`）里也有同样的三个按钮，作用于当前上报的域名。

## 它是怎么判的

- **T0** 域名与路径规则。`github.com`、`developer.arm.com` 直接算学习；
  `douyin.com`、`bilibili.com/popular` 直接算娱乐；`bilibili.com/video/xxx` 这种路径算「灰区」，往下走
- **T1** 关键词加权。标题、标签、正文里的「考研」「数据手册」「寄存器」加分，
  「综艺」「沙雕」「抽奖」减分。|分数| ≥ 3 就定案
- **T2** 云端模型或接入的 agent 兜底。只有 T0/T1 打不动的灰区页面才送模型；默认云端 DeepSeek，需要配置 API Key。

实际跑下来大约 90% 的页面停在 T0/T1，完全不碰模型。

## 换模型（T2 那层）

T2 只处理 T0/T1 打不动的灰区页面。云端模型和 agent 都可用；agent 需要外部 agent 定期取队列。配置方法：

1. **面板**（推荐）：`http://127.0.0.1:39100/#page` → 「分类模型」卡片 → 选提供商、填 Key → 点「测试连接」→ 保存
2. **命令**：`node guard.mjs --testmodel`（自检当前配置）｜`node pagebrain.mjs --providers`（列出 provider 预设；本地项当前未在面板开放）
3. **直接改** `config.json` 的 `page.t2`，存盘即热重载

> 面板已经合并成一个页面：总览 / 今日任务 / 数据 / **额度守护** / **页面判定** / 设置，
> 侧栏切换或 `Ctrl+1~8`。主界面源码为 `learn-tracker/学习计划系统.html`（打包到 `resources/learn-tracker/`），由 `guard.mjs` 在 39100 提供。

### 当前界面可选提供商

本地 Ollama、LM Studio 和 vLLM 适配器尚未在当前应用设置中开放；`pagebrain.mjs --providers` 列出的本地预设不代表可以从面板选择。本期不宣称支持离线分类。自定义端点的处理方式取决于用户配置的服务，不保证本地或离线。

| 类别 | provider | 协议 | 默认地址 |
|---|---|---|---|
| 云端 | `deepseek` | openai | `https://api.deepseek.com/v1` |
| 云端 | `qwen` | openai | 百炼 compatible-mode |
| 云端 | `zhipu` | openai | `https://open.bigmodel.cn/api/paas/v4` |
| 云端 | `moonshot` | openai | `https://api.moonshot.cn/v1` |
| 云端 | `ark` | openai | 火山方舟，模型填接入点 ID |
| 云端 | `siliconflow` | openai | `https://api.siliconflow.cn/v1` |
| 云端 | `openai` | openai | `https://api.openai.com/v1` |
| 云端 | `openrouter` | openai | `https://openrouter.ai/api/v1` |
| 云端 | `anthropic` | anthropic | `https://api.anthropic.com` |
| 云端 | `gemini` | gemini | `https://generativelanguage.googleapis.com` |
| 自定义 | `custom` | openai / anthropic / gemini | 用户填写兼容端点 |

协议不同会自动处理请求路径、鉴权头、请求体结构和回复解析。

### 字段

```json
"t2": {
  "enabled": true,
  "provider": "deepseek",    // 默认云端；也可选上表中的其他提供商或 agent
  "protocol": "",            // 留空按 provider 预设；custom 时可强制 openai|anthropic|gemini
  "baseUrl": "",             // 留空用预设；自定义才需要填
  "model": "deepseek-chat",   // 留空用预设第一个
  "apiKey": "",              // 填明文，或写 "${DEEPSEEK_API_KEY}" 引用环境变量
  "timeoutMs": 6000,
  "maxTextChars": 700,
  "temperature": 0
}
```

API Key 也支持环境变量：`apiKey` 留空、但环境里有 `DEEPSEEK_API_KEY` 之类的，会自动用上。

### 选型建议

- 分类任务只返回页面类型，选择响应快、成本合适的提供商即可
- 中文站点的灰区内容可用接入的 Agent 或云端模型判定；没有可用的 T2 结果时会退回中性

### 页面数据流与隐私

扩展只在当前活动且可见的 HTTP/HTTPS 页面上抽取信息，并发送给本机 `127.0.0.1` 守护：URL、标题、OG 标题/描述、H1、标签、浏览器类型、可见状态、时间和最多 1000 字的选定正文片段。扩展不截图，也不读取其他标签页；正文只从已知文章容器抽取，不回退读取整页正文。

T0/T1 规则在本机处理。只有灰区页面进入 T2：

- 选择云端 provider 时，URL、标题、最多 12 个标签、摘要、H1 和正文片段会组成分类请求发送给所选服务商；正文默认最多 700 字，URL 最多 160 字。
- 选择接入的 Agent 时，同类页面信息会放入本机守护作业队列，由外部 Agent 读取；Agent 后续如何处理取决于该客户端。

因此，“扩展向本机守护上报”不等于“内容不会离开本机”。若不希望向云端发送页面内容，请勿启用云端 T2；可使用本机规则或页面纠正。

## 前提

守护进程要开着：`node guard.mjs --all`（或双击 `all.bat`）。
面板端口默认 39100，改过端口的话在 `manifest.json` 的 `host_permissions` 里加一行，
并在扩展的存储里设置 `port`。

## 排错

| 现象 | 原因 |
|---|---|
| 角标一直是 `!` | 守护没跑，或端口对不上 |
| 面板显示「未上报」 | 扩展装好了但还没打开任何网页 |
| 面板显示「分类已过期」 | 超过 150 秒没有新上报，旧页面分类不再沿用；页面记为未知，不计费。浏览器最小化或扩展未运行都可能导致不再上报。 |
| 灰区页面总是判中性 | 当前 T2 provider 未配置、未就绪或未返回结果；系统按规则回退为中性。检查 Agent/云端 provider 状态及密钥配置。 |
