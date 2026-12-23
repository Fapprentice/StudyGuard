# 可选共享任务 Relay v1（部署说明，不是发布记录）
默认关闭，无任务路由/新增表。启用需操作员仅在自己的 TLS 代理后设置 RELAY_SHARED_TASKS_ENABLED=1 和 RELAY_SHARED_TASK_GRANTS（JSON 设备清单，每项 accountId、deviceId、scopeEpoch 及独立随机 token；至少 32 个 base64url 字符）。不使用原 PC/手机/用量/摘要令牌；不同设备分开，用同一 accountId 代表同一共享清单。切勿将令牌放进源码、URL或日志，切勿在转发配置中记录 Authorization / 请求正文。代理应仅对受信任本机回环转发 HTTPS 终止后的请求，HTTP 入站拒绝或跳转，不能裸端口直连；跨容器请使用受控本机 TLS 前端而非放宽来源检查。独立 Passport 云不涉及本功能。

明确的任务授权和设备授权是单独的。首次设备授权 scopeEpoch=1，操作员为每台设备单独发放任务令牌；客户端明确开启并在用户选择的任务上再 grant，不自动迁移/上传。设备 disconnect 将原授权置为失效。若用户另行同意恢复，操作员须发放全新秘密、启用下一奇数代次后重启 Relay；旧排队操作不能换新代次重包。仅从配置中移除设备是**暂停**；持久撤销需 disconnect 或使用维护 revoke 流程，不能把临时配置变化说成彻底撤销。任何已保存离线副本不保证被清除。

POST /v1/shared-tasks，Content-Type application/json。专属设备使用现有 Relay 兼容 HMAC 与随机 nonce 签署精确的 UTF-8 JSON 字节，客户端只使用预先选择的 HTTPS 端点、不跟随重定向（仅隔离回环可用 HTTP）。服务端从配置的密钥映射身份，不接受请求体的 account。单请求 32 KiB。所有成功返回 ok:true；status 返回 protocol、accountId、deviceId、scopeEpoch。grant 接受 taskId + scopeEpoch，无标题，返回 taskEpoch。changes 接受 after,limit（1–256），返回 items,cursor,more；游标丢失从 0 开始，不能清空当前仍未处理的本机草稿。apply 接受 op，结构见 shared-task-ledger.mjs。edit 同字段冲突 HTTP 409/field_conflict 并给字段列表，不自动丢弃任一端值；本地须保留待解决操作。revoke 接受 taskId/taskEpoch/scopeEpoch，保留标识型墓碑。disconnect 接受 scopeEpoch。云已收不代表手机或工牌已收。

共享实例含标题、分类、UTC 毫秒截止及完成状态；可选 recurrence:{frequency:daily|weekdays|weekly,timeZone:IANA}。选择共享周期即同意共享整个系列的实例；撤回任何一期的共享将撤回整个系列。删除只影响指定实例。完成时以服务器时钟和创建者时区生成**恰好一个严格未来的实例**；补传过期记录不会导致积压。提前完成仍跳过本期，下期有自己的 ID。规则时区的夏令时缺口按跳跃宽度顺延；重叠取较早一次；长期锚定原本地时刻。撤销完成保留下期，含已编辑内容；再次完成不复制下期。若需结束重复，在当前待办期清除 recurrence。任务共享不传投放开关、作品/假设、健康、头像、音频等。

本模块不创建工牌 ACK，不处理挑战摘要传递，不是人群有效性证据。新的授权名册不得与旧令牌文件混放。测试仅合成内存库和回环端口。

接收回执：接收端将任务变化和游标持久写入本机事务后才发送 {action:'ack',scopeEpoch,cursor}。读取变化本身不算对端已取；从零开始的连续读取才可推进游标，如有缺口从零拉取快照并对账。{action:'peers'} 仅返回同账号其他当前授权设备的确认游标，不透露标题或是否阅读。纸面部署者须保持设备 token 唯一、密钥经受保护渠道交付；仓库不附真实凭据。

Docker/反向代理：容器可能看到桥接网关的 IP 而非 127.0.0.1。此时仅在上游代理始终**覆盖** X-Forwarded-Proto、TLS 验证和网络 ACL 均正确后，显式填写 RELAY_SHARED_TASK_TLS_PROXY_IP 为该代理在容器中可见的单个精确 IP；不能填写网段、通配符或直接对公网打开 8787。共享任务功能不会因配置原 Relay 代理转发而自动启用。
