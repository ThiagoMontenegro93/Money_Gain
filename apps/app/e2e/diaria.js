// Empréstimo na diária com margem fixa: 1000 com 30% em 10 diárias de 130 (começando no dia seguinte)
// e por valor fixo (1000 em 4 × 500, margem calculada). O dono configura o padrão em Configurações > Empréstimos.
const { chromium } = require('playwright');
const BASE = 'http://localhost:3000', API = BASE + '/api', OUT = process.argv[2];
const step = (m) => console.log('✓ ' + m);
const cpfGen = () => { const d = String(Date.now()).slice(-9).split('').map(Number); const c = (l) => { let s = 0; for (let i = 0; i < l; i++) s += d[i] * (l + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; }; d.push(c(9)); d.push(c(10)); return d.join(''); };
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const br = (iso) => iso.split('-').reverse().join('/');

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
  const original = await api(owner, 'GET', '/loans/settings');

  // ---------- Dono configura o modo diária (computador) ----------
  const d = await newPage({ width: 1366, height: 900 });
  await login(d, 'thiago@lendcontrol.app');
  await d.goto(`${BASE}/settings?tab=emprestimos`);
  await tid(d, 'flat-defaults').waitFor();
  await tid(d, 'def-flat-method-DAILY').click();
  await fill(d, 'def-flat-margin', '30');
  await fill(d, 'def-flat-count', '10');
  await tid(d, 'flat-defaults').scrollIntoViewIfNeeded();
  await d.screenshot({ path: `${OUT}/diaria-01-configuracoes.png` });
  await tid(d, 'def-save').click();
  await d.waitForTimeout(800);
  const saved = await api(owner, 'GET', '/loans/settings');
  if (saved.flat.marginPercent !== 30 || saved.flat.installmentsCount !== 10 || saved.flat.method !== 'DAILY') throw new Error('padrão não salvou: ' + JSON.stringify(saved.flat));
  step('Configurações > Empréstimos: padrão da diária salvo (30% em 10 diárias)');

  // ---------- Dados ----------
  const marker = Date.now().toString().slice(-5);
  const client = await api(carlos, 'POST', '/clients', { form: {
    fullName: `Joana Diária ${marker}`, cpf: cpfGen(), birthDate: '1988-03-03', whatsapp: '(21) 99777-1122',
    cep: '20745-000', street: 'Rua D', number: '4', district: 'Centro', city: 'Rio de Janeiro', state: 'RJ',
    pixKey: 'joana@email.com', pixType: 'EMAIL', emergencyName: 'Ana', emergencyRelation: 'IRMAO', emergencyPhone1: '(21) 97777-3333',
    hasGuarantor: false, lgpdConsent: true,
  } });
  const me = await api(carlos, 'GET', '/auth/me');
  await api(owner, 'POST', '/transfers', { type: 'REPASSE_CAPITAL', toUserId: me.id, valueCents: 300000, notes: 'e2e diária' });
  const today = new Date();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);

  // ---------- Funcionário no celular: 1000 com 30% em 10 diárias ----------
  const m = await newPage({ width: 390, height: 844 });
  await login(m, 'carlos@lendcontrol.app');
  const createFlat = async (fillTerms, shot) => {
    await m.goto(`${BASE}/loans/new?clientId=${client.id}`);
    await m.waitForFunction(() => document.body.innerText.includes('Joana Diária'));
    await tid(m, 'step1-next').click();
    await fill(m, 'principal', '100000');
    await tid(m, 'type-FLAT').click();
    await tid(m, 'flat-options').waitFor();
    await fillTerms();
    await fill(m, 'release', br(isoLocal(today)));
    await tid(m, 'flat-notice').scrollIntoViewIfNeeded();
    await m.screenshot({ path: `${OUT}/${shot}-condicoes.png` });
    await tid(m, 'step2-next').click();
    await tid(m, 'flat-summary').waitFor({ timeout: 15000 });
    const summary = await tid(m, 'flat-summary').innerText();
    await m.screenshot({ path: `${OUT}/${shot}-revisao.png`, fullPage: true });
    await tid(m, 'create-loan').click();
    if (await tid(m, 'risk-confirm').isVisible().catch(() => false)) await tid(m, 'risk-confirm').click();
    await m.waitForURL(/\/loans\/(?!new)[^/]+$/, { timeout: 15000 });
    return { summary, id: m.url().split('/').pop() };
  };

  const a = await createFlat(async () => {
    // o padrão do dono já vem preenchido
    const rate = await tid(m, 'rate').locator('input').first().inputValue().catch(() => tid(m, 'rate').inputValue());
    if (rate !== '30') throw new Error('margem padrão não veio: ' + rate);
  }, 'diaria-02');
  if (!a.summary.includes('Margem 30% · 10× R$ 130,00')) throw new Error('resumo inesperado: ' + a.summary);
  const la = await api(owner, 'GET', `/loans/${a.id}`);
  if (la.schedule !== 'FLAT' || la.installments.length !== 10 || la.installments.some((i) => i.originalCents !== 13000)) throw new Error('parcelas erradas: ' + JSON.stringify(la.installments.map((i) => i.originalCents)));
  if (la.installments[0].dueDate.slice(0, 10) !== isoLocal(tomorrow)) throw new Error('1ª diária deveria ser amanhã: ' + la.installments[0].dueDate);
  if (la.installments[0].interestCents !== 3000) throw new Error('lucro por diária deveria ser 30: ' + la.installments[0].interestCents);
  await tid(m, 'flat-detail').waitFor();
  await m.screenshot({ path: `${OUT}/diaria-04-detalhe.png`, fullPage: true });
  step(`R$ 1.000 com 30%: 10 diárias de R$ 130 (R$ 30 de lucro cada), a 1ª em ${br(isoLocal(tomorrow))}`);

  // ---------- 1000 em 4 × 500 semanais (margem calculada) ----------
  const b = await createFlat(async () => {
    await tid(m, 'flat-by-VALUE').click();
    await tid(m, 'method-WEEKLY').click();
    await fill(m, 'flat-value', '50000');
    await fill(m, 'count', '4');
  }, 'diaria-05');
  if (!b.summary.includes('Margem 100% · 4× R$ 500,00')) throw new Error('resumo inesperado: ' + b.summary);
  const lb = await api(owner, 'GET', `/loans/${b.id}`);
  if (lb.ratePercent !== 100 || lb.installments.length !== 4 || lb.allowAmortization) throw new Error('empréstimo por valor errado: ' + JSON.stringify({ rate: lb.ratePercent, n: lb.installments.length }));
  step('R$ 1.000 em 4 × R$ 500: margem equivalente de 100% calculada e sem amortização');

  await api(owner, 'PUT', '/loans/settings', original);
  if (errors.length) throw new Error('erros na tela: ' + errors.join(' | '));
  await browser.close();
  step('Diária com margem fixa OK');
})().catch((e) => { console.error(e); process.exit(1); });
