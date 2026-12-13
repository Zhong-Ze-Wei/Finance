import { useLayoutEffect, useRef } from 'react';

export function useReadingChart(active: boolean, asset: string | null) {
  const chart = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = chart.current;
    const reading = panel?.parentElement;
    if (!active || !panel || !reading) return;
    const wide = window.matchMedia('(min-width: 1180px) and (min-height: 700px)');
    const update = () => {
      const height = Math.ceil(panel.getBoundingClientRect().height);
      const canPin = wide.matches && height <= window.innerHeight * 0.44;
      reading.toggleAttribute('data-pin-chart', canPin);
      if (canPin) reading.style.setProperty('--reading-chart-offset', `${height + 12}px`);
      else reading.style.removeProperty('--reading-chart-offset');
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(panel);
    window.addEventListener('resize', update);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', update);
      reading.removeAttribute('data-pin-chart');
      reading.style.removeProperty('--reading-chart-offset');
    };
  }, [active, asset]);

  return chart;
}
