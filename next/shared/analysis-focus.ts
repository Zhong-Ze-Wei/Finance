export const analysisFocusOptions = [
  {id:'long-term',label:'长期观察',description:'长期趋势、你的持有逻辑与目标价格'},
  {id:'risk',label:'风险复核',description:'反面证据、回撤与逻辑失效条件'},
  {id:'technical',label:'技术解读',description:'均线、Vegas、RSI 与波动证据'},
] as const;
export type AnalysisFocus = typeof analysisFocusOptions[number]['id'];
export function isAnalysisFocus(value:unknown):value is AnalysisFocus {
  return analysisFocusOptions.some(option=>option.id===value);
}

export interface AnalysisHistory {
  sessions: number;
  from: string | null;
  to: string | null;
  calendarDaysInclusive: number | null;
}

export interface AnalysisReport {
  content: string;
  model: string;
  focus: AnalysisFocus;
  cached?: boolean;
  history?: AnalysisHistory;
}
export type AnalysisPhase = 'history' | 'generation';
export const analysisProgressType = 'application/x-ndjson';
export type AnalysisUpdate =
  | { type: 'progress'; phase: AnalysisPhase }
  | { type: 'text'; text: string }
  | { type: 'result'; report: AnalysisReport }
  | { type: 'error'; error: string };
