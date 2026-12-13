import { researchAnswerLayout } from './research-answer-layout.ts';
import { MAX_RESEARCH_ARTICLES, type ResearchAnswer, type ResearchArticle } from '../shared/research.ts';

function shortAnswer(content: string) {
  return (researchAnswerLayout(content)?.conclusion ?? content).replace(/【(?:新闻|日线|联网)\d*】/gu, '');
}

export type ResearchSessionState = {
  question: string;
  articles: readonly ResearchArticle[];
  online?: boolean;
  omittedDailySelection?: string;
  answer?: {question: string; data: ResearchAnswer};
  history: { question: string; answer: string }[];
  pendingQuestion?: string;
  busy: boolean;
  error: string | null;
  showAllNews: boolean;
};

const empty: ResearchSessionState = {
  question: '', articles: [], history: [], busy: false, error: null, showAllNews: false,
};

export function researchSessionKey(positionId: string, instrumentId: string) {
  return JSON.stringify([positionId, instrumentId]);
}

export class ResearchSessions {
  private readonly states = new Map<string, ResearchSessionState>();
  private readonly requests = new Map<string, AbortController>();
  private readonly listeners = new Map<string, Set<() => void>>();

  read(key: string) {
    return this.states.get(key) ?? empty;
  }

  subscribe(key: string, listener: () => void) {
    const listeners = this.listeners.get(key) ?? new Set();
    listeners.add(listener);
    this.listeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(key);
    };
  }

  update(key: string, patch: Partial<ResearchSessionState>) {
    this.states.set(key, {...this.read(key), ...patch});
    this.notify(key);
  }

  toggleArticle(key: string, article: ResearchArticle) {
    const {articles}=this.read(key);
    if (articles.some(item=>item.id===article.id)) {
      this.update(key,{articles:articles.filter(item=>item.id!==article.id)});
      return 'removed';
    }
    if (articles.length>=MAX_RESEARCH_ARTICLES) return 'limit';
    this.update(key,{articles:[...articles,article]});
    return 'added';
  }

  ask(key: string, question: string, load: (signal: AbortSignal) => Promise<ResearchAnswer>) {
    if (this.requests.has(key)) return false;
    const controller = new AbortController();
    this.requests.set(key, controller);
    this.update(key, {busy: true, error: null, pendingQuestion: question});
    void this.complete(key, question, controller, load);
    return true;
  }

  retain(keys: ReadonlySet<string>) {
    for (const key of this.states.keys()) {
      if (keys.has(key)) continue;
      const request = this.requests.get(key);
      this.requests.delete(key);
      this.states.delete(key);
      request?.abort();
      this.notify(key);
    }
  }

  clear() {
    this.retain(new Set());
  }

  private async complete(key: string, question: string, controller: AbortController, load: (signal: AbortSignal) => Promise<ResearchAnswer>) {
    let result: Partial<ResearchSessionState>;
    try {
      const data = await load(AbortSignal.any([controller.signal, AbortSignal.timeout(150_000)]));
      const state = this.read(key);
      const history = state.answer
        ? [...state.history, {question: state.answer.question, answer: shortAnswer(state.answer.data.content)}].slice(-5)
        : state.history;
      result = {answer: {question, data}, history, ...(
        state.question.trim() === question ? {question: ''} : {}
      )};
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      result = {error: cause instanceof Error && cause.name==='TimeoutError' ? '回答等待超时，请重试。' : message};
    }
    if (this.requests.get(key)!==controller) return;
    this.requests.delete(key);
    this.update(key, {...result, pendingQuestion: undefined, busy: false});
  }

  private notify(key: string) {
    for (const listener of this.listeners.get(key) ?? []) listener();
  }
}
