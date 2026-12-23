import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTableFile } from '../web/holding-table.ts';
import { amountText, lookup, readText, tableCaptures } from '../web/parse-holdings.ts';
import { CATALOGUE } from './market.ts';

const search=lookup({funds:[['000123','示例成长混合A'],['000124','示例成长混合C'],['000200','样本海外股票发起(QDII)A']],securities:CATALOGUE},[]);
test('完整基金名和六位代码，截断、错字、不同份额均不代选',()=>{
  assert.equal(search('000123').match?.code,'000123');
  assert.equal(search('样本海外股票(QDII)A').match?.code,'000200');
  assert.equal(search('示例成长混合A…').match,undefined);
  for(const text of ['示例成长混合…','示例成长混台']) {
    assert.equal(search(text).match,undefined);
    assert.equal(search(text).options.length,2);
  }
  assert.equal(search('510300','fund').match,undefined);
  assert.equal(search('510300','security').match?.code,'cn:sh510300');
});
test('表格保留基金前导零和金额，区分总成本、单位成本与当日损益',()=>{
  const [r]=tableCaptures([['基金代码','持有金额(元)','昨日收益','持有收益','持有收益率'],[123,'3,000.50','−10.58','+100.50','3.46%']]);
  assert.deepEqual([r.query,r.value,r.input,r.costType,r.cost],['000123','3000.50','amount','profit','100.50']);
  const [asset]=readText('证券代码,数量,成本价\n510300,"1,500",3.200\n');
  assert.deepEqual([asset.value,asset.input,asset.costType,asset.cost],['1500','units','unit','3.200']);
  assert.equal(readText('代码\t持仓数量\t总成本\nBTC\t0.00000013\t1.22')[0].costType,'total');
  assert.throws(()=>readText('基金名称,持有金额,金额\n示例,2,3'),/重名/);
});
test('粘贴自然写法也保留金额与负收益的符号',()=>{
  const [a,b]=readText('示例成长混合A 金额 1,200.59元 持有收益 -14.7\n510300 1500份 均价 2.904');
  assert.deepEqual([a.value,a.cost,a.input,a.costType],['1200.59','-14.7','amount','profit']);
  assert.deepEqual([b.value,b.cost,b.input,b.costType],['1500','2.904','units','unit']);
});
test('纯文本代码和三位数字之间的逗号是分隔符，错列的 CSV 不得静默保存',()=>{
  assert.deepEqual(readText('000123,200份').map(r=>[r.query,r.value]),[['000123','200']]);
  assert.equal(amountText('−.6'),'-0.6');
  assert.throws(()=>readText('基金代码,持有金额,持有收益\n000123,1,020.00,20'),/多出列/);
});
test('本地工作簿和文本解析只接受表格类型并检查压缩大小',async()=>{
  const signal=new AbortController().signal;
  await assert.rejects(readTableFile(new File(['other'],'notes.bin'),signal),/支持/);
  await assert.rejects(readTableFile(new File(['abc'],'book.xlsx'),signal),/XLSX/);
  const result=await readTableFile(new File(['基金代码,持有金额\n000123,145.12'],'book.csv'),signal);
  assert.deepEqual([result[0].query,result[0].value],['000123','145.12']);
});

test('Excel 日期与短日期按自然日读取，已有实际份额不继承旧净值日',()=>{
  const day=new Date('2026-03-06T00:00:00Z');
  const rows=tableCaptures([['基金代码','持有金额','持有份额','净值日期'],
    [123,123,'',day],[124,345,'','2026/3/6'],[125,300,150,day],[126,100,'','内容不明']]);
  assert.deepEqual(rows.map(r=>r.day),['2026-03-06','2026-03-06',undefined,'内容不明']);
});
