/* Jalali (Persian) calendar — pure integer arithmetic, no Intl (a Worker's ICU data is not something to depend on).
   Algorithm: the widely used jalaali "breaks" method, valid for years -61 … 3177. Verified in tests against Intl for every day 1900–2100. */
const J_BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
const jdiv = (a, b) => ~~(a / b);
const jmod = (a, b) => a - ~~(a / b) * b;
function jalCal(jy, withoutLeap) {
  const bl = J_BREAKS.length; let gy = jy + 621, leapJ = -14, jp = J_BREAKS[0], jm, jump = 0, leap, n, i;
  if (jy < jp || jy >= J_BREAKS[bl - 1]) throw new RangeError('jalali year');
  for (i = 1; i < bl; i += 1) {
    jm = J_BREAKS[i]; jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + jdiv(jump, 33) * 8 + jdiv(jmod(jump, 33), 4); jp = jm;
  }
  n = jy - jp;
  leapJ = leapJ + jdiv(n, 33) * 8 + jdiv(jmod(n, 33) + 3, 4);
  if (jmod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = jdiv(gy, 4) - jdiv((jdiv(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (withoutLeap) return { gy, march };
  if (jump - n < 6) n = n - jump + jdiv(jump + 4, 33) * 33;
  leap = jmod(jmod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}
function g2d(gy, gm, gd) {
  let d = jdiv((gy + jdiv(gm - 8, 6) + 100100) * 1461, 4) + jdiv(153 * jmod(gm + 9, 12) + 2, 5) + gd - 34840408;
  d = d - jdiv(jdiv(gy + 100100 + jdiv(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}
function d2g(jdn) {
  let j = 4 * jdn + 139361631;
  j = j + jdiv(jdiv(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = jdiv(jmod(j, 1461), 4) * 5 + 308;
  const gd = jdiv(jmod(i, 153), 5) + 1, gm = jmod(jdiv(i, 153), 12) + 1, gy = jdiv(j, 1461) - 100100 + jdiv(8 - gm, 6);
  return { gy, gm, gd };
}
function j2d(jy, jm, jd) { const r = jalCal(jy, true); return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - jdiv(jm, 7) * (jm - 7) + jd - 1; }
function d2j(jdn) {
  const gy = d2g(jdn).gy; let jy = gy - 621; const r = jalCal(jy, false), jdn1f = g2d(gy, 3, r.march); let k = jdn - jdn1f, jd, jm;
  if (k >= 0) {
    if (k <= 185) { jm = 1 + jdiv(k, 31); jd = jmod(k, 31) + 1; return { jy, jm, jd }; }
    k -= 186;
  } else { jy -= 1; k += 179; if (r.leap === 1) k += 1; }
  jm = 7 + jdiv(k, 30); jd = jmod(k, 30) + 1;
  return { jy, jm, jd };
}
const J_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
const toJalali = (gy, gm, gd) => d2j(g2d(gy, gm, gd));
const fromJalali = (jy, jm, jd) => d2g(j2d(jy, jm, jd));
const jalaliLeapYear = (jy) => jalCal(jy, false).leap === 0;
const gregorianDays = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN; };
function validIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
/* Iran has used a fixed UTC+03:30 since 2022 (no daylight saving), so "today in Iran" is plain arithmetic. */
const tehranToday = (nowMs = Date.now()) => new Date(nowMs + 12600000).toISOString().slice(0, 10);
const daysUntil = (iso, nowMs) => (validIso(iso) ? Math.round(gregorianDays(iso) - gregorianDays(tehranToday(nowMs))) : null);
function jalaliLabel(iso) {
  if (!validIso(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number); const j = toJalali(y, m, d);
  return fa(j.jd) + ' ' + J_MONTHS[j.jm - 1] + ' ' + fa(j.jy);
}
/* "۱۴۰۶/۰۳/۱۵", "1406-3-15", "۱۵ خرداد ۱۴۰۶", "2027-06-05", "5 June 2027" is NOT supported on purpose (Persian users write Persian or numeric dates). Returns an ISO date or ''. */
function parseDateFa(text) {
  let s = String(text || '').replace(/[۰-۹]/g, (c) => String(FA_DIGITS.indexOf(c))).replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').trim();
  if (s.length > 40) return '';
  let y, m, d, mm;
  if ((mm = /^(\d{1,4})\s*[/\-.\s]\s*(\d{1,2})\s*[/\-.\s]\s*(\d{1,4})$/.exec(s))) {
    const a = +mm[1], b = +mm[2], c = +mm[3];
    if (mm[1].length === 4 || a > 31) { y = a; m = b; d = c; } else if (mm[3].length === 4 || c > 31) { y = c; m = b; d = a; } else return '';
  } else if ((mm = /^(\d{1,2})\s+([^\d\s]+)\s+(\d{2,4})$/.exec(s))) {
    d = +mm[1]; y = +mm[3]; m = J_MONTHS.indexOf(mm[2].replace(/\u200c/g, '')) + 1;
    if (y < 100) y += 1400;
    if (!m) return '';
    return jalaliToIso(y, m, d);
  } else return '';
  if (y >= 1700) { const iso = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'); return validIso(iso) ? iso : ''; }
  return jalaliToIso(y, m, d);
}
function jalaliToIso(jy, jm, jd) {
  if (!(jy >= 1300 && jy <= 1700) || jm < 1 || jm > 12 || jd < 1 || jd > 31) return '';
  if (jm > 6 && jd > 30) return '';
  if (jm === 12 && jd === 30 && !jalaliLeapYear(jy)) return '';
  const g = fromJalali(jy, jm, jd);
  return g.gy + '-' + String(g.gm).padStart(2, '0') + '-' + String(g.gd).padStart(2, '0');
}
