// Pure: the Tehran-day window of the AI daily allowances (shared with the bot). Run: node --test tests/sync-unit2.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { tehranDayWindow, TEHRAN_DAY_WIN } from '../worker/worker.mjs';

test('U1 AI daily keys get the Tehran calendar day; the bucket never splits a day', () => {
  const at = (h, m, d = 3) => Date.UTC(2026, 11, d, h, m);
  assert.equal(tehranDayWindow('ai:u:abc', 86400, at(20, 29)).key, 'ai:u:abc:d2026-12-03');      // 23:59 Tehran
  assert.equal(tehranDayWindow('ai:u:abc', 86400, at(20, 30)).key, 'ai:u:abc:d2026-12-04');      // 00:00 Tehran
  assert.equal(tehranDayWindow('ai:u:abc', 86400, at(23, 59)).key, 'ai:u:abc:d2026-12-04');
  assert.equal(tehranDayWindow('ai:u:abc', 86400, at(0, 1, 4)).key, 'ai:u:abc:d2026-12-04');     // UTC midnight passed: same Tehran day
  assert.equal(tehranDayWindow('ai:all', 86400, at(12, 0)).key, 'ai:all:d2026-12-03');
  assert.equal(tehranDayWindow('learn:gen:day', 86400, at(12, 0)).key, 'learn:gen:day:d2026-12-03');
  const w = tehranDayWindow('ai:v:abc', 86400, at(12, 0));
  assert.equal(w.window, TEHRAN_DAY_WIN);
  assert.equal(Math.floor(at(12, 0) / 1000 / w.window), Math.floor(Date.UTC(2037, 0, 1) / 1000 / w.window), 'one bucket for years: the day is in the key');
  assert.equal(w.retryAfter, (8 * 60 + 30) * 60, '12:00 UTC = 15:30 Tehran → 8h30 to midnight');
  assert.equal(tehranDayWindow('ai:u:abc', 86400, at(20, 29, 3) + 59000).retryAfter, 1);
  assert.equal(tehranDayWindow('ai:u:abc', 86400, Date.UTC(2026, 11, 31, 21, 0)).key, 'ai:u:abc:d2027-01-01', 'year rollover');
});

test('U2 other windows are untouched (rate limits, OTP, exams)', () => {
  assert.equal(tehranDayWindow('learn:q:abc', 600, Date.now()), null);
  assert.equal(tehranDayWindow('learn:exam:abc', 86400, Date.now()), null);
  assert.equal(tehranDayWindow('ip:otpver:x', 86400, Date.now()), null);
  assert.equal(tehranDayWindow('ai:u:abc', 3600, Date.now()), null);
});
