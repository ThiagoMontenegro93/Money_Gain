// Modo teste no aparelho: o app roda sem servidor, com os dados guardados só no próprio aparelho.
// Liga o modo, entra com o dono de teste, confere os exemplos (inclui parcela fixa acordada e atraso),
// cria uma parcela fixa acordada pelo wizard, lança e aprova recibos e confere que nada foi para a API.
const { chromium } = require('playwright');
const BASE = 'http://localhost:3000', OUT = process.argv[2];
const step = (m) => console.log('✓ ' + m);
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const br = (iso) => iso.split('-').reverse().join('/');
const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoLocal(d); };

(async () => {
  const browser = await chromium.launch();
  const tid = (p, id) => p.locator(`[data-testid="${id}"]`).first();
  const fill = async (p, id, v) => { const l = tid(p, id); const tag = await l.evaluate((e) => e.tagName); if (tag === 'INPUT' || tag === 'TEXTAREA') await l.fill(v); else await l.locator('input,textarea').first().fill(v); };
  const errors = [];
  const apiCalls = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const m = await ctx.newPage();
  m.on('pageerror', (e) => errors.push(String(e)));
  m.on('request', (r) => { if (r.url().includes('/api/')) apiCalls.push(r.method() + ' ' + r.url()); });
  const table = (name) => m.evaluate((k) => JSON.parse(localStorage.getItem('lc.local.' + k) || '[]'), name);

  // ---------- Liga o modo teste (no celular é o botão "Usar só neste celular") ----------
  await m.goto(BASE + '/login');
  await m.evaluate(() => { localStorage.clear(); localStorage.setItem('lc.server.url', 'local://aparelho'); });
  await m.reload();
  await tid(m, 'local-notice').waitFor();
  const notice = await tid(m, 'local-notice').innerText();
  if (!notice.includes('dados só neste celular') || !notice.includes('dono@teste.app')) throw new Error('aviso inesperado: ' + notice);
  await m.screenshot({ path: `${OUT}/teste-01-login.png` });
  step('Login mostra o aviso: dados só neste celular + acesso do dono de teste');

  await fill(m, 'login-email', 'dono@teste.app');
  await fill(m, 'login-password', '12345678');
  await tid(m, 'login-submit').click();
  await m.waitForURL((u) => !u.pathname.includes('login'));
  await tid(m, 'local-bar').waitFor();
  await m.waitForTimeout(1500);
  await m.screenshot({ path: `${OUT}/teste-02-painel.png` });
  step('Entrou com o dono de teste; faixa "Modo teste" no topo');

  // ---------- Exemplos ----------
  const clients = await table('clients');
  const loans = await table('loans');
  const byName = (n) => clients.find((c) => c.form.fullName.startsWith(n));
  if (clients.length !== 4 || loans.length !== 4) throw new Error(`exemplos: ${clients.length} clientes, ${loans.length} empréstimos`);
  const agreed = loans.find((l) => l.schedule === 'AGREED');
  if (!agreed || agreed.clientId !== byName('Ana').id || agreed.ratePercent !== 50) throw new Error('exemplo de parcela acordada errado');
  await m.goto(BASE + '/clients');
  await m.waitForFunction(() => document.body.innerText.includes('Ana Souza (exemplo)'));
  await m.screenshot({ path: `${OUT}/teste-03-clientes.png` });
  await m.goto(`${BASE}/loans/${agreed.id}`);
  await tid(m, 'agreed-detail').waitFor();
  await m.screenshot({ path: `${OUT}/teste-04-acordada.png`, fullPage: true });
  const late = loans.find((l) => l.clientId === byName('Bruno').id);
  await m.goto(`${BASE}/loans/${late.id}`);
  await tid(m, 'installment-timeline').waitFor();
  await m.waitForFunction(() => /atras/i.test(document.body.innerText));
  step('Exemplos: 4 clientes; parcela fixa acordada (5 × R$ 300, lucro 50%) e empréstimo com parcela em atraso');

  // ---------- Aprova o recibo de exemplo do funcionário ----------
  const pend = (await table('payments')).filter((p) => p.status === 'AGUARDANDO_APROVACAO');
  if (pend.length !== 1) throw new Error('recibo de exemplo não está pendente');
  await m.goto(BASE + '/approvals');
  await tid(m, `approve-${pend[0].id}`).click();
  await fill(m, 'prompt-password', '12345678');
  await tid(m, 'prompt-confirm').click();
  await m.waitForFunction((id) => JSON.parse(localStorage.getItem('lc.local.payments') || '[]').some((p) => p.id === id && p.status === 'APROVADO'), pend[0].id, { timeout: 10000 });
  step('Dono aprovou com senha o recibo do funcionário');

  // ---------- Nova parcela fixa acordada pelo wizard ----------
  const diego = byName('Diego');
  const today = isoLocal(new Date());
  const dates = [plus(10), plus(25), plus(40), plus(55), plus(70)];
  await m.goto(`${BASE}/loans/new?clientId=${diego.id}`);
  await m.waitForFunction(() => document.body.innerText.includes('Diego Rocha'));
  await tid(m, 'step1-next').click();
  await fill(m, 'principal', '100000');
  await tid(m, 'type-AGREED').click();
  await tid(m, 'agreed-dates').waitFor();
  await fill(m, 'agreed-value', '35000');
  await fill(m, 'count', '5');
  await fill(m, 'release', br(today));
  await fill(m, 'agreed-first', br(dates[0]));
  for (let k = 1; k < 5; k++) await fill(m, `agreed-date-${k + 1}`, br(dates[k]));
  const an = await tid(m, 'agreed-notice').innerText();
  if (!an.includes('R$ 1.750,00') || !an.includes('Lucro de R$ 750,00')) throw new Error('aviso: ' + an);
  await tid(m, 'step2-next').click();
  await tid(m, 'agreed-summary').waitFor({ timeout: 15000 });
  await tid(m, 'create-loan').click();
  if (await tid(m, 'risk-confirm').isVisible().catch(() => false)) await tid(m, 'risk-confirm').click();
  await m.waitForURL(/\/loans\/(?!new)[^/]+$/, { timeout: 15000 });
  const newId = m.url().split('/').pop();
  const created = (await table('loans')).find((l) => l.id === newId);
  if (!created || created.schedule !== 'AGREED' || JSON.stringify(created.installments.map((i) => i.dueDate)) !== JSON.stringify(dates)) throw new Error('parcela acordada criada errada');
  await tid(m, 'agreed-detail').waitFor();
  await m.screenshot({ path: `${OUT}/teste-05-nova-acordada.png`, fullPage: true });
  step('Criou 1.000 em 5 × R$ 350 com as datas combinadas, gravado no aparelho');

  // ---------- Recibo da 1ª parcela + aprovação ----------
  await tid(m, 'launch-receipt').click();
  await tid(m, 'receipt-modal').waitFor();
  await tid(m, 'receipt-submit').click();
  await m.waitForFunction((id) => JSON.parse(localStorage.getItem('lc.local.payments') || '[]').some((p) => p.loanId === id && p.status === 'AGUARDANDO_APROVACAO'), newId, { timeout: 10000 });
  const p2 = (await table('payments')).find((p) => p.loanId === newId);
  await m.goto(BASE + '/approvals');
  await tid(m, `approve-${p2.id}`).click();
  await fill(m, 'prompt-password', '12345678');
  await tid(m, 'prompt-confirm').click();
  await m.waitForFunction((id) => JSON.parse(localStorage.getItem('lc.local.loans') || '[]').find((l) => l.id === id)?.installments[0].status === 'PAGA', newId, { timeout: 10000 });
  step('Recibo da 1ª parcela lançado e aprovado: parcela 1 paga');

  // ---------- Continua tudo depois de fechar e abrir ----------
  await m.goto(BASE + '/');
  await m.reload();
  await tid(m, 'local-bar').waitFor();
  await m.waitForTimeout(1500);
  await m.screenshot({ path: `${OUT}/teste-06-painel-depois.png` });
  if ((await table('loans')).length !== 5) throw new Error('dados não persistiram');
  step('Depois de recarregar: sessão e dados continuam no aparelho');

  if (apiCalls.length) throw new Error('chamou a API no modo teste: ' + apiCalls.slice(0, 5).join(' | '));
  if (errors.length) throw new Error('erros na tela: ' + errors.join(' | '));
  await browser.close();
  step('Modo teste OK (nenhuma chamada ao servidor)');
})().catch((e) => { console.error(e); process.exit(1); });
