# 可解释的候选价位

用户选择愿意等待的价格，后台按规则监测。展示依据、区间、数据日期和触达后的动作。

- **区间高低点。** 在日线数据中取前 13、26、52 个完整自然周的最高价和最低价。概览按相同价位去重，优先显示距比较基准最近的上下各一项，总数最多三项。可切换到任一资料齐全的区间，查看该区间的两个极值。显示区间、出现日期、来源、比较基准和触达方向。参考 [Fidelity 的历史支撑与阻力说明](https://www.fidelity.com/learning-center/trading-investing/technical-analysis/support-and-resistance)。
- **上期关键点研究。** 周线或月线 Traditional Pivot 用上期已收盘 OHLC 计算 P、S1、R1。作为候选价位的可选方法研究。参考 [TradingView 指标说明](https://www.tradingview.com/support/solutions/43000521824-pivot-points-standard/)。
- **波动范围研究。** ATR 可衡量候选点间隔与典型波幅的关系。参考 [Fidelity ATR 指南](https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/atr)。

首版采用 OKX 现货日线及沪深 ETF 的新浪日线。ETF 核对份额拆分后，以当前份额计价，四舍五入到 0.001 元。差距和方向共用同一快照，有有效同单位报价优先采用该报价，否则采用最近可用收盘价。行情或日历无法核对时仍可填写自定义价格。 [OKX 历史日线接口](https://www.okx.com/docs-v5/en/#order-book-trading-market-data-get-candlesticks-history) · [上交所交易规则](https://www.sse.com.cn/lawandrules/sselawsrules2025/stocks/exchange/c/c_20260424_10816482.shtml) · [深交所交易规则](https://docs.static.szse.cn/www/lawrules/rule/trade/W020260424690713155663.pdf)。

候选价位在图表下方按需读取。四个视图复用同一次行情读取。选定后预填一次性价格提醒，确认页可选择首笔有效报价达标时也提醒。默认首笔已达标时等价格离开条件并再次进入。保存时绑定所选标的、阈值、观察区间、行情源和当时的比较报价或收盘价。触发记录和投递正文可追溯该快照。阈值数值或指标改变后清除已失效的依据。手动入口打开当前标的的空白价格提醒。当前已核对的沪深交易日历范围见 `shared/mainland-session.ts`。 [上交所休市安排](https://www.sse.com.cn/disclosure/dealinstruc/closed/)。

候选列表中已有同条件时可以直接核对。按精确价格比较，状态覆盖等待、暂停、监控和已触发。选择另建后仍采用本次候选的快照。草稿凭据失效时，可在原地重新核对或按当前阈值保存为自定义价格。确认新的比较快照后才由用户再次提交。
