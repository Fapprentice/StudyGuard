# H1 独立挑战续接：默认关闭的 Relay 候选
与共享任务 API 独立。普通 Relay 启动默认返回 404，全新数据库不会生成 H1 表。升级二进制不会自动同步、加入配对或上传内容。测试使用临时空数据库及本机模拟 TLS 代理，无生产服务和真实记录。
- **配对与同意**：两台本人的设备使用专用颁发给各端的 H1 凭据，且须在经过身份确认的独立渠道（如当面一次性配对）交换每对设备独立随机 256 位密钥。此密钥不能交给 Relay、日志或常规数据导出；配对码、token、账号、工牌 MAC 不能做此密钥。客户端防导出密钥储存、扫码确认/可用性、重装撤权和设备端真实加密互操作须独立验收后才向用户开放。H1 凭据与任务/健康凭据任一重合即拒绝启动。离线撤权先停本机、远端有撤销回执才能称完成。
- **最小对象**：每次续接生成随机 handoffId、attemptId、opId、submissionId（不要用标题或用户输入作 ID），目标仅指定一端。先发送 offer 元数据，对方看到此次题包/帮助条件可传、作品不传、是否允许回送三项量尺摘要，双方明确选择相同字段范围；可拒绝或撤回。对方同意前服务不收密文或正文。密文负载严格三类：continuation(题包ID/版本、学习阶段及帮助情况)，first-sealed(一个本地首答提交 ID 和帮助情况，**没有首答正文**)，如另同意才有 rubric(版本、帮助、三项各 0/1/未知)。传入作品、原答案、诊断、潜力分、备注等拒绝；“电脑报告”不等于手机查过作品。
- **认证加密格式**：标准 HKDF-SHA-256 输入上述 32 字节配对密钥；盐 UTF-8 的 StudyGuard.H1. + handoffId；info UTF-8 的 key: + from + > + to；取 32 字节作 AES-256-GCM 方向密钥。每条事件 12B 随机 nonce，已使用值不复用；同一 op 重试必须原封保存和重发相同封包。AAD 为 SGH1、handoffId、attemptId、from、to、opId、kind 七段用 LF 拼接的 UTF-8；JSON UTF-8 密文、标签 16B、IV 均用无填充 base64url 单独传。固定双端解密样本见 test/continuation-http.test.mjs（仅测试 key）。
- **服务契约**：POST /v1/continuations；已有的签名头格式、专用 H1 Device token、受信 TLS 终止。status 输入仅 action；所有其余输入还需 scopeEpoch；成功均有 ok:true。offer 传 offer={handoffId,attemptId,to,allowRubric,expiresAt}（有效期最多 14 日）；list→items；accept(handoffId,allowRubric)；inspect(handoffId)；send(meta,envelope)；inbox(handoffId)→items；ack(handoffId,opId)；receipts(handoffId)→receipts/firstConflict；revoke(handoffId)；disconnect 仅撤本端 H1 grant。账户和对端由受信任授权绑定，不接收请求内声明的 accountId。题包未安装/版本不匹配显示待处理，不代做、不自动拿网络作品补齐。双方各自保存了首答时保留各自本地原文、报告 firstConflict，不挑高分。
- **持久性和限制**：发送缓存使用受保护的事务 outbox，并在每次外发前检查当前授权。接收端验证 AAD/标签、题包版本与授权后，收件及本地记录须持久落盘才发 ACK。服务端真实 received 只表示接收端回执，不能证明独立完成。ACK 后删存储中的密文，保留少量幂等摘要到撤回/有效期；超期或收到撤回时接口立即拒绝内容，删除排队密文和尝试关联，仅留防重用的不可逆业务 ID/状态。已存于离线设备的副本不能由服务端强删。正常服务启动和每 60 秒主动清掉过期行，不等访问触发；有旧 H1 库时关闭路由也继续清理。短期撤销回执/占位最长再保留 14 日，然后清理；数据库文件、WAL、快照及备份的逻辑删除不等于安全擦除。
- **下一道门**：安卓/Windows 两端实际界面配对密钥、固定设备身份确认流程、撤回、重装、系统时钟、断网预缓存与离线签收、独立原生互操作和操作人同意；真机及操作者同意未验前保持禁用。未经授权的直接 LAN 或任务云不得回退。

## 隔离试点开关、回滚与撤销
- 仅需实际试点时，在独立环境设置 `RELAY_CONTINUATIONS_ENABLED=1`、`RELAY_CONTINUATION_GRANTS`（JSON 数组；每项 `accountId,deviceId,scopeEpoch,token`）。每台设备用独立高熵 URL-safe token，初次 `scopeEpoch:1`；拒绝与任务、使用量、健康或其他 H1 设备复用 token。服务验证身份所用的 token 不可作设备端密钥。
- 只暴露 HTTPS，原始 Relay 端口不能向局域网/公网开放。可信反代必须删除并重写客户端传来的 `X-Forwarded-Proto`，只对真实 HTTPS 路径标记 `https`。默认只信本机回环代理；容器地址不为回环时用 H1 专用 `RELAY_CONTINUATION_TLS_PROXY_IP` 指定实际固定 IP，不接受通配、网段或任意来源转发。主机正常启动时原始 HTTP（包括裸回环）不能进入 H1。
- 正常撤销单个续接用 `revoke`。首条 offer 尚未出网而撤回时，服务可在同账户下记录仅匹配发端设备及授权代次的取消凭证；迟到的原 offer 被拒。真正 403 不应显示成撤销成功。单端整项授权用 `disconnect` 或在启用中的授权配置移除该设备并重启；旧配置不会恢复旧授权，恢复须撤权后换新 token 和下一可用奇数代（如 1→撤销 2→恢复 3）。
- 回滚使用 `RELAY_CONTINUATIONS_ENABLED=0` 并重启，路由立即关闭，H1 现有库存按期限清理；这等于关停入口，不等于通知对端清除已收副本，或撤销所有已发设备授权。不得将隔离试点开关开启解释成生产上线许可。
