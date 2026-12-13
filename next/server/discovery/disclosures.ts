// Only use a notice when the instrument and the last verified trading day
// both agree. A fresh trade always takes precedence over the cached notice.
export const tradingNotices = [{
  code:'530080',published:'2026-11-12',day:'2026-11-13',last:'2026-11-12',
  title:'基金持有人大会计票日起停牌',
  url:'https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-11-12/530080_20261112_N1G8.pdf',
}];
export function tradingNotice(code:string,asOf:string,last?:string) {
  return tradingNotices.find(row=>row.code===code&&row.day<=asOf&&row.last===last);
}
