const integrationPrefix = 'external:integration:';

export function alertEventPrefix(integrationId?: string) {
  return integrationId ? `${integrationPrefix}${integrationId}:` : integrationPrefix;
}

export function allowsAlertRequest(method: string, rawPath: string, prefix: string) {
  const path=rawPath.replace(/%3a/gi,':');
  if(method==='POST')return path==='/alerts';
  if(method!=='GET')return false;
  if(path==='/openapi.json')return true;
  const start=`/events/${prefix}`;
  return path.startsWith(start) && /^[a-f0-9]{64}\/deliveries$/.test(path.slice(start.length));
}
