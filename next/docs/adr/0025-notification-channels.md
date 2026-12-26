# 0025 · 工作区内的通知渠道与基金波动

2026-12-26 · 已采用

## 选择

[Apprise](https://github.com/caronc/apprise) 与 [Notify](https://github.com/nikoksr/notify) 将不同通知服务接在统一入口后。持仓观察已有按工作区隔离的事件、投递队列、重试和测试记录。本次采用相同的分层思路，在现有 Node 进程中按渠道生成请求并判断回执。继续使用同一队列，避免在第二个服务保存凭据和重复调度。普通成员只使用确定的服务端点。

[web-push](https://github.com/web-push-libs/web-push) 负责 Web Push 消息加密与 VAPID。每个工作区首连生成独立密钥，私钥留在该工作区的 SQLite。客户端需要 HTTPS 和服务工作线程，权限由用户操作触发。限制浏览器服务的域名与路径，拒绝重定向。已有站点域名用作服务身份，正式站点添加固定返回入口，不包含凭据或事件参数。公共缓存只处理原有静态资源。

[ntfy](https://github.com/binwiederhier/ntfy) 的[发布接口](https://docs.ntfy.sh/publish/)支持免账号主题，主题公开且会被缓存，因此强制使用通用文案。iOS 应用 [Bark](https://github.com/Finb/Bark) 支持[设备密钥和返回链接](https://github.com/Finb/Bark/blob/master/docs/en-us/params.md)。[Server酱 SDK](https://github.com/easychen/serverchan-sdk) 的两代 SendKey 对应不同端点。按格式构造固定 HTTPS 目标，不接受任意主机。[PushPlus](https://www.pushplus.plus/doc/guide/api.html) 与企业微信机器人提供微信入口。[Telegram Bot API](https://core.telegram.org/bots/api#getupdates) 私聊口令只匹配近期唯一结果，不设置 offset、不修改 Webhook。推荐专用机器人。

## 约束与验证

- 服务器只保存允许的字段，管理 API、导出和错误摘要不返回令牌、设备订阅与会话 ID。数据库和备份仍含凭据，按私有数据保护。普通成员不能设置自定义 Webhook。服务回执与终端收到分开表述。未知结果不自动补发。测试由用户明确发起，演示模式不外发。
- 渠道编辑不能更换类型。新增推送的在途投递绑定渠道版本。基金、指数和 ETF 计划使用明确确认的版本。原有邮件、飞书与规则沿用旧选择。基金通知只对后台刷新的后续净值触发。新净值和事件在同一事务写入，事件以基金代码及净值日唯一，跨账户合并。阈值与站内持仓波动采用同一百分比公式。
- 使用合成持仓、隔离数据库、模拟服务回执、真实加密请求构造、工作区权限测试和浏览器设备模拟。实际收件以用户主动测试为准。见[接入与排错](../notifications.md)。
