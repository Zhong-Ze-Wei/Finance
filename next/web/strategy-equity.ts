export function equityIndexAt(fraction: number, dates: number[]): number {
  const last = dates.length - 1;
  if (last < 0 || !Number.isFinite(fraction) || fraction >= 1) return last;
  if (fraction <= 0) return 0;
  const target = dates[0] + fraction * (dates[last] - dates[0]);
  let left = 0, right = last;
  while (right - left > 1) {
    const middle = Math.floor((left + right) / 2);
    if (dates[middle] < target) left = middle;
    else right = middle;
  }
  return target - dates[left] < dates[right] - target ? left : right;
}
export function equityBounds(values: number[]) {
  const min = Math.min(...values), max = Math.max(...values);
  if (max !== min) return {min,max};
  const padding = Math.abs(max)*.01 || 1;
  return {min:min-padding,max:max+padding};
}
