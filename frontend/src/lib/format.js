export function number(n) {
  return BigInt(n).toLocaleString('en-US');
}
export function units(amount, decimals = 18, group = true) {
  const value = BigInt(amount || 0),
    unit = 10n ** BigInt(decimals);
  const whole = value / unit,
    fraction = String(value % unit)
      .padStart(decimals, '0')
      .replace(/0+$/, '');
  return (group ? number(whole) : String(whole)) + (fraction ? '.' + fraction : '');
}
export function time(ts) {
  return new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ');
}
export function ago(ts, now) {
  const s = Math.max(0, now - ts);
  if (s < 60) return s + ' 秒前';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  return Math.floor(s / 86400) + ' 天前';
}
export function reward(n) {
  return n === 0 ? '0' : n >= 28000 ? '0.1' : n >= 6500 ? '0.02' : '2';
}
export const short = (h) => (h.length > 17 ? h.slice(0, 10) + '…' + h.slice(-6) : h);
export function heightKey(input) {
  if (!/^#?(?:[0-9]{1,19}|[0-9]{1,3}(?:,[0-9]{3}){1,6})$/.test(input)) return null;
  const n = BigInt(input.replace(/[# ,]/g, ''));
  return n < 2n ** 63n ? String(n) : null;
}
export function intervals(blocks) {
  const points = [];
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i - 1],
      parent = blocks[i],
      delta = b.timestamp - parent.timestamp;
    if (b.number !== parent.number + 1 || delta <= 0) break;
    points.push({ height: b.number, delta });
  }
  return points.reverse();
}
