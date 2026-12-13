export function schedulerStatus(scheduler: { lastTickAt?: string; error?: string | null } | undefined, observedAt: number) {
  const tickAt = Date.parse(scheduler?.lastTickAt ?? '');
  if (!Number.isFinite(tickAt)) return '尚无调度记录';
  if (observedAt - tickAt > 120_000) return '超过 2 分钟未完成调度';
  if (scheduler?.error) return '最近一次调度出错';
  return '最近调度已完成';
}

type HealthSnapshot = {
  observedAt?: string;
  scheduler?: {lastTickAt?:string;error?:string|null} | null;
  lastPoll?: {at?:string} | null;
};

export function monitoringHealth(snapshot: HealthSnapshot, pollSeconds: number, hasAssets: boolean, connectionFailed = false) {
  if (connectionFailed) return {kind:'connection',label:'无法确认后台状态',message:'网页未能刷新，以下仍是上次取得的数据。服务器上的提醒可能仍在运行。'} as const;
  const observedAt = Date.parse(snapshot.observedAt ?? '');
  const tickAt = Date.parse(snapshot.scheduler?.lastTickAt ?? '');
  if (!Number.isFinite(observedAt) || !Number.isFinite(tickAt) || tickAt > observedAt + 60_000) return {kind:'initial',label:'等待后台运行记录',message:'网页已连接，暂未取得可验证的后台运行记录。'} as const;
  if (snapshot.scheduler?.error || observedAt - tickAt > 120_000) return {kind:'scheduler',label:'后台检查异常',message:'网页可以访问，但后台调度未正常完成。当前不能确认提醒正在运行。'} as const;
  if (hasAssets) {
    const pollAt = Date.parse(snapshot.lastPoll?.at ?? '');
    if (!Number.isFinite(pollAt) || pollAt > observedAt + 60_000) return {kind:'initial',label:'等待首次行情检查',message:'后台已响应，尚未取得可验证的行情检查记录。'} as const;
    if (observedAt - pollAt > pollSeconds * 1000 + 120_000) return {kind:'poll',label:'行情检查延迟',message:'后台仍有响应，但行情检查超过预定间隔。页面保留最近一次有效报价。'} as const;
  }
  return null;
}
