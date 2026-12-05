export const DAY_COLORS = ['#0F4C5C', '#2563EB', '#D97706', '#7C3AED', '#059669', '#DC2626', '#DB2777', '#0891B2'];

export function getDayColor(dayNum: number): string {
  if (!dayNum || dayNum < 1) return '#0F4C5C';
  return DAY_COLORS[(dayNum - 1) % DAY_COLORS.length];
}
