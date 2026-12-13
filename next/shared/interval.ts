export type IntervalTarget={path:string;fund?:boolean;basis?:'raw'|'adjusted';through?:string};
export type Span={from:string;to:string};
export type Moment={
  date:string;kind:'move'|'action'|'news'|'alert'|'screen';title:string;
  note?:string;url?:string;source?:string;late?:boolean;close?:number;barIndex?:number;
};
export type SpanReport=Span & {
  name:string;symbol:string;currency:string;timezone:string;basis:'raw'|'adjusted';comparableAvailable?:boolean;
  prices?:{count:number;first:string;last:string;start:number;finish:number;min:number;max:number;change:number|null;
    drawdown:number|null;fromPeak?:string;toTrough?:string;lowDay:string;highDay:string;series:{date:string;close:number;index:number}[]};
  news:{oldest?:string;latest?:string;count:number;shown:number;enabled:boolean};
  moments:Moment[];notes:string[];ai:boolean;
};
