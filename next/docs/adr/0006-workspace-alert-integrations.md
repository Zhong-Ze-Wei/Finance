# ADR 0006 · 工作区提醒令牌

在「设置 → 账户 → 提醒 API」为每个脚本生成具名令牌。所有者及成员分别管理自己工作区的令牌。`accounts.sqlite` 的 `alert_integrations` 表保存归属、名称、摘要、创建时间及版本。完整令牌只在生成或更新时返回。请求用 `Authorization: Bearer` 传递给既有接口。

令牌仅允许 `POST /api/v1/alerts`、`GET /api/v1/events/{id}/deliveries` 和 `GET /api/v1/openapi.json`。目标渠道必须属于已认证的工作区。事件 ID 同时包含稳定接入 ID 和幂等键摘要，所以各脚本可以使用相同的事件编号。HTTP 202 对应入队，使用响应的 `deliveriesUrl` 查询状态。原有服务端 `ALERT_API_TOKEN` 沿用既有事件 ID 和接口。

更新令牌更换摘要并保留接入 ID，同一脚本可在换钥匙后继续读取已有投递。同键同内容重复提交返回原事件。撤销后拒绝新请求，已有事件仍可见于工作区浏览器。停用成员同时暂停 API 与待处理投递，启用后恢复。仅撤销浏览器会话时，已配置的脚本继续运行。

恢复旧账号库时清除浏览器会话及邀请，并使快照中的提醒令牌失效，以免恢复已撤销的凭据。对恢复副本的 `alert_integrations` 执行 `UPDATE alert_integrations SET token_hash='restore:'||id, version=version+1`，随后在账户页逐个更新脚本令牌。接入 ID 与既有事件保留在原工作区。
