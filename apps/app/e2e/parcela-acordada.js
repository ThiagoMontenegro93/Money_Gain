// Parcela fixa acordada: empresta R$ 1.000 e combina 5 × R$ 300 em datas escolhidas (sem taxa).
// O sistema mostra total a receber (R$ 1.500) e lucro (R$ 500), gera o cronograma com as datas digitadas
// e trata atraso/multa como nas outras parcelas.
const { chromium } = require('playwright');
const BASE = 'http://localhost:3000', API = BASE + '/api', OUT = process.argv[2];
const step = (m) => console.log('✓ ' + m);
const cpfGen = () => { const d = String(Date.now()).slice(-9).split('').map(Number); const c = (l) => { let s = 0; for (let i = 0; i < l; i++) s += d[i] * (l + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; }; d.push(c(9)); d.push(c(10)); return d.join(''); };
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const br = (iso) => iso.split('-').reverse().join('/');
const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoLocal(d); };

(async () => {
  const browser = await chromium.launch();
  const tid = (p, id) => p.locator(`[data-testid="${id}"]`).first();
  const fill = async (p, id, v) => { const l = tid(p, id); const tag = await l.evaluate((e) => e.tagName); if (tag === 'INPUT' || tag === 'TEXTAREA') await l.fill(v); else await l.locator('input,textarea').first().fill(v); };
  const apiLogin = async (email) => (await fetch(API + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'Lend@2026' }) }).then((r) => r.json())).accessToken;
  const owner = { authorization: 'Bearer ' + (await apiLogin('thiago@lendcontrol.app')), 'content-type': 'application/json' };
  const carlos = { authorization: 'Bearer ' + (await apiLogin('carlos@lendcontrol.app')), 'content-type': 'application/json' };
  const api = async (h, method, path, body) => {
    const r = await fetch(API + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await r.json();
    if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status}: ${JSON.stringify(b)}`);
    return b;
  };
  const errors = [];
  const login = async (p, email) => { await p.goto(BASE + '/login'); await fill(p, 'login-email', email); await fill(p, 'login-password', 'Lend@2026'); await tid(p, 'login-submit').click(); await p.waitForURL((u) => !u.pathname.includes('login')); };
  const newPage = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return p;
  };

  // ---------- Dados ----------
  const marker = Date.now().toString().slice(-5);
  const client = await api(carlos, 'POST', '/clients', { form: {
    fullName: `Marcos Acordo ${marker}`, cpf: cpfGen(), birthDate: '1985-05-05', whatsapp: '(21) 99666-2233',
    cep: '20745-000', street: 'Rua A', number: '10', district: 'Centro', city: 'Rio de Janeiro', state: 'RJ',
    pixKey: 'marcos@email.com', pixType: 'EMAIL', emergencyName: 'Lia', emergencyRelation: 'IRMAO', emergencyPhone1: '(21) 97777-4444',
    hasGuarantor: false, lgpdConsent: true,
  } });
  const me = await api(carlos, 'GET', '/auth/me');
  await api(owner, 'POST', '/transfers', { type: 'REPASSE_CAPITAL', toUserId: me.id, valueCents: 300000, notes: 'e2e parcela acordada' });

  const today = isoLocal(new Date());
  const dates = [plus(11), plus(26), plus(41), plus(56), plus(87)];

  // ---------- Dono no computador: 1000 em 5 × 300, datas combinadas ----------
  const d = await newPage({ width: 1366, height: 900 });
  await login(d, 'thiago@lendcontrol.app');
  await d.goto(`${BASE}/loans/new?clientId=${client.id}`);
  await d.waitForFunction(() => document.body.innerText.includes('Marcos Acordo'));
  await tid(d, 'step1-next').click();
  await fill(d, 'principal', '100000');
  await tid(d, 'type-AGREED').click();
  await tid(d, 'agreed-dates').waitFor();
  await fill(d, 'agreed-value', '30000');
  await fill(d, 'count', '5');
  await fill(d, 'release', br(today));
  await fill(d, 'agreed-first', br(dates[0]));
  // ajusta cada data como combinado com o cliente
  for (let k = 1; k < 5; k++) await fill(d, `agreed-date-${k + 1}`, br(dates[k]));
  const notice = await tid(d, 'agreed-notice').innerText();
  if (!notice.includes('5× R$ 300,00 = R$ 1.500,00') || !notice.includes('Lucro de R$ 500,00 (50%')) throw new Error('aviso inesperado: ' + notice);
  await tid(d, 'agreed-dates').scrollIntoViewIfNeeded();
  await d.screenshot({ path: `${OUT}/acordada-01-condicoes.png`, fullPage: true });
  step('Condições: R$ 1.000 em 5 × R$ 300 = R$ 1.500 a receber, lucro R$ 500 (50%)');

  await tid(d, 'step2-next').click();
  await tid(d, 'agreed-summary').waitFor({ timeout: 15000 });
  await d.screenshot({ path: `${OUT}/acordada-02-revisao.png`, fullPage: true });
  await tid(d, 'create-loan').click();
  if (await tid(d, 'risk-confirm').isVisible().catch(() => false)) await tid(d, 'risk-confirm').click();
  await d.waitForURL(/\/loans\/(?!new)[^/]+$/, { timeout: 15000 });
  const id = d.url().split('/').pop();
  const l = await api(owner, 'GET', `/loans/${id}`);
  if (l.schedule !== 'AGREED' || l.ratePercent !== 50 || l.allowAmortization) throw new Error('empréstimo errado: ' + JSON.stringify({ s: l.schedule, r: l.ratePercent }));
  const got = l.installments.map((i) => i.dueDate.slice(0, 10));
  if (JSON.stringify(got) !== JSON.stringify(dates)) throw new Error('datas erradas: ' + got.join(','));
  if (l.installments.some((i) => i.originalCents !== 30000 || i.interestCents !== 10000)) throw new Error('parcelas erradas');
  await tid(d, 'agreed-detail').waitFor();
  await d.screenshot({ path: `${OUT}/acordada-03-detalhe.png`, fullPage: true });
  step('Criado com as 5 datas combinadas, R$ 100 de lucro em cada parcela, sem amortização');

  // ---------- Atraso: acordo antigo com a 1ª parcela vencida há 10 dias ----------
  const late = await api(carlos, 'POST', '/loans', { clientId: client.id, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 35000, installmentsCount: 5, releaseDate: plus(-30), dueDates: [plus(-10), plus(20), plus(50), plus(80), plus(110)], allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true });
  const lateDetail = await api(owner, 'GET', `/loans/${late.id}`);
  const first = lateDetail.installments[0];
  if (first.diasAtraso !== 10 || first.updatedCents !== 38500) throw new Error('atraso inesperado: ' + JSON.stringify({ dias: first.diasAtraso, v: first.updatedCents }));
  step('Atraso: parcela de R$ 350 vencida há 10 dias com multa de 1% ao dia = R$ 385');

  // ---------- Funcionário no celular ----------
  const m = await newPage({ width: 390, height: 844 });
  await login(m, 'carlos@lendcontrol.app');
  await m.goto(`${BASE}/loans/new?clientId=${client.id}`);
  await m.waitForFunction(() => document.body.innerText.includes('Marcos Acordo'));
  await tid(m, 'step1-next').click();
  await fill(m, 'principal', '100000');
  await tid(m, 'type-AGREED').click();
  await fill(m, 'agreed-value', '35000');
  await fill(m, 'count', '5');
  await fill(m, 'release', br(today));
  await tid(m, 'agreed-notice').scrollIntoViewIfNeeded();
  const mn = await tid(m, 'agreed-notice').innerText();
  if (!mn.includes('R$ 1.750,00') || !mn.includes('Lucro de R$ 750,00 (75%')) throw new Error('aviso celular: ' + mn);
  await m.screenshot({ path: `${OUT}/acordada-04-celular.png`, fullPage: true });
  await m.goto(`${BASE}/loans/${late.id}`);
  await tid(m, 'agreed-detail').waitFor();
  await tid(m, 'installment-timeline').scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${OUT}/acordada-05-celular-atraso.png` });
  step('Celular: 5 × R$ 350 = R$ 1.750 (lucro R$ 750) e acordo com parcela em atraso');

  if (errors.length) throw new Error('erros na tela: ' + errors.join(' | '));
  await browser.close();
  step('Parcela fixa acordada OK');
})().catch((e) => { console.error(e); process.exit(1); });
