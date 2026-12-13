import { analysisProgressType, type AnalysisFocus, type AnalysisPhase, type AnalysisReport, type AnalysisUpdate } from '../shared/analysis-focus.ts';
import { apiResponse, json, readApiJson } from './api.ts';

export async function readChartAnalysis(
  positionId: string,
  request: { focus: AnalysisFocus; extendedHistory: boolean },
  signal: AbortSignal,
  onProgress: (phase: AnalysisPhase) => void,
  onText: (text: string) => void,
): Promise<AnalysisReport> {
  const response = await apiResponse(`/positions/${encodeURIComponent(positionId)}/analyze`, {
    ...json(request), signal, headers: { Accept: analysisProgressType },
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith(analysisProgressType)) {
    return readApiJson<AnalysisReport>(response);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('没有收到分析结果，请重试。');
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    let finished = false;
    while (!finished) {
      const chunk = await reader.read();
      finished = chunk.done;
      buffer += decoder.decode(chunk.value, { stream: !finished });
      if (buffer.length > 1_000_000) throw new Error('分析响应超过大小限制。');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      if (finished && buffer.trim()) lines.push(buffer);
      for (const line of lines) {
        if (!line.trim()) continue;
        const update = JSON.parse(line) as AnalysisUpdate;
        if (update.type === 'result') return update.report;
        if (update.type === 'error') throw new Error(update.error);
        if (update.type === 'progress') onProgress(update.phase);
        if (update.type === 'text') onText(update.text);
      }
    }
    throw new Error('分析连接中断，未收到完整报告。');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
