# ADR 0011 · 指数基金搜索核对

沿用自然语言候选和原排名。上市地区、币种、标的指数、交易类型和已识别的杠杆方向交给行情与产品信息复核。报价验证成功的结果优先显示。港股同一产品的可识别柜台先去重，再决定是否补查。置信度不足的场景可继续用明确代码核对。

场内标普 500 短名称按交易所和发行商资料解释。初次漏项时可核对四只已有产品，并用行情确认代码。[博时 513500](https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-06-26/513500_20260626_PDT5.pdf) · [南方 513650](https://www.sse.com.cn/disclosure/fund/announcement/c/new/2025-06-11/513650_20250611_AVW7.pdf) · [华夏 159655](https://disc.static.szse.cn/download/disc/disk03/finalpage/2026-10-14/bb6fc56c-d3de-41c5-89a6-6c1af663f5d6.PDF) · [国泰 159612](https://e.gtfund.com/Etrade/Jijin/view/id/159612)

口语里的「两倍多的纳指 ETF」按纳斯达克 100 提供匹配，注明是每日目标。只有代码、行情类型和产品名称吻合时才显示 QLD，支持日线验证。明确指定综合指数时按该指数筛选。[ProShares Ultra QQQ](https://www.proshares.com/our-etfs/leveraged-and-inverse/qld)

选中结果后显示核对到的报价和时间，可按市值倒推数量。搜索结果和草稿在返回时保留，选择另一标的后重新填写持仓相关数据。添加资产请求提交标的信息及用户录入，行情由服务器持续获取。
