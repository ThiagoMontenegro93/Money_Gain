// Cobrança com um toque: na ficha do cliente e no empréstimo, cada modelo abre o WhatsApp do cliente
// com a mensagem pronta (também sem internet). O dono cria um modelo novo em Configurações > Templates.
const { chromium } = require('playwright');
const BASE = 'http://localhost:3000', API = BASE + '/api', OUT = process.argv[2];
const step = (m) => console.log('✓ ' + m);
const cpfGen = () => { const d = String(Date.now()).slice(-9).split('').map(Number); const c = (l) => { let s = 0; for (let i = 0; i < l; i++) s += d[i] * (l + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; }; d.push(c(9)); d.push(c(10)); return d.join(''); };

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
  const newCtx = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
    await ctx.route(/https:\/\/(wa\.me|api\.whatsapp\.com)\/.*/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>WhatsApp</h1>' }));
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
    return { ctx, p };
  };
  /** Toca no modelo e devolve o texto que foi para o WhatsApp (aba nova com wa.me). */
  const tap = async (ctx, p, id) => {
    const [popup] = await Promise.all([ctx.waitForEvent('page'), tid(p, id).click()]);
    await popup.waitForURL(/wa\.me/, { timeout: 15000 });
    const u = new URL(popup.url());
    await popup.close();
    return { phone: u.pathname, text: u.searchParams.get('text') };
  };

  await api(owner, 'PUT', '/messaging/quick-templates', { templates: null });
  const marker = Date.now().toString().slice(-5);
  const client = await api(carlos, 'POST', '/clients', { form: {
    fullName: `Rita Toque ${marker}`, cpf: cpfGen(), birthDate: '1985-05-05', whatsapp: '(21) 99888-7766',
    cep: '20745-000', street: 'Rua C', number: '3', district: 'Centro', city: 'Rio de Janeiro', state: 'RJ',
    pixKey: 'rita@email.com', pixType: 'EMAIL', emergencyName: 'Paulo', emergencyRelation: 'IRMAO', emergencyPhone1: '(21) 97777-2222',
    hasGuarantor: false, lgpdConsent: true,
  } });
  const me = await api(carlos, 'GET', '/auth/me');
  await api(owner, 'POST', '/transfers', { type: 'REPASSE_CAPITAL', toUserId: me.id, valueCents: 200000, notes: 'e2e cobrança rápida' });
  const d = new Date(); d.setMonth(d.getMonth() - 1); d.setDate(d.getDate() - 4);
  const loan = await api(carlos, 'POST', '/loans', { clientId: client.id, type: 'INTEREST_ONLY', method: 'MONTHLY', principalCents: 80000, ratePercent: 10, multaDiaPercent: 1, releaseDate: d.toISOString().slice(0, 10), riskAcknowledged: true });
  step(`Dados: ${client.fullName} com parcela atrasada no empréstimo #${loan.code}`);

  // ---------- Celular do funcionário ----------
  const { ctx: mctx, p: m } = await newCtx({ width: 390, height: 844 });
  await login(m, 'carlos@lendcontrol.app');
  await m.goto(`${BASE}/clients/${client.id}`);
  await tid(m, 'client-band').waitFor();
  await tid(m, 'tab-2').click();
  await tid(m, 'quick-wa-atrasada').waitFor();
  await tid(m, 'quick-wa').scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${OUT}/toque-01-ficha-celular.png` });
  const r1 = await tap(mctx, m, 'quick-wa-atrasada');
  if (r1.phone !== '/5521998887766') throw new Error('telefone errado: ' + r1.phone);
  if (!/^Olá Rita\. A parcela que venceu em \d{2}\/\d{2}\/\d{4} ainda está em aberto, com \d+ dia\(s\) de atraso\. Valor atualizado hoje: R\$/.test(r1.text)) throw new Error('mensagem inesperada: ' + r1.text);
  step(`Um toque em "Parcela atrasada" abriu o WhatsApp da cliente: "${r1.text.slice(0, 70)}..."`);

  await m.goto(`${BASE}/loans/${loan.id}`);
  await tid(m, 'loan-quick-wa').waitFor();
  await m.screenshot({ path: `${OUT}/toque-02-emprestimo-celular.png` });
  const r2 = await tap(mctx, m, 'quick-wa-acordo');
  if (!/O total em aberto hoje é R\$ [\d.]+,\d{2}/.test(r2.text)) throw new Error('acordo sem total: ' + r2.text);
  step('No empréstimo, "Propor acordo" abriu com o total em aberto');

  // sem internet: a mensagem é montada no aparelho
  await m.waitForTimeout(500);
  await mctx.setOffline(true);
  const r3 = await tap(mctx, m, 'quick-wa-lembrete');
  if (!/^Olá Rita, tudo bem\? Passando para lembrar que sua parcela de R\$ [\d.]+,\d{2} vence em \d{2}\/\d{2}\/\d{4}\./.test(r3.text)) throw new Error('mensagem offline inesperada: ' + r3.text);
  await mctx.setOffline(false);
  step('Sem internet o toque também funciona (mensagem montada no aparelho)');

  // ---------- Dono cria um modelo novo no computador ----------
  const { ctx: dctx, p: dsk } = await newCtx({ width: 1440, height: 900 });
  await login(dsk, 'thiago@lendcontrol.app');
  await dsk.goto(`${BASE}/settings?tab=templates`);
  await tid(dsk, 'quick-templates').waitFor();
  await tid(dsk, 'qt-add').click();
  const n = await dsk.locator('[data-testid^="qt-item-"]').count();
  await fill(dsk, `qt-label-${n - 1}`, '🏠 Aviso de visita');
  await fill(dsk, `qt-text-${n - 1}`, 'Oi {nome}, amanhã passo aí para conversarmos sobre a parcela de {valor_atualizado}. Pode ser?');
  await tid(dsk, 'qt-save').click();
  await dsk.getByText('Modelos de cobrança salvos').first().waitFor();
  await tid(dsk, 'quick-templates').screenshot({ path: `${OUT}/toque-03-modelos-config.png` });
  step('Dono criou o modelo "Aviso de visita" em Configurações > Templates');

  await dsk.goto(`${BASE}/clients/${client.id}`);
  await tid(dsk, 'tab-2').click();
  await dsk.getByText('🏠 Aviso de visita').first().waitFor();
  const visit = await dsk.locator('[data-testid^="quick-wa-modelo-"]').first();
  const [popup] = await Promise.all([dctx.waitForEvent('page'), visit.click()]);
  await popup.waitForURL(/wa\.me/);
  const t4 = new URL(popup.url()).searchParams.get('text');
  if (!/^Oi Rita, amanhã passo aí para conversarmos sobre a parcela de R\$/.test(t4)) throw new Error('modelo novo errado: ' + t4);
  await popup.close();
  await tid(dsk, 'quick-wa').scrollIntoViewIfNeeded();
  await dsk.screenshot({ path: `${OUT}/toque-04-ficha-computador.png` });
  step('O modelo novo já aparece como botão e abre o WhatsApp com a mensagem dele');

  const att = (await api(owner, 'GET', `/clients/${client.id}`)).collectionAttempts.filter((a) => a.type === 'WHATSAPP');
  if (att.length < 3) throw new Error('cobranças registradas: ' + att.length);
  step(`Cada toque ficou registrado no histórico de cobrança (${att.length})`);

  await api(owner, 'PUT', '/messaging/quick-templates', { templates: null });
  await browser.close();
  if (errors.length) { console.log('ERROS:', errors); process.exit(1); }
  console.log('\nCOBRANÇA RÁPIDA OK');
})().catch((e) => { console.error('✗ ' + e.message); process.exit(1); });
