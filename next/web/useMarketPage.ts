import { useCallback, useLayoutEffect, useRef, useState } from 'react';

function canTurnPage(target: EventTarget | null) {
  return !document.querySelector('[aria-modal="true"]')
    && !(target instanceof Element && target.closest('input, textarea, select, .research-conversation, [contenteditable="true"]'));
}

export function useMarketPage(active: boolean) {
  const pane = useRef<HTMLElement>(null);
  const stopReturn = useRef<(() => void) | null>(null);
  const [research, setResearch] = useState(false);
  const scrollToResearch = useCallback(() => {
    stopReturn.current?.();
    // Land before showing the shortcuts. A pending smooth scroll can rewind to
    // the board if the user presses a button as the chart finishes shrinking.
    // The chart and the research panels animate within this fixed viewport.
    pane.current?.scrollIntoView({block: 'start', behavior: 'instant'});
  }, []);
  const scrollToOverview = useCallback(() => {
    stopReturn.current?.();
    const root = document.documentElement;
    const start = performance.now();
    let frame = 0;
    let stableFrames = 0;
    const release = () => {
      cancelAnimationFrame(frame);
      root.removeAttribute('data-returning-overview');
      window.removeEventListener('wheel', release);
      window.removeEventListener('touchstart', release);
      stopReturn.current = null;
    };
    const settle = (now: number) => {
      const view = pane.current;
      const plot = view?.querySelector<SVGSVGElement>('svg.market-chart__svg');
      // The final fraction of a pixel can keep the time bar moving for
      // several frames. Refocusing a control in that interval can scroll it
      // to the middle and inadvertently put the chart back in research.
      const growing = plot?.getAnimations?.().some(animation =>
        (animation.playState === 'running' || animation.pending) &&
        'transitionProperty' in animation && animation.transitionProperty === 'height');
      const plotReady = !plot || (!growing &&
        Math.abs(plot.getBoundingClientRect().height - Number.parseFloat(plot.style.height)) < .1);
      const atOverview = window.scrollY <= 1 && !view?.matches('[data-market-page="research"]');
      stableFrames = atOverview && plotReady ? stableFrames + 1 : 0;
      if (stableFrames >= 2 || now - start >= 750) {
        window.scrollTo({ top: 0, behavior: 'instant' });
        release();
      } else {
        frame = requestAnimationFrame(settle);
      }
    };
    stopReturn.current = release;
    // Keep the previous snap point from taking over while the overview chart grows.
    root.setAttribute('data-returning-overview', '');
    window.addEventListener('wheel', release, { passive: true });
    window.addEventListener('touchstart', release, { passive: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
    frame = requestAnimationFrame(settle);
  }, []);
  useLayoutEffect(()=>{
    const node = pane.current;
    if (!active || !node) {
      setResearch(false);
      return;
    }
    let frame = 0;
    let settleTimer = 0;
    let wheelTime = -Infinity;
    let wheelTravel = 0;
    let wheelPage: 'chart' | 'research' | null = null;
    let wheelTurned = false;
    let touchStart: { id: number; x: number; y: number; page: 'chart' | 'research' } | null = null;
    let current: boolean | undefined;
    let fromOverview = window.scrollY<=2;
    let alignOnSettle = false;
    const read = () => {
      frame = 0;
      const scroll = window.scrollY;
      const atTop = scroll <= 2;
      const landing = scroll + node.getBoundingClientRect().top - 8;
      // Resize the same chart while the page is moving toward its second snap point.
      const next = !atTop && scroll >= Math.min(landing, Math.max(12, landing * .4));
      if (atTop) {
        fromOverview = true;
        alignOnSettle = false;
      } else if (next && fromOverview) {
        fromOverview = false;
        alignOnSettle = true;
      }
      if (next!==current) {
        current = next;
        setResearch(next);
      }
    };
    const settle = () => {
      if (!alignOnSettle) return;
      alignOnSettle = false;
      // An oversized snap area lets an inertial touch gesture pass its start.
      if (node.getBoundingClientRect().top < -8) node.scrollIntoView({block:'start',behavior:'instant'});
    };
    function schedule() {
      if (!frame) frame = requestAnimationFrame(read);
      if (fromOverview || alignOnSettle) {
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(settle,150);
      }
    }
    const pageAtStart = () => {
      if (window.scrollY <= 2) return 'chart';
      return Math.abs(node.getBoundingClientRect().top - 8) <= 16 ? 'research' : null;
    };
    function turn(page: 'chart' | 'research') {
      if (page === 'chart') scrollToResearch();
      else scrollToOverview();
    }
    const turnWithKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !canTurnPage(event.target)) return;
      const page = pageAtStart();
      if (page === 'chart' && event.key === 'PageDown') {
        event.preventDefault();
        if (!event.repeat) {
          fromOverview = false;
          alignOnSettle = false;
          scrollToResearch();
        }
      } else if (page === 'research' && event.key === 'PageUp') {
        event.preventDefault();
        if (!event.repeat) scrollToOverview();
      } else if (page === 'research' && event.key === 'PageDown') {
        event.preventDefault();
        alignOnSettle = false;
        const chartHeight = node.querySelector('.asset-market-chart')?.clientHeight ?? 0;
        window.scrollBy({ top: Math.max(120, window.innerHeight - chartHeight - 16), behavior: 'instant' });
      }
    };
    function turnWithWheel(event: WheelEvent) {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)
        || !canTurnPage(event.target)) return;

      const now = performance.now();
      if (now - wheelTime > 160) {
        wheelTravel = 0;
        wheelTurned = false;
        wheelPage = pageAtStart();
        if ((wheelPage === 'chart' && event.deltaY <= 0) || (wheelPage === 'research' && event.deltaY >= 0)) wheelPage = null;
      }
      wheelTime = now;
      if (!wheelPage || !event.cancelable) return;
      const forward = wheelPage === 'chart' ? event.deltaY : -event.deltaY;
      if (forward <= 0) {
        wheelPage = null;
        wheelTravel = 0;
        return;
      }
      event.preventDefault();
      if (wheelTurned) return;
      wheelTravel += forward * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
      if (wheelTravel >= 24) {
        wheelTurned = true;
        turn(wheelPage);
      }
    }
    function beginTouch(event: TouchEvent) {
      cancelTouch();
      const page = pageAtStart();
      if (!page || event.touches.length !== 1 || !canTurnPage(event.target)) return;
      const touch = event.touches[0];
      touchStart = { id: touch.identifier, x: touch.clientX, y: touch.clientY, page };
      window.addEventListener('touchmove', moveTouch, { passive: false });
    }
    function moveTouch(event: TouchEvent) {
      const start = touchStart;
      if (!start || event.touches.length !== 1) return cancelTouch();
      const touch = event.touches[0];
      const horizontal = Math.abs(touch.clientX - start.x);
      const vertical = start.page === 'chart' ? start.y - touch.clientY : touch.clientY - start.y;
      // Once the gesture starts toward the adjacent page, don't let native inertia choose another snap point.
      if (vertical > horizontal * 1.35) {
        if (event.cancelable) event.preventDefault();
      } else if (horizontal >= 8 || vertical <= -8) cancelTouch();
    }
    function endTouch(event: TouchEvent) {
      const start = touchStart;
      cancelTouch();
      if (!start || !canTurnPage(event.target)) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === start.id);
      if (!touch) return;
      const vertical = start.page === 'chart' ? start.y - touch.clientY : touch.clientY - start.y;
      if (vertical >= 36 && vertical > Math.abs(touch.clientX - start.x) * 1.35) turn(start.page);
    }
    function cancelTouch() {
      touchStart = null;
      window.removeEventListener('touchmove', moveTouch);
    }
    read();
    window.addEventListener('scroll',schedule,{passive:true});
    window.addEventListener('resize',schedule);
    window.addEventListener('keydown',turnWithKey);
    window.addEventListener('wheel',turnWithWheel,{passive:false});
    window.addEventListener('touchstart',beginTouch,{passive:true});
    window.addEventListener('touchend',endTouch,{passive:true});
    window.addEventListener('touchcancel',cancelTouch,{passive:true});
    return ()=>{
      cancelAnimationFrame(frame);
      cancelTouch();
      stopReturn.current?.();
      window.clearTimeout(settleTimer);
      window.removeEventListener('scroll',schedule);
      window.removeEventListener('resize',schedule);
      window.removeEventListener('keydown',turnWithKey);
      window.removeEventListener('wheel',turnWithWheel);
      window.removeEventListener('touchstart',beginTouch);
      window.removeEventListener('touchend',endTouch);
      window.removeEventListener('touchcancel',cancelTouch);
    };
  },[active, scrollToOverview, scrollToResearch]);
  return {pane, page:research?'research' as const:'chart' as const, scrollToOverview, scrollToResearch};
}
