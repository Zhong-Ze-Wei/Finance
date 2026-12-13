import type { Instrument } from './contracts.ts';

export const dayMs = 86_400_000;
const dailyClosePublished = 15*60+35;
const shanghai = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
// https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
// https://www.szse.cn/disclosure/notice/t20251222_618087.html
const holidayRanges = [
  // https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20201224_5286951.shtml
  ['2021-01-01', '2021-01-03'], ['2021-02-11', '2021-02-17'], ['2021-04-03', '2021-04-05'],
  ['2021-05-01', '2021-05-05'], ['2021-06-12', '2021-06-14'], ['2021-09-19', '2021-09-21'], ['2021-10-01', '2021-10-07'],
  // https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20211220_5663057.shtml
  ['2022-01-01', '2022-01-03'], ['2022-01-31', '2022-02-06'], ['2022-04-03', '2022-04-05'],
  ['2022-04-30', '2022-05-04'], ['2022-06-03', '2022-06-05'], ['2022-09-10', '2022-09-12'], ['2022-10-01', '2022-10-07'],
  // https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20221227_5714459.shtml
  ['2023-01-01', '2023-01-02'], ['2023-01-21', '2023-01-27'], ['2023-04-05', '2023-04-05'],
  ['2023-04-29', '2023-05-03'], ['2023-06-22', '2023-06-24'], ['2023-09-29', '2023-10-06'],
  // https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20231226_5733941.shtml
  ['2024-01-01', '2024-01-01'], ['2024-02-09', '2024-02-17'], ['2024-04-04', '2024-04-06'],
  ['2024-05-01', '2024-05-05'], ['2024-06-10', '2024-06-10'], ['2024-09-15', '2024-09-17'], ['2024-10-01', '2024-10-07'],
  // https://www.sse.com.cn/disclosure/dealinstruc/closed/c/c_20241223_10767110.shtml
  ['2025-01-01', '2025-01-01'], ['2025-01-28', '2025-02-04'], ['2025-04-04', '2025-04-06'],
  ['2025-05-01', '2025-05-05'], ['2025-05-31', '2025-06-02'], ['2025-10-01', '2025-10-08'],
  ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'], ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'], ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
].map(([start,end]) => [Date.parse(start),Date.parse(end)] as const);

export const mainlandCalendarRange = { from: '2021-01-01', to: '2026-12-31' };
const extensions = new Set<number>();

// Installed once at startup and again after a verified annual bulletin. Never
// extrapolate the next year's holidays from the days of the week.
export function extendMainlandCalendar(year:number, closed:string[]) {
  if (!Number.isInteger(year) || year<1999 || year>2100 || !Array.isArray(closed) || closed.length<5 || closed.length>36) return false;
  const earlier = year===Number(mainlandCalendarRange.from.slice(0,4))-1;
  const later = year===Number(mainlandCalendarRange.to.slice(0,4))+1;
  if (!earlier && !later) return false;
  if (closed.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d) || !d.startsWith(year+'-') ||
    !Number.isFinite(Date.parse(d)) || !new Date(d).toISOString().startsWith(d))) return false;
  for (const d of closed) extensions.add(Date.parse(d));
  if (earlier) mainlandCalendarRange.from=year+'-01-01';
  if (later) mainlandCalendarRange.to=year+'-12-31';
  return true;
}

export function mainlandTime(timestamp: number) {
  const fields = Object.fromEntries(shanghai.formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return {
    date: `${fields.year}-${fields.month}-${fields.day}`,
    day: Date.UTC(Number(fields.year),Number(fields.month)-1,Number(fields.day)),
    minute: Number(fields.hour)*60+Number(fields.minute),
  };
}

export function mainlandClosure(day: number) {
  if (extensions.has(day) || holidayRanges.some(([start,end]) => day >= start && day <= end)) return '节假日休市';
  const weekday = new Date(day).getUTCDay();
  return weekday === 0 || weekday === 6 ? '周末休市' : null;
}

export function mainlandLastClosedDate(timestamp: number) {
  if (!Number.isFinite(timestamp)) return null;
  const { date, day, minute } = mainlandTime(timestamp);
  if (date<mainlandCalendarRange.from || date>mainlandCalendarRange.to) return null;
  const earliest = Date.parse(mainlandCalendarRange.from);
  let candidate = minute>=dailyClosePublished ? day : day-dayMs;
  while (candidate>=earliest && mainlandClosure(candidate)) candidate-=dayMs;
  return candidate>=earliest ? new Date(candidate).toISOString().slice(0,10) : null;
}

export function mainlandSinaSession(instrument: Instrument, timestamp: number) {
  if (!Number.isFinite(timestamp) || instrument.market !== 'cn' || instrument.priceSource !== 'sina' ||
      !/^(SSE|SZSE):/.test(instrument.symbol) || !/^(sh|sz)\d{6}$/.test(instrument.priceId) || instrument.type === 'crypto') return null;
  const { date, day, minute } = mainlandTime(timestamp);
  // Fixed-price trading can run through 15:30. Allow a short publication buffer before reading today's daily bar.
  const dailyDue = !mainlandClosure(day) && minute >= dailyClosePublished;
  return { date, dailyDue };
}
