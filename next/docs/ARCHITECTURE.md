# 总体架构

## 个人持仓

[持仓首页](../web/PortfolioHome.tsx)按原币汇总当前工作区的场内持仓和人民币场外基金。[净值服务](../server/fund-nav.ts)只共享公开行情，后台按工作区更新。[录入服务](../server/holding-import.ts)在同一事务内检查版本、追加或更新余额。估算范围、数据隔离和验收命令见[持仓首页与场外基金估值](adr/0023-portfolio-home.md)。

## ETF 发现与看盘

[市场任务](../server/discovery/background.ts)维护独立的公开行情库。鉴权后的工作区共享日线和冻结的特征快照。个人筛选、订阅、通知、复核和统计仍从当前工作区读取。[同一个筛选器](../server/discovery/screener.ts)服务界面、API、条件预览和定时比较。收盘任务可以单独关闭，价格监控继续按个人设置轮询。

设计和运维见[收盘系统](adr/0020-market-eod.md)、[订阅与统计](adr/0021-discovery-runtime.md)和[交付说明](etf-discovery/06-delivery.md)。

## 现状

个人模式使用服务端密码或管理令牌，浏览器会话储存在 sessions 集合。开启邀请制后，原数据库仍由现有所有者使用，成员各用独立 SQLite。账户注册表单独保存密码摘要、邀请、撤销状态和主题。工作区服务复用现有业务、监控和投递代码，使用各自的 SQLite 文件。参见 [自托管工作区](adr/0005-managed-self-hosted-workspaces.md)。

## 托管扩展设计

登录层负责账号和会话，业务请求在验证后的用户和工作区内执行。共享公开标的及行情缓存。关注、持仓、策略状态、私人主题、模型配置、提醒回执和邮件密钥按工作区隔离。

- **账号**　users(id, login_normalized, password_hash, status, created_at) 约束登录标识唯一。sessions(id_hash, user_id, expires_at, revoked_at) 与 api_tokens(id, workspace_id, token_hash, scopes, expires_at) 支持撤销和限权。管理端先做邀请、停用和撤销会话。
- **工作区**　workspaces(id, owner_user_id, name) 与 memberships(workspace_id, user_id, role)。首版每人一个私有空间。
- **偏好与关注**　preferences(user_id, theme, locale, base_currency, last_instrument_id) 保存个人主题。watch_items(workspace_id, id, instrument_id, sort_rank, hidden, group_id)、watch_groups(workspace_id, id, name, rank)、topics(workspace_id, id, query, enabled) 分别保存看板和新闻主题。
- **共享行情**　instruments(id, market, exchange_symbol, quote_currency, provider_identity) 与 quotes/bars(instrument_id, time, source, values) 独立于各用户的持仓。
- **持仓**　holding_accounts(workspace_id, id, name, base_currency) 和 holding_entries(workspace_id, id, holding_account_id, instrument_id, executed_at, side, quantity, execution_price, currency, fee, fx_snapshot, input_amount)。由流水生成持仓和成本，保留手工录入期初持仓。
- **提醒**　alert_rules、alert_state、alert_events 带 workspace_id。渠道 channels(workspace_id, id, kind, enabled, credentials_ref) 与投递 deliveries(workspace_id, id, event_id, channel_id, idempotency_key, due_at, status) 使用同一隔离键。浏览器、日志和导出读取脱敏配置。

所有私有父子引用和唯一约束包含工作区键。服务端凭会话及成员关系派生授权，后台按工作区领任务，缓存键、AI 额度、导出、备份及删除使用相同边界。多人版使用 PostgreSQL 业务专用非所有者角色、强制 RLS、事务内上下文及复合外键。现有 SQLite 作为个人模式及迁移来源，备份后将记录一次性归属到所有者空间。参见 [ADR 0002](adr/0002-account-isolation-and-holding-size.md) 及 [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)。

## 金额优先

关注价格无需填写持仓。持仓手工录入支持投入金额、数量和当前市值，均价独立填写。页面优先展示当前市值、持仓成本、浮动盈亏及记账以来的已实现盈亏，数量放在成交与期初详情内。自托管版按单个标的报价币种用十进制保存金额、价格、数量和费用，工作区分别保存流水。见 [ADR 0008](adr/0008-holding-ledger.md)。
