import { useLayoutEffect, useRef, type RefObject } from 'react';

/** FLIP with native animations: no timer loop, and no animation on data polling. */
export function useAnimatedGrid(ref: RefObject<HTMLElement | null>, layoutKey: string, animateAppearances = true, layoutGroup?: string) {
  const previous = useRef(new Map<string, { x: number; y: number }>()), previousWidth = useRef(0);
  const previousGroup = useRef(layoutGroup);
  useLayoutEffect(() => {
    const grid = ref.current; if (!grid) return;
    const sameLayout = previousWidth.current === grid.clientWidth && previousGroup.current === layoutGroup;
    previousWidth.current = grid.clientWidth;
    previousGroup.current = layoutGroup;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map<string, { x: number; y: number }>();
    grid.querySelectorAll<HTMLElement>('[data-layout-id]').forEach((element, index) => {
      const id = element.dataset.layoutId!, point = { x: element.offsetLeft, y: element.offsetTop }, old = sameLayout ? previous.current.get(id) : undefined;
      next.set(id, point);
      if (reduced || !element.animate) return;
      element.getAnimations().forEach(animation => animation.cancel());
      if (old && (old.x !== point.x || old.y !== point.y)) element.animate([{ transform: `translate(${old.x - point.x}px, ${old.y - point.y}px)` }, { transform: 'translate(0,0)' }], { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' });
      else if (!old && animateAppearances) element.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180, delay: Math.min(index * 18, 90), fill: 'backwards', easing: 'ease-out' });
    });
    previous.current = next;
  }, [ref, layoutKey, animateAppearances, layoutGroup]);
}
