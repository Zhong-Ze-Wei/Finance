import test from 'node:test';
import assert from 'node:assert/strict';
import {articleMatchesInstrument,storedArticleMatchesInstrument,relevantToInstrument,newsSearchWords} from '../shared/news-relevance.ts';
import type {Instrument} from '../shared/contracts.ts';
const apple:Instrument={id:'apple',name:'苹果',symbol:'NASDAQ:AAPL',market:'us',type:'stock',currency:'USD',priceSource:'yahoo',priceId:'AAPL',newsKeywords:['苹果','Apple','iPhone']};
test('Apple company identity excludes fruit while retaining ticker, products and financial news',()=>{
 for(const text of ['2026旬邑秦脆苹果北京推介会举办','Apple harvest prices increase','Pineapple farm reports harvest','苹果批发市场价格上涨'])assert.equal(relevantToInstrument(text,apple),false,text);
 for(const text of ['AAPL shares rise','Apple shares rise after earnings','苹果公司发布公告','苹果终于要玩机海战术了：一年6款iPhone','Apple Watch可以监听对话了','苹果财报即将公布','Apple Inc announces leadership change'])assert.equal(relevantToInstrument(text,apple),true,text);
 assert.deepEqual(newsSearchWords(apple),['AAPL','苹果公司','iPhone']);
 assert.equal(relevantToInstrument('XAAAPL is unrelated',apple),false);
 const other={...apple,symbol:'NASDAQ:OTHER',name:'自定义',newsKeywords:['特殊产业']};
 assert.equal(relevantToInstrument('特殊产业新闻',other),true);
});

test('mainland index identity requires a name or exchange when a code can identify an equity',()=>{
 const index:Instrument={...apple,id:'sh-index',name:'上证指数',symbol:'SSE:000001',market:'cn',type:'index',newsKeywords:['上证综指','000001']};
 for(const title of ['平安银行(000001):2026年二级资本债券发行完毕','平安银行（000001.SZ）发公告','000001股价上涨']){
  assert.equal(relevantToInstrument(title,index),false,title);
 }
 for(const title of ['上证综指开盘上涨','跟踪SSE:000001的表现','Sina sh000001 收涨','指数000001.SS收盘','指数000001.SH收盘']){
  assert.equal(relevantToInstrument(title,index),true,title);
 }
 assert.deepEqual(newsSearchWords(index),['上证指数','上证综指','SSE:000001']);
});

test('administrative notices for other mainland funds do not match on sector and benchmark keywords alone',()=>{
 const fund:Instrument={...apple,id:'semis',name:'半导体ETF',symbol:'SSE:512480',market:'cn',type:'etf',newsKeywords:['半导体ETF','512480']};
 const index:Instrument={...fund,id:'csi500',name:'中证500',symbol:'SSE:000905',type:'index',newsKeywords:['中证500','000905']};
 const match=(title:string,instrument:Instrument,content='')=>articleMatchesInstrument({title,content},instrument);
 assert.equal(match('半导体ETF博时 (159582): 关于博时基金管理有限公司旗下部分基金新增华源证券为申购、赎回代办券商',fund),false);
 assert.equal(match('半导体ETF国联安（512480.SH）：基金产品资料概要更新',fund),true);
 assert.equal(match('半导体ETF博时 (159582): 基金产品资料概要提示同时适用512480',fund),true);
 assert.equal(match('半导体ETF盘中集体拉升 百亿资金持续布局科技主线',fund),true);
 assert.equal(match('11月16日半导体ETF南方基金份额增加4800万份',fund),true);
 assert.equal(match('中证500成长ETF易方达 (159606): 易方达基金管理有限公司关于设立易方达前沿科技（广东）有限公司',index),false);
 assert.equal(match('中证500指数期货连续主力合约日内涨1%',index),true);
});

test('digital asset relevance preserves independently reported facts and excludes comparisons and publisher names',()=>{
 const btc:Instrument={...apple,id:'btc',name:'BTC',symbol:'BINANCE:BTCUSDT',market:'crypto',type:'crypto',priceId:'BTC-USDT',priceSource:'okx',currency:'USDT',newsKeywords:['Bitcoin','BTC','比特币','加密市场']};
 const eth:Instrument={...btc,id:'eth',name:'ETH',symbol:'OKX:ETHUSDC',priceId:'ETH-USDC',currency:'USDC',newsKeywords:['Ethereum','ETH','以太坊']};
 const sol:Instrument={...btc,id:'sol',name:'SOL',symbol:'OKX:SOLUSDT',priceId:'SOL-USDT',newsKeywords:['Solana']};
 const comparison={title:'SOL comes out of Breakpoint 7% higher as Solana exits beta',content:'Solana’s token reached $75.12 on Tuesday, outpacing Bitcoin and Ether after the network retired the beta label.'};
 const supported={title:'Goldman Sachs reports $1.22B in Ether ETFs',content:'Goldman Sachs increased its Ether ETF shares while reshuffling its Bitcoin ETF positions.'};
 const roundup={title:'加密市场日报',content:'比特币现货 ETF 出现净流入。与此同时，以太坊基金披露新持仓。'};
 for (const check of [articleMatchesInstrument,storedArticleMatchesInstrument]) {
   assert.deepEqual([btc,eth,sol].map(i=>check(comparison,i)),[false,false,true]);
   assert.deepEqual([btc,eth,sol].map(i=>check(supported,i)),[true,true,false]);
   assert.deepEqual([btc,eth,sol].map(i=>check(roundup,i)),[true,true,false]);
   assert.equal(check({title:'Solana 升级，跑赢比特币和以太坊',content:''},btc),false);
   assert.equal(check({title:'Solana 跑赢比特币，但比特币现货资金流出',content:''},btc),true);
   assert.equal(check({title:'比特币、以太坊和 Solana 资金流',content:''},eth),true);
   assert.equal(check({title:'ETH-USDC 交易对恢复报价',content:''},eth),true);
   assert.equal(check({title:'Solana releases an update - Bitcoin Magazine',content:'Solana announces the schedule. - Bitcoin Magazine',source:'Bitcoin Magazine'},btc),false);
   assert.equal(check({title:'Bitcoin steadies after Nvidia’s earnings beat',content:''},btc),true);
   assert.equal(check({title:'加密市场新闻',content:''},btc),false);
 }
});
