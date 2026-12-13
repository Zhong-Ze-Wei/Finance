import assert from 'node:assert/strict';
import test from 'node:test';
import type { ResearchAnswer } from '../shared/research.ts';
import { externalSourceUrl, orderResearchSources, publicationSnapshot, researchReferencePlugin, researchReferencePrefix, researchReferenceSegments } from '../web/research-references.ts';

test('stored external sources open only HTTP(S) links without embedded credentials',()=>{
  assert.equal(externalSourceUrl('https://www.example.org/notice?from=archive')?.hostname,'www.example.org');
  assert.equal(externalSourceUrl('http://example.org/notice')?.protocol,'http:');
  for (const value of [undefined,'','/notice','//example.org/notice','javascript:alert(1)',
    'https://user@example.org/notice','https://:password@example.org/notice']) {
    assert.equal(externalSourceUrl(value),undefined);
  }
});

test('only supplied reference labels become active inside research answers',()=>{
  const labels=new Set(['新闻2','联网2','日线']);
  assert.deepEqual(researchReferenceSegments('【新闻1】 引用【新闻 ２】【联网2】与[日线]。',labels),[
    {text:'【新闻1】 引用'},{text:'【新闻 ２】',label:'新闻2'},{text:'【联网2】',label:'联网2'},{text:'与'},
    {text:'[日线]',label:'日线'},{text:'。'},
  ]);
  const unverifiedLink={type:'link',url:'https://example.com',children:[{type:'text',value:'未核验链接【联网2】'}]};
  const tree={type:'root',children:[{
    type:'paragraph',
    children:[
      {type:'strong',children:[{type:'text',value:'结论【新闻2】'}]},
      {type:'text',value:'【联网9】与[日线]'},
      unverifiedLink,
    ],
  }]};
  researchReferencePlugin(labels)()(tree);
  assert.deepEqual(tree.children[0].children,[
    {type:'strong',children:[
      {type:'text',value:'结论'},
      {type:'link',url:researchReferencePrefix+encodeURIComponent('新闻2'),children:[{type:'text',value:'【新闻2】'}]},
    ]},
    {type:'text',value:'【联网9】与'},
    {type:'link',url:researchReferencePrefix+encodeURIComponent('日线'),children:[{type:'text',value:'[日线]'}]},
    unverifiedLink,
  ]);
  assert.deepEqual(unverifiedLink.children,[{type:'text',value:'未核验链接【联网2】'}]);
});

test('source preview follows active references and retains all remaining evidence once',()=>{
  const answer:ResearchAnswer = {
    content:'',model:'fixture',searched:true,
    news:[{label:'新闻1',title:'报道',articleId:'report-1'},{label:'新闻2',title:'报道',articleId:'report-2'}],
    external:[{label:'联网1',title:'公告',url:'https://example.org/notice'},{label:'搜索来源 2',title:'检索元数据'}],
    chart:{from:'2026-11-16',to:'2026-11-16',source:'fixture',sessions:1},
  };
  const ordered = orderResearchSources(answer,['联网1','新闻2','联网1','日线','新闻9']);
  assert.deepEqual(ordered.first.map(item=>item.label),['联网1','新闻2','日线']);
  assert.deepEqual(ordered.remaining.map(item=>item.label),['新闻1','搜索来源 2']);
  assert.equal(ordered.total,5);
  assert.equal(ordered.cited,true);
  const uncited = orderResearchSources(answer,['联网9']);
  assert.equal(uncited.cited,false);
  assert.deepEqual(uncited.first.map(item=>item.label),['新闻1','联网1','日线']);
  assert.deepEqual(uncited.remaining.map(item=>item.label),['新闻2','搜索来源 2']);
  const native = orderResearchSources({...answer,searchProvider:'aiping'},['新闻1','日线']);
  assert.deepEqual(native.first.map(item=>item.label),['新闻1','日线','联网1']);
  assert.deepEqual(native.remaining.map(item=>item.label),['新闻2','搜索来源 2']);
  assert.deepEqual(orderResearchSources({...answer,news:[],external:[],chart:null},[]),{first:[],remaining:[],total:0,cited:false});
});

test('numbered daily evidence opens distinct references and stays grouped with its report',()=>{
  const answer:ResearchAnswer={
    content:'',model:'fixture',searched:false,chart:null,external:[],
    news:[{label:'新闻1',title:'较新报道',articleId:'report-1'},{label:'新闻2',title:'较早报道',articleId:'report-2'}],
    articleCharts:[
      {label:'日线1',newsLabel:'新闻1',title:'较新报道',articleId:'report-1',status:'missing-publication'},
      {label:'日线2',newsLabel:'新闻2',title:'较早报道',articleId:'report-2',status:'before-history',earliest:'2026-11-16'},
    ],
  };
  const segments=researchReferenceSegments('【日线 ２】 【新闻2】 [日线1] 【日线3】',new Set(['日线1','日线2','新闻2']));
  assert.deepEqual(segments.flatMap(segment=>segment.label??[]),['日线2','新闻2','日线1']);
  assert.equal(segments.at(-1)?.text,' 【日线3】');
  const ordered=orderResearchSources(answer,['日线2','新闻2','日线1','日线3']);
  assert.deepEqual(ordered.first.map(item=>item.label),['新闻2','新闻1']);
  assert.deepEqual(ordered.first.map(item=>item.kind==='news'&&item.reportChart?.label),['日线2','日线1']);
  assert.equal(ordered.total,2);
  assert.equal(ordered.remaining.length,0);
  assert.equal(publicationSnapshot(answer,answer.news[1]),answer.articleCharts![1]);
});

test('single report publication snapshots never attach to other included news or to a manually pinned chart',()=>{
  const news=[{label:'新闻1',title:'选中的报道',articleId:'first'},{label:'新闻2',title:'其他报道',articleId:'second'}];
  const time='2026-11-18T00:00:00Z';
  const chart:NonNullable<ResearchAnswer['chart']>={
    from:'2026-11-17',to:'2026-11-17',sessions:1,source:'OKX',candles:[[time,'60','65','58','62','2026-11-17']],
    publication:{publishedAt:'2026-11-18T01:00:00Z',currency:'USDT',closeAtOrBefore:{time,session:'2026-11-17',close:'62'},closeAfter:null},
  };
  const answer:ResearchAnswer={content:'',model:'fixture',searched:false,chart,news,external:[]};
  assert.equal(publicationSnapshot(answer,news[0])?.status,'available');
  assert.equal(publicationSnapshot(answer,news[1]),undefined);
  assert.equal(publicationSnapshot({...answer,chart:{...chart,publicationArticleId:'second'}},news[0]),undefined);
  assert.equal(publicationSnapshot({...answer,chart:{...chart,publication:undefined,anchor:time}},news[0]),undefined);
});
