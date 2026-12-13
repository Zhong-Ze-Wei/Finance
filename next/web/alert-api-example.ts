const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

export function alertCurlExample(endpoint: string, channelId: string): string {
  const payload = JSON.stringify({
    title: '我的外部观察', body: '记录变化与依据', channelIds: [channelId],
  });
  return [
    `curl --fail-with-body -X POST ${shellQuote(endpoint)}`,
    '  -H "Authorization: Bearer $FINANCE_API_TOKEN"',
    '  -H "Idempotency-Key: $FINANCE_EVENT_ID"',
    "  -H 'Content-Type: application/json'",
    `  --data-raw ${shellQuote(payload)}`,
  ].join(' \\\n');
}

export function alertDeliveryCurlExample(origin: string): string {
  return [
    `curl --fail-with-body --globoff ${shellQuote(new URL(origin).origin + '/')}"\${FINANCE_DELIVERIES_PATH#/}"`,
    '  -H "Authorization: Bearer $FINANCE_API_TOKEN"',
  ].join(' \\\n');
}
