import assert from 'node:assert/strict';
import test from 'node:test';
import { researchAnswerLayout } from '../web/research-answer-layout.ts';

test('research displays a short conclusion and uncertainty before the complete details',()=>{
  const conclusion='两篇报道的价格口径不同【新闻1】。', openQuestions='- 尚无下一根收盘【日线1】。';
  const details='- 【新闻2】和【日线2】对应同一天。\n\n### 来源限制\n\n核对【联网2】的原文。';
  const text='## 结论\n\n两篇报道的价格口径不同【新闻1】。\n\n## 待核实\n\n- 尚无下一根收盘【日线1】。\n\n## 逐项对照\n\n'+details;
  assert.deepEqual(researchAnswerLayout(text.replaceAll('\n','\r\n')),{conclusion,openQuestions,details});
  const reordered = `## 结论\n\n${conclusion}\n\n## 逐项对照\n\n${details}\n\n## 待核实\n\n${openQuestions}`;
  assert.deepEqual(researchAnswerLayout(reordered),{conclusion,openQuestions,details});
  assert.deepEqual(researchAnswerLayout('## 结论\n\n可直接比对【日线】。'),{
    conclusion:'可直接比对【日线】。',openQuestions:undefined,details:undefined,
  });
  assert.deepEqual(researchAnswerLayout('## 结论\n\n可直接比对【日线】。\n\n## 逐项对照\n\n另见【联网1】。'),{
    conclusion:'可直接比对【日线】。',openQuestions:undefined,details:'另见【联网1】。',
  });
});

test('legacy or ambiguous response boundaries keep the answer intact',()=>{
  const legacy='先回答，再核对【日线】。';
  assert.equal(researchAnswerLayout(legacy),null);
  assert.equal(researchAnswerLayout('## 待核实\n内容\n## 结论\n真相'),null);
  assert.equal(researchAnswerLayout('## 结论\n第一处\n## 结论\n第二处'),null);
  assert.equal(researchAnswerLayout('## 结论\n结论\n## 逐项对照\n'),null);
  assert.equal(researchAnswerLayout('## 结论\n先说结论。\n## 价格对照\n保留完整的来源和价格。'),null);
  assert.equal(researchAnswerLayout('## 结论\n先说结论。\n# 名义价值\n保留完整的来源和价格。'),null);
  assert.equal(researchAnswerLayout('## 结论\n先说结论。\n##\n保留完整的来源和价格。'),null);
  assert.equal(researchAnswerLayout('## 结论\n代码样例\n~~~\n## 逐项对照\n~~~'),null);
});
