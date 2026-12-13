export const deliveryModes={record:'只记录',change:'有变化时',daily:'每天汇总',weekly:'每周五汇总'} as const;
export const changeLabels={entered:'新入选',left:'退出',replaced:'代表更换',retained:'持续入选',restored:'恢复可比',unlisted:'不在当期目录'} as const;
export type ChangeType=keyof typeof changeLabels;
export type Subscription = {
  id:string;screenVersion:number;version:number;enabled:boolean;mode:keyof typeof deliveryModes;
  channelIds:string[];versions:Record<string,number>;changes:ChangeType[];afterDays:number;hour:number;quiet:boolean;updatedAt:string;
};
export type Difference = {kind:ChangeType;code:string;name:string;previous?:string;days?:number};
export type ScreenChange = {
  id:string;screen:string;day:string;snapshot:string;mode:'baseline'|'compared'|'correction';
  changes:Difference[]; reviewedAt?:string; matched:number;unknown:number;stayed:number;held:number;at:string;
};
export type SubscriptionView={
  subscription?:Subscription;latest?:ScreenChange;blocked:boolean;note?:string;due?:string;
};

export type ScreenStatus = {
  mode: keyof typeof deliveryModes;
  active: boolean;
  blocked: boolean;
  day?: string;
  snapshot?: string;
  phase?: ScreenChange['mode'];
  changed?: number;
  reviewed?: boolean;
  matched?: number;
  held?: number;
};
