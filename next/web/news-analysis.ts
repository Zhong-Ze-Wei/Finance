type SearchSource = { title: string; url: string };

export type NewsDetailAnalysisState =
  | { itemId: string; status: 'pending' }
  | { itemId: string; status: 'success'; content: string; sources?: SearchSource[] }
  | { itemId: string; status: 'error'; message: string };

/** A result belongs to the detail view that requested it, including reopened items. */
export async function runNewsDetailAnalysis(
  itemId: string,
  request: () => Promise<{ content?: string; sources?: SearchSource[] }>,
  isCurrent: () => boolean,
  publish: (state: NewsDetailAnalysisState) => void,
): Promise<boolean> {
  if (!isCurrent()) return false;
  publish({ itemId, status: 'pending' });
  try {
    const result = await request();
    if (!isCurrent()) return false;
    if (typeof result.content !== 'string' || !result.content.trim()) throw new Error('模型没有返回分析内容。');
    const sources = (Array.isArray(result.sources) ? result.sources : []).filter(source => {
      if (!source || typeof source.title !== 'string' || typeof source.url !== 'string') return false;
      try {
        const url = new URL(source.url);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
      } catch { return false; }
    });
    publish({ itemId, status: 'success', content: result.content, ...(sources.length ? { sources } : {}) });
    return true;
  } catch (error) {
    if (isCurrent()) publish({ itemId, status: 'error', message: error instanceof Error ? error.message : '新闻分析失败，请重试。' });
    return false;
  }
}
