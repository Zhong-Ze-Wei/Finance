export function newsHeadline(title: string, source = ''): string {
  const suffix = title.match(/\s+[-–—|]\s+([^-–—|]+)$/u);
  const publisher = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const headline = suffix && publisher(suffix[1]) === publisher(source) ? title.slice(0, suffix.index) : title;
  return headline.replace(/(?:[_＿](?:公司新闻|滚动新闻|基金提醒|财经|雷达))+\s*$/u, '').trim() || title;
}

/** Hide title-only RSS excerpts; full source text remains available in the detail. */
export function newsPreview(title: string, summary: string | undefined, source = ''): string {
  if (!summary?.trim()) return '';
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const publisher = normalize(source);
  const withoutPublisher = (value: string) => {
    const text = normalize(value);
    return publisher && text.endsWith(publisher) ? text.slice(0, -publisher.length).replace(/[-–—|·]$/u, '') : text;
  };
  return withoutPublisher(title) === withoutPublisher(summary) ? '' : summary.trim();
}
