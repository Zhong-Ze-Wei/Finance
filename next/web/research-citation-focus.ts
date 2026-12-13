export function matchingResearchCitations<T extends HTMLElement>(trigger: T, scope: ParentNode = document) {
  const reference = trigger.dataset.researchReference;
  if (!reference) return [];
  const name = trigger.getAttribute('aria-label');
  return [...scope.querySelectorAll<T>('.research-answer [data-research-reference]')]
    .filter(node=>node.tagName===trigger.tagName && node.dataset.researchReference===reference && node.getAttribute('aria-label')===name);
}

export function researchVisibleTop(target: HTMLElement) {
  const reading = target.closest('.asset-market-reading[data-pin-chart]');
  const chart = reading?.querySelector('.asset-market-chart');
  return Math.max(0, chart?.getBoundingClientRect().bottom ?? 0);
}

export function keepResearchTargetVisible(target: HTMLElement) {
  const top = researchVisibleTop(target);
  if (top && target.getBoundingClientRect().top < top) {
    target.scrollIntoView({block:'start',behavior:'instant'});
  }
}

export function focusResearchCitation(target: HTMLElement, top: number) {
  target.focus({preventScroll:true});
  const visibleTop = researchVisibleTop(target);
  const preferredTop = visibleTop ? Math.max(top, visibleTop + 4) : top;
  const distance = target.getBoundingClientRect().top - preferredTop;
  if (Math.abs(distance)>1) window.scrollBy({top:distance,behavior:'instant'});
}
