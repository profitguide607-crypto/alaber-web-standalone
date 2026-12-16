#!/usr/bin/env node
// فحص قراءة/كتابة الأجهزة الطرفية — بوابة إلزامية قبل إعلان نجاح النشر
// usage: node scripts/verify-device-rw.mjs https://api.example.com [origin]
const base = process.argv[2];
if (!base) { console.error('usage: verify-device-rw.mjs <API_URL> [web-origin]'); process.exit(2); }
const origin = process.argv[3] || 'https://app.example.com';
const stamp = Date.now();
const email = `rw-check-${stamp}@example.test`;
const H = { 'Content-Type': 'application/json', Origin: origin };
let pass = 0, fail = 0;
async function step(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  ok ? pass++ : fail++;
}
(async () => {
  // 1) health
  const h = await fetch(`${base}/v1/health`);
  await step('GET /v1/health (قراءة عامة)', h.status === 200, `HTTP ${h.status}`);
  // 2) CORS preflight from device origin
  const c = await fetch(`${base}/v1/health`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  const allow = c.headers.get('access-control-allow-origin');
  await step('CORS يسمح بأصل الجهاز الطرفي', allow === origin || allow === '*', `allow-origin=${allow}`);
  // 3) register = WRITE from device
  const r = await fetch(`${base}/v1/auth/register`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: 'RwCheck207!A', displayName: 'RW Check' }) });
  const body = await r.json().catch(() => ({}));
  const token = body.accessToken || body.token;
  await step('POST /v1/auth/register (كتابة فعلية من جهاز)', r.status === 201 || r.status === 200, `HTTP ${r.status}`);
  // 4) authorized read with JWT
  if (token) {
    const q = await fetch(`${base}/v1/companies`, { headers: { Authorization: `Bearer ${token}`, Origin: origin } });
    await step('GET /v1/companies (قراءة مصرح بها بـJWT)', [200].includes(q.status), `HTTP ${q.status}`);
  } else {
    await step('GET /v1/companies (قراءة مصرح بها بـJWT)', false, 'no token from register');
  }
  console.log(`SUMMARY: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
