# 持仓观察 · 轻量服务版

独立运行在 `Finance/next/`，旧版目录、数据库、启动命令和已有改动保留。登录后先看自己的持仓市值、盈亏和波动，点「＋ 录入资产」搜索基金、股票或 ETF。手机可以添加到主屏幕。原有看盘、价格提醒、相关新闻和 ETF 发现仍可一键进入。网页关闭后，服务进程继续执行。

## 已接入的主要能力

产品优先级、验收标准及设计取舍见 [持续交付目标](docs/GOAL.md)、[总体架构](docs/ARCHITECTURE.md) 和 [ADR](docs/adr/)。

- 从持仓页按成本价、买入日、当前盈亏或只记持有录入。支持粘贴文本及导入 XLSX、CSV、TSV、TXT，核对后再写入。看盘页添加关注仍默认只追踪价格。
- 场外人民币基金按确认日或金额对应日的净值估算份额，可改为实际份额。市值与盈亏按原币分开。站内波动默认在单只涨跌达到 2% 时标记，可调整或关闭。点开可查看净值日期、估算金额与占比。详见[持仓首页与估值口径](docs/adr/0023-portfolio-home.md)。
- 卡片顺序和隐藏状态保存在服务器；隐藏不停止后台监控，多页面修改冲突不会互相覆盖。
- AI 搜索标的：沿用旧版“名称 → TradingView 代码 → 行情/K线 ID → 精确中英文新闻关键词”的识别策略，显示一个首选和最多四个相关备选。行情源核对代码、币种及可辨识的 ETF 类型和产品名称。明确要求的杠杆方向、倍数或已支持的指数名称缺少可核对结果时，可按条件补查联网来源。AI 不可用时使用小型内置目录或交易所代码。
- A 股/ETF 新浪行情、数字资产 OKX 现货行情；美港股使用 Yahoo 适配。香港基金的柜台以各自代码及交易币种显示。报价保留数据源时间；USDT、USD、CNY 等分别展示。
- 价格、盈利金额、盈利比例、价格回撤、利润回吐、RSI、均线偏离条件；单次/穿越、首次满足选项、冷却、持久化状态。
- 本机通知、微信 PushPlus、Server酱、企业微信、Bark、ntfy、Telegram、邮件、飞书及管理员 Webhook。支持测试回执、投递记录和失败重试。见[通知接入与排错](docs/notifications.md)。
- 可关闭新闻模块：采集、相关性预筛、结构化分析、来源与事件归组、可选复评分、深度分析、预算与结果复用。
- 日线规则回放，以及 ETF 和数字资产的单标的策略回测，支持价格、RSI(14) 和 20 日均线偏离。另有基础日报、JSON 导出、旧版卡片导入预览，以及 SQLite 一致性备份。

持仓盈亏以录入的数量和平均成本为基础。历史规则回放列出假设触发的提醒。策略回测用未复权日线收盘判断信号，在下一根日线开盘模拟成交，计入配置的手续费，显示净值、回撤与买入持有基准。模拟允许小数份额，暂不计算滑点、分红和拆并份额。

策略回测支持近 1 年、3 年、5 年或自填日期。服务端按需求补读历史日线。结果显示实际参与计算的日期与日线数，并提示请求日期超出可用范围、历史读取中断或数字资产缺日。可用范围随市场和数据源变化。

## 当前正式入口

