import type {ScreenSpec} from './screen.ts';

export type ScreenDraft={
  origin:'local'|'ai';spec?:ScreenSpec;assumptions:string[];issues:string[];
  availability?:{day:string;count:number;unknown:number;examples:string[];warnings:string[]};
};
export const examples=[
  '一年回撤至少15%，连续2天站上60日线，成交额中位数大于3000万',
  '沪市宽基，三年价格分位低于25%，按费率从低到高取前5名',
  '中证500，同指数逐只看，管理费加托管费不超过0.3%',
  '鱼盆转强，规模至少10亿',
  '适合观察网格的行业ETF，成交额中位数不低于5000万',
  '回归下沿，同指数只看一只',
];