正式服务已部署到 [https://www.zz-home.site/finance/](https://www.zz-home.site/finance/)。由华为服务器上的 systemd 常驻运行，关闭网页或本机不会停止后台检查；开机启动、异常重启和每日 SQLite 备份已配置。发布、回退与逐次验收记录保留在受控的本机环境。

AIPing 的 DeepSeek-V4.1-Flash-1017 和 GLM-5.3-Flash 已在服务器验证，固定官方渠道且不自动回退；Tavily 和 DeepSeek 原生联网检索已接入。Key 由服务器私有环境文件管理，网页不能读取或修改其目的地址。旧版 EmailJS 配置保留，真实测试仍存在 HTTP403，SMTP 未配置，邮件送达尚未通过验收。

## 启动本地开发副本

迁移工具只读访问旧库。迁移前检查预览和目标文件，个人关注列表、持仓信息、数据库与运行记录均留在本机。

```bash
cd next  # 从仓库根目录进入
./start-local.sh
```

打开 [http://127.0.0.1:3100](http://127.0.0.1:3100)。脚本优先使用旧仓库自带的 `.tools/node`，源码更新后自动重新构建。当前 `.env` 指向保留的本机真实数据副本并明确关闭演示；价格来自真实行情源。AI 使用原有本机网关，新闻真实采集已开启，自动 AI 分析默认关闭以限制调用成本。2026-11-16 云端新版验收后，本机临时服务已停止，代码和数据保留；本地与云端数据此后不会自动双向同步。

看盘页以资产为主线，全宽分类看板展示实际报价和已缓存日线微图，宽屏行情与相关新闻并排，平板和手机自动重排。管理卡片恢复“已显示排序区 + 分类资产库”，显示状态和排列统一保存；操作按需展开。删除独立“每日价格”列表；历史开高低收直接在走势/K线图中查看。新闻默认三条摘要并可继续展开，完整材料保留在阅读侧板。看盘页只露出两条提醒摘要，优先当前监控条件，其余在管理面板。夜航、晨光、松影三套主题即时切换并在设备保存。常用选项使用按钮或可搜索的选择卡片，移除原生下拉框。新增资产使用原来的 AI 名称搜索策略。提醒表单先填写条件和渠道，低频触发选项折叠；可以直接添加邮件并保留当前草稿。切换标的或指标会清空阈值，自动名称跟随条件更新，自定义名称保持不变。提醒历史每页20条，可按类型或“需处理”筛选，详情返回保留页码；旧消息也能查看完整投递状态。右上角管理提醒记录与设置，“管理卡片”可恢复隐藏项或改变顺序。图表区间指已经取得的日线范围，显示实际起止日期；不把缺失的数据补成完整历史。日线更新失败但已有保存记录时会保留图表，标注保存时间并提供重试；没有记录时明确报错。

## 在新环境安装

要求 Node.js 24.21.x、npm。原仓库自带 `.tools/node` 时可将 `.tools/bin` 加入 PATH，npm 使用你已安装的版本。

```bash
cd next
npm ci
npm run build
cp .env.example .env
npm start
```

新环境从空自选列表开始，不生成示例资产。现有工作区不要覆盖已经配置好的 `.env`。若需要恢复完整运行数据，使用一致性 SQLite 备份，凭据也在其中，按私有文件保存。

前端开发可另开终端运行 `npm run dev:web`，后端继续运行在 3100；生产启动只需要构建好的 `dist` 和一个 Node 进程。

## 配置真实服务

```bash
cp .env.example .env
chmod 600 .env
```

在 `.env` 设置 `DEMO_MODE=false`，确认 `DATA_DIR` 为新的真实数据目录。`API_TOKEN` 是服务访问凭据；可以在本机终端生成随机值后填入：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

设置 token 后通过页面登录。`HOST` 默认为 `127.0.0.1`；监听非回环地址时必须配置至少 24 字符的 token。不要把任何密钥放进前端 `VITE_` 配置。SMTP、AI 密钥及渠道签名只保存在服务端，普通 API 返回掩码；SQLite 文件和备份也需按凭据文件管理。

1. AIPing 可在服务端环境设置 `AIPING_API_KEY`，网页仅切换两个已配置官方模型；`TAVILY_API_KEY` 用于新闻正文检索，`TAVILY_DAILY_LIMIT` 默认20。服务端密钥不写入 SQLite 或前端。未使用托管凭据时，仍可在设置中配置 AI 服务地址、模型及密钥；支持 OpenAI 兼容和 Anthropic 协议。可选的 `AI_BASE_URL`、`AI_API_KEY`、`AI_MODEL` 是首次启动默认值，后续以保存的设置为准。
2. 添加资产时输入熟悉的名字，例如“华泰柏瑞沪深300ETF”；确认名称、代码、币种和验证提示后保存为关注项。无 AI 时可输入 `sh510300`、`159915.SZ`、`BTC-USDT`。只有主动选择记录持仓时才填写数量与成本。
3. 创建提醒并选择通知渠道。默认首次观测只建立基线，后续由未满足转为满足才触发；勾选首次满足选项可改变此行为。
4. 检查最新行情时点和接口状态。ETF 休市时旧收盘价会保留，但过期报价不触发实时条件；数字资产持续按配置间隔检查。RSI/均线规则还要求日线缓存处于有效取数周期，日线更新失败时暂停这两类判断，价格规则继续独立检查。

### 通知渠道

在「设置 → 通知渠道」选择接收方式，按[接入指引](docs/notifications.md)连接并测试。确认收件后，再在基金波动、指数点位、提醒规则、定时报告或 ETF 订阅里选择渠道。默认不为用户开启外发。新增推送渠道的正式消息默认隐藏持仓和金额。邮件和管理员 Webhook 包含完整内容。

### 邮件

在通知渠道中创建邮件渠道，关闭“仅预览”，填写 SMTP 主机、端口、TLS 模式、账号/授权码、发件地址与自己的收件地址。常见端口：465 使用直接 TLS；587 通常使用 STARTTLS，是否适用以邮箱服务商配置为准。

可点「保存并测试」，也能在已保存的渠道点「发送测试邮件」。确认投递记录和收件箱后，把正式规则绑定此渠道。`accepted` 表示 SMTP 服务接受，不表示收件箱已收到或用户已阅读；`preview` 完全没有发送，`unknown` 表示结果不确定，需要先核对再手动重试。测试环境使用本地 SMTP 接收器，不能据此宣称真实邮箱已验证。

### 新闻模块与 AIHOT

新闻可以整体关闭，关闭后不自动采集或调用模型，已有分析仍可查看；价格、盈亏和邮件独立运行。默认信源按资产的精确关键词生成，首页新闻跟随当前资产，手动更新只请求对应信源；后台分批轮转，避免遗漏排列靠后的资产。也可以在设置中指定 RSS 信源、采集间隔、自动分析和复评分。

设计参考 [AIHOT 精选与校准](https://github.com/KKKKhazix/AIHOT/blob/main/docs/selection.md)、[事件归组](https://github.com/KKKKhazix/AIHOT/blob/main/docs/grouping.md)、[后台任务与调用回执](https://github.com/KKKKhazix/AIHOT/blob/main/docs/architecture.md)：先过滤，再分析；重复报道聚成事件；分析结果与提示词版本保存；重要候选可复核。

评分标准针对持仓相关性与新信息，未直接套用 AI 行业门槛。AI 判断保留原文链接、事实和理由；无法取得正文或可信时间时明确保留缺口。同一件事的多家转述不自动等于更大的投资影响。演示新闻为合成数据，不是 AI 的真实质量评测。

可选设置 `TAVILY_API_KEY`，复用旧版按准确新闻标题搜索并补充来源材料的策略。`TAVILY_DAILY_LIMIT` 默认 20，密钥仅留服务端；未配置时跳过这一补充步骤，不影响 RSS 采集和已有材料分析。搜索补全文本不代表已核实事实，应保留对应来源与失败状态。

### 企业研究

首页「研究」支持输入美股代码，不需要添加到自选。EdgarTools 读取 SEC 公司档案、年度 XBRL 财务、近期披露及 10-K 章节开头；OpenBB v5 读取 Nasdaq 分类、同分类上市公司及带代码标签的媒体报道。每条披露、数字和报道都提供原始链接。按 Nasdaq 分类和市值取同业样本，点代码可继续查看该公司。SEC 数字保留披露币种和财年截止日；若结构化数据尚未覆盖最近年报，以年报为准。

本机或 systemd 部署时，在新版项目目录安装独立 Python 环境（Python 3.11 或以上）：

```sh
uv venv --python 3.12 .research-venv
uv pip install --python .research-venv/bin/python -r research/requirements.txt
```

在服务端现有环境文件添入 `FINANCE_SEC_IDENTITY="Finance Observer 你的实际联系邮箱"` 并重启服务。它是 SEC 请求标识，无需购买数据或申请密钥。若 Python 环境位于项目以外，在服务端用 `FINANCE_RESEARCH_PYTHON` 指定解释器的绝对路径。systemd 发布时需包含 `research/`。Docker 可设置 `INSTALL_RESEARCH=true` 后重新构建，运行时以同一环境变量提供 SEC 联系信息。

研究查询按需运行，单次只执行一个 Python 进程，结果短时缓存。Nasdaq 自带媒体标签可能涵盖多家公司。业绩电话会全文和历史一致预期需要另接资料来源。

### 出站代理

Node 24 的原生代理支持可选开启，避免常驻额外代理服务或引入代理依赖。例如已经在进程环境配置 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY` 后：

```bash
node --use-env-proxy --env-file-if-exists=.env server/index.ts
```

容器内 `127.0.0.1` 指容器自身。若代理/AI 网关运行在宿主机，应使用可从容器访问的地址并按部署环境配置，不能沿用本机回环地址假定可达。

如果你自己的 TUN 代理把新闻域名解析到 Fake-IP 段 `198.18.0.0/15`，可显式配置 `NEWS_FAKE_IP_HOSTS=cointelegraph.com,news.google.com`。仅列出需要的准确主机名；该选项只允许对应 HTTPS 来源的 Fake-IP，不开放回环地址、其他内网地址或通配域名。默认留空。

## Docker 自托管

单一应用容器，SQLite 持久卷；基础行情和提醒只需 Node，不要求 MySQL、Redis、向量数据库或本地大模型；可选企业研究需要 Python。前端在构建阶段打包，运行阶段直接提供静态文件。

先配置 `.env` 中的随机 `API_TOKEN`，再运行：

```bash
docker compose up -d --build
docker compose logs --tail=100 app
```

Compose 默认只把主机 `127.0.0.1:3100` 暴露给反向代理或本机访问。需要外部访问时使用你现有的 HTTPS 反向代理转发到该端口；API token 仍必需。容器以非 root 用户运行，应用目录只读，数据库写入独立卷。

`MEMORY_LIMIT` 默认 512 MiB，`CPU_LIMIT` 默认 1；这是可调整的容器上限，不是实测资源承诺。目标为小规模个人持仓的低配服务器，实际内存、延迟和新闻费用应结合持仓数/来源/频率测量。Docker 构建需要额外临时资源，可在另一台机器构建镜像后部署。

更新前先备份，再重新构建启动。不要使用 `docker compose down -v`，它会删除持久卷。

## 对外提醒 API

除公开的最小健康信息和认证状态外，接口需要相同的 Bearer token。典型调用顺序：

| 接口 | 用途 |
| --- | --- |
| `GET /api/v1/dashboard` | 持仓、规则及 ruleStates、事件、渠道和运行状态 |
| `GET/PUT /api/v1/board` | 读取/保存卡片排列与隐藏，保存时携带排列版本 |
| `POST /api/v1/instruments/search` | AI/代码识别标的，返回验证结果 |
| `POST /api/v1/positions` | 创建自选或持仓；`holdingEnabled=false` 表示只关注；修改使用版本检查 |
| `GET /api/v1/news?instrumentId=…` | 当前标的新闻，筛选发生在分页前 |
| `POST /api/v1/news/refresh` | 可传 `instrumentId`，只更新当前标的默认信源 |
| `POST /api/v1/rules` | 创建后台规则 |
| `POST /api/v1/rules/:id/rearm` | 重新监控已触发的一次性规则，携带当前 version；从下一条新行情开始 |
| `POST /api/v1/channels/device-key` | 取得当前工作区的 Web Push 应用公钥 |
| `POST /api/v1/channels/telegram-match` | 匹配专用机器人的近期私聊口令 |
| `PATCH /api/v1/portfolio/movement` | 设置波动阈值及自选基金通知渠道与版本 |
| `POST /api/v1/alerts` | 外部脚本提交提醒，按预配置渠道异步发送 |
| `POST /api/v1/channels/smtp-check` | 管理权限下检查 SMTP 草稿的连接与认证，不提交邮件 |
| `GET /api/v1/events?limit=20&kind=all&delivery=issues` | 按类型/投递问题分页查询事件，返回当页投递摘要和 nextCursor |
| `GET /api/v1/events/:id/deliveries` | 查询投递结果 |
| `POST /api/v1/replays` | 历史规则回放，不发送正式通知 |
| `POST /api/v1/strategy-backtests` | 使用已保存标的日线模拟成交和净值 |
| `GET /api/v1/export` | 导出可检查的业务数据 |

事件分页响应为 `{ events, deliveries, nextCursor }`。`limit` 为1–1000，未传时保持原上限1000；页面使用20。`kind` 可为 all/activity/rule/index/movement/report/external/test，`delivery` 可为 all/issues；issues仅包括发送失败和结果未知。下一页将 `nextCursor` 原样作为 `cursor`，同时保留原筛选；返回 null 表示结束。事件按发生时间和ID倒序，翻页期间的新消息不会挤动已读页边界。`deliveries` 是当页各渠道的状态摘要，完整投递信息仍通过事件详情接口取得。

`POST /alerts` 使用 `Idempotency-Key`：同键同内容返回原事件，同键不同内容产生冲突。提交成功仅表示持久化/入队，需查询投递状态。消息目标必须是事先配置的渠道 ID，不接受调用方临时任意指定收件人。

可选设置独立的 `ALERT_API_TOKEN`（至少 24 字符，与 `API_TOKEN` 不同），供外部脚本提交提醒、查询通过该入口提交的投递，以及读取 `/api/v1/openapi.json`。它使用独立的幂等键空间；用通用令牌提交的记录仍使用原令牌查询。

启用邀请制工作区后，每个账号可在「设置 → 账户 → 提醒 API」为多个脚本生成独立令牌。脚本可向本工作区渠道提交提醒，并可查询同一令牌接入产生的投递。更新令牌保留接入的历史回执和幂等记录。见 [工作区提醒令牌](docs/adr/0006-workspace-alert-integrations.md)。

响应的 `deliveriesUrl` 与 `Location` 指向该事件的投递查询地址。子路径反向代理部署时，服务端设置 `PUBLIC_BASE_PATH=/finance`，前端构建使用 `--base=/finance/`，Compose 会把同一个值传给构建及运行环境。OpenAPI 与查询地址都会保留前缀。不存在的事件查询返回 404。新请求的渠道停用时返回 `409 CHANNEL_UNAVAILABLE`。原渠道停用或删除后，同键同内容仍返回原事件。

复用旧版邮件时，在“通知渠道 → 发送方式”选择EmailJS，填写原Service ID、Template ID及Public Key，账户要求私钥验证时再填Private Key。沿用旧模板的`to_email`、`subject`、`message`变量，模板中的邮件正文经过HTML转义；两个Key只在服务器保存。后台按账户限制为每秒最多一次请求；预览不访问供应商，超时标记结果未知，明确的403失败不会自动重发。[EmailJS官方接口](https://www.emailjs.com/docs/rest-api/send/)与[Node.js说明](https://github.com/emailjs-com/emailjs-nodejs/blob/main/README.md)要求核对账户的服务器API权限；不能仅凭网页旧版可发就假定服务器也可发。

排查时，从“设置 → 通知渠道”查看邮件卡片上的最近测试。若服务端发信被拒，到 [EmailJS Account → Security](https://dashboard.emailjs.com/admin/account/security) 核对 **Allow EmailJS API for non-browser applications**。保存平台设置后，回到 Finance 点击“发送测试”，再查看对应收件箱。历史接口可读取只代表账户密钥通过了该接口的验证，不代表发送接口也已获准。若开关已开启仍收到 403，先检查 EmailJS 的 Email History 和当前模板设置，再决定是否改用 SMTP；不要用浏览器身份模拟服务器发信。

使用“改用 SMTP”可打开原邮件渠道的配置。填写 SMTP 服务器及邮箱授权码后先点“检查连接”，成功后可保存同一个渠道，已有规则继续使用原渠道编号。检查只建立连接与认证，保存后需发送一次测试邮件并核对实际收件。使用用户名登录时要求直接 TLS 或 STARTTLS；更换连接地址、加密设置或用户名时需重新填写已存的 SMTP 授权码。

已有本机旧版容器时，可运行 `node scripts/migrate-legacy-email.ts` 做只读预检；从私有环境提供`OBSERVER_URL`和`API_TOKEN`后加`--apply`迁移。脚本只读既有账户、复用原收件目标，重复执行复用已有渠道，不输出密钥、不自动测试发送，也不启用原提醒。

Webhook 消息带稳定事件 ID 与 schema 版本；配置签名后使用 `X-Observer-Timestamp`、`X-Observer-Signature`，签名原文为 `timestamp + '.' + HTTP 原始请求体`，算法 HMAC-SHA256。接收方根据事件 ID 去重。默认不向内网/回环 Webhook 发消息；确需本地集成时显式设置 `ALLOW_PRIVATE_WEBHOOKS=true`。

## 备份、恢复与旧版迁移

备份使用 SQLite 在线备份 API，支持运行中的 WAL 数据库；不要只复制正在写入的 `observer.sqlite` 文件。目标必须显式指定、位于运行数据目录之外，已有文件不会被覆盖。

```bash
node --env-file-if-exists=.env scripts/backup.ts /your/private-backups/observer-2026-11-15.sqlite
```

Docker 中先在容器临时目录生成一致性快照，再复制到你管理的持久备份位置：

```bash
docker compose exec app node scripts/backup.ts /tmp/observer-backup.sqlite
docker compose cp app:/tmp/observer-backup.sqlite /your/private-backups/observer-backup.sqlite
```

再次使用同名文件会被拒绝；换一个新文件名。备份包含服务端配置及凭据，不应提交 Git 或公开分享。

恢复时先停止应用，保留当前数据目录作为另一份备份；建立一个新数据目录，将快照命名为 `observer.sqlite`，确认运行用户具有读写权限，然后以新的 `DATA_DIR` 启动。不要把旧的 `-wal` / `-shm` 文件混入新目录。Docker 持久卷中的文件需允许容器 node 用户（UID 1000）读写。

切换正式数据目录前，可以先做隔离恢复演练：

```bash
node scripts/restore-check.ts /your/private-backups/observer-backup.sqlite
```

此命令只读打开源文件，将快照恢复到临时私有目录，验证数据库版本、全部记录摘要、卡片排列、鉴权和读取接口；不启动调度或通知工作，结束后删除临时副本。输出仅含计数与摘要，不含配置凭据。它不替你覆盖正式库，也不验证邮件供应商当前可用性。

Docker 构建与隔离运行验收（需要 Docker 和 Python 3）：

```bash
docker build --build-arg PUBLIC_BASE_PATH=/finance -t holdings-observer:recovery-check .
python3 scripts/docker-check.py holdings-observer:recovery-check
```

检查使用随机命名的新容器和数据卷、合成数据、无网络、只读根目录和非 root 用户，验证静态资源、鉴权、重启与恢复；结束后清理本次容器和卷。不会读取或修改现有生产卷。`/finance` 静态资源检查按照反向代理去掉路径前缀的部署方式进行。

网页导入只读取你提交的 JSON，先预览名称、币种、自选/持仓状态和规则映射，再确认写入。可选的 `scripts/prepare-live.ts` 用于当前工作区首次迁移：借助旧版容器在只读事务中读取已配置的本机账户，默认只预检，`--apply` 才写入新库；已准备过的正式库不会被再次覆盖。不根据一条均价伪造历史成交。首次切换时只保留一个正式提醒发送方，避免旧版与新版重复发信。

## 检查与可复现演示

```bash
npm run check
npm test
npm run build
npm run test:smoke
node scripts/resource-smoke.ts --seconds 60
node --env-file-if-exists=.env scripts/check-live.ts
```

通知接入的浏览器验收使用独立内存数据库、模拟推送和本地浏览器。先执行 `npm run build -- --base=/finance/`，再执行 `node scripts/check-notifications.mjs`。需要本机 Playwright 和 Chromium，可用 `FINANCE_PLAYWRIGHT_MODULE` 指向已安装的 Playwright 模块入口。覆盖旧版升级、窄屏、横屏、收件失败、绑定与最后一只基金移除后的解绑。

回归测试覆盖同步/版本冲突、规则边界与重启、邮件失败、AI 协议及预算、行情时间与币种、新闻开关与归组等路径，以实际测试文件为准。`test:smoke` 始终启动自己的临时演示数据库和临时端口，验证价格触发、本地邮件预览、重启状态及在线备份恢复，完成后清理；不会连接或修改你正在运行的正式服务。

检查已有云端服务时，将 `OBSERVER_URL` 设置为包含挂载路径的 `https://www.zz-home.site/finance/`，并从私有环境提供 `API_TOKEN` 后运行 `scripts/check-live.ts`。脚本支持根路径和子路径部署，检查现有报价、日线、按标的新闻与静态资源，不创建提醒或发送通知。

`resource-smoke` 使用临时 SQLite、20 个合成持仓、100 条规则和本地邮件预览，运行约 60 秒并输出 RSS 峰值、规则/投递耗时、HTTP 延迟与调度落后时间。它不访问真实行情或 AI，不代表新闻开启后的资源占用，也不能替代 24 小时稳定性测试；输出包含实际运行平台。

需要单独验证的部署条件：真实 SMTP 接收、实际 AI 供应商、所选新闻源、Docker/反向代理、长期运行资源。HTTP 健康检查不能代替这些检查，短时演示也不能证明连续 24 小时运行表现。

## 数据与研究限制

- 历史行情当前以已收盘日线、未复权 OHLC 为基础；图表与回放必须标明该口径。分红、拆并份额可能造成价格跳变，尚未实现完整复权与公司行动核算。
- 缺少真实历史交易时，回放使用明确的假设固定持仓；不把它当作真实历史收益。
- 价格回撤、盈利比例和利润回吐是不同指标；持仓数量或成本修改后只重建相关盈亏基线，价格观察继续。名称、账户、理由、通知渠道及暂停/恢复不清空触发和冷却记录。
- 一次性提醒触发后显示“已触发”，普通编辑不会重新开启；明确选择“重新监控”才清除本轮完成/冷却状态，保留事件历史并等待下一条新行情。若启用了“首次检查已经满足条件时也提醒”，新行情满足条件可再次触发。改为可重复模式会恢复条件监控并保留冷却；已暂停的规则仍须启用。
- AI 自然语言识别仍需要用户确认；行情验证确认代码能返回数据，不保证模型理解的名称/投资对象必然正确。
- 缓存、限额与重试能够减少浪费，但网络结果不确定时仍可能重复计费/投递；界面应显示该状态。
- SQLite 为单机本地磁盘部署，不支持多主机共享网络卷的横向写入。

## 复用与参考

原项目的标的识别提示词与数据源映射在新模块中保留来源注释。AIHOT 用于新闻处理思路参考，未把它整套服务带入常驻依赖；其代码为 MIT，品牌/Logo 不在许可中。其他依赖按各自许可证使用，具体版本锁定在 `package-lock.json`。

完整需求、取舍与旧版能力映射见 [重构讨论稿](../docs/rebuild/README.md)。

长期任务续接状态和未完成项见 [WORK_STATE](WORK_STATE.md)；最新界面验收见 [VERIFICATION](VERIFICATION.md) 的全宽分类改版章节。
