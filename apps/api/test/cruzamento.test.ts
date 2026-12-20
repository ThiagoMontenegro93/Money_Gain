/**
 * Cruzamento de informações ponta a ponta: o mesmo dinheiro tem que aparecer igual em todo lugar.
 * Para cada operação (liberar, pagar, recusar, quitar, atrasar) confere empréstimo, parcelas, pagamento,
 * razão de caixa, carteira do funcionário, ficha e lista de clientes, painel e métricas — pelos deltas,
 * para não depender do estado que outros testes deixam no banco. No fim, uma varredura geral confere
 * que os totais do painel, das métricas e das fichas batem com a soma dos empréstimos.
 *   API_URL=http://localhost:3000/api pnpm --filter @lendcontrol/api test
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayISO } from '@lendcontrol/core';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const PASS = 'Lend@2026';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (token: string, method: string, path: string, body?: unknown) => {
  const r = await call(token, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

function cpf(seed: number) {
  const d = String(100000000 + ((seed * 7919 + Date.now()) % 899999999)).slice(0, 9).split('').map(Number);
  const calc = (l: number) => { let s = 0; for (let i = 0; i < l; i++) s += d[i] * (l + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  d.push(calc(9)); d.push(calc(10));
  return d.join('');
}
const form = (name: string) => ({
  fullName: name, cpf: cpf(Math.random() * 1e6), birthDate: '1988-07-02', whatsapp: '(21) 99555-1234',
  cep: '20745-000', street: 'Rua do Cruzamento', number: '42', district: 'Centro', city: 'Rio de Janeiro', state: 'RJ',
  pixKey: 'cruzamento@email.com', pixType: 'EMAIL', emergencyName: 'Rosa', emergencyRelation: 'MAE', emergencyPhone1: '(21) 97777-1111',
  hasGuarantor: false, lgpdConsent: true,
});

const today = todayISO();
let owner: string, carlos: string, carlosId: string, clientId: string;
const loans: Record<'juros' | 'price' | 'diaria' | 'acordada', Json> = {} as never;

async function proof(token: string) {
  const fd = new FormData();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000050001', 'hex');
  fd.append('file', new Blob([png], { type: 'image/png' }), 'pix.png');
  const r = await fetch(`${API}/files`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: fd });
  expect(r.status).toBe(201);
  return (await r.json()).id as string;
}

/** Foto de todos os números que precisam andar juntos. */
async function snap() {
  const [dash, met, wallets, carlosDash, carlosMet] = await Promise.all([
    ok(owner, 'GET', '/dashboard'),
    ok(owner, 'GET', '/dashboard/metrics'),
    ok(owner, 'GET', '/wallets'),
    ok(carlos, 'GET', '/dashboard'),
    ok(carlos, 'GET', '/dashboard/metrics'),
  ]);
  const w = wallets.find((x: Json) => x.id === carlosId).wallet;
  return { dash, met, w, carlosDash, carlosMet };
}
type Snap = Awaited<ReturnType<typeof snap>>;
const delta = (a: Snap, b: Snap) => ({
  dashEmprestado: b.dash.totalEmprestadoCents - a.dash.totalEmprestadoCents,
  dashAReceber: b.dash.totalAReceberCents - a.dash.totalAReceberCents,
  dashAtivos: b.dash.activeLoans - a.dash.activeLoans,
  dashJurosMes: b.dash.jurosRecebidosMesCents - a.dash.jurosRecebidosMesCents,
  dashRepasse: b.dash.repassePendenteCents - a.dash.repassePendenteCents,
  dashComissao: b.dash.comissaoAPagarCents - a.dash.comissaoAPagarCents,
  naRua: b.met.resumo.capitalNaRuaCents - a.met.resumo.capitalNaRuaCents,
  emprestadoTotal: b.met.resumo.emprestadoTotalCents - a.met.resumo.emprestadoTotalCents,
  recebidoTotal: b.met.resumo.recebidoTotalCents - a.met.resumo.recebidoTotalCents,
  recebidoMes: b.met.resumo.recebidoMesCents - a.met.resumo.recebidoMesCents,
  lucroBruto: b.met.resumo.lucroBrutoCents - a.met.resumo.lucroBrutoCents,
  comissao: b.met.resumo.comissaoCents - a.met.resumo.comissaoCents,
  metAtivos: b.met.indicadores.emprestimosAtivos - a.met.indicadores.emprestimosAtivos,
  disponivel: b.w.capitalDisponivelCents - a.w.capitalDisponivelCents,
  naRuaFunc: b.w.capitalEmprestadoCents - a.w.capitalEmprestadoCents,
  recebidoFunc: b.w.recebidoClientesCents - a.w.recebidoClientesCents,
  repassar: b.w.paraRepassarCents - a.w.paraRepassarCents,
  comissaoFunc: b.w.comissaoAPagarCents - a.w.comissaoAPagarCents,
  carlosEmprestado: b.carlosDash.totalEmprestadoCents - a.carlosDash.totalEmprestadoCents,
  carlosNaRua: b.carlosMet.resumo.capitalNaRuaCents - a.carlosMet.resumo.capitalNaRuaCents,
});

/** Ficha, lista de clientes e lista de empréstimos têm que contar a mesma história. */
async function checkClient(expectActive: number) {
  const detail = await ok(owner, 'GET', `/clients/${clientId}`);
  const list = (await ok(owner, 'GET', `/clients?search=${encodeURIComponent(detail.fullName)}`)).items.find((x: Json) => x.id === clientId);
  const byLoans = await ok(owner, 'GET', `/loans?clientId=${clientId}`);
  // a ficha conta como em aberto os empréstimos ativos e os em perda (igual ao painel)
  const active = byLoans.filter((l: Json) => l.status === 'ATIVO' || l.status === 'PERDA');
  expect(active).toHaveLength(expectActive);
  for (const v of [detail, list]) {
    expect(v.activeLoans).toBe(expectActive);
    expect(v.emAbertoCents).toBe(sum(active.map((l: Json) => l.payoffCents)));
    expect(v.totalEmprestadoCents).toBe(sum(active.map((l: Json) => l.principalCents)));
    expect(v.overdueCount).toBe(sum(active.map((l: Json) => l.overdueCount)));
  }
  expect(detail.loans.map((l: Json) => l.id).sort()).toEqual(byLoans.map((l: Json) => l.id).sort());
  // a visão do funcionário responsável é a mesma do dono
  const asCarlos = await ok(carlos, 'GET', `/clients/${clientId}`);
  expect(asCarlos.emAbertoCents).toBe(detail.emAbertoCents);
  return detail;
}

/** Regras que todo empréstimo cumpre, em qualquer modalidade. */
async function checkLoan(id: string) {
  const l = await ok(owner, 'GET', `/loans/${id}`);
  const inst = l.installments.filter((i: Json) => !i.isProjection);
  for (const i of l.installments) {
    expect(i.principalCents, `parcela ${i.number} capital`).toBeGreaterThanOrEqual(0);
    expect(i.interestCents, `parcela ${i.number} lucro`).toBeGreaterThanOrEqual(0);
    expect(i.originalCents).toBe(i.principalCents + i.interestCents);
  }
  if (l.type === 'FIXED_INSTALLMENT') expect(sum(inst.map((i: Json) => i.principalCents))).toBe(l.principalCents);
  const pendingPrincipal = sum(inst.filter((i: Json) => i.status === 'PENDENTE').map((i: Json) => i.principalCents));
  if (l.type === 'FIXED_INSTALLMENT' && l.status === 'ATIVO') expect(l.saldoDevedorCents).toBe(pendingPrincipal);
  expect(l.payoffCents).toBe(l.quote?.payoff?.amountCents ?? 0);
  expect(l.overdueCount).toBe(l.installments.filter((i: Json) => i.status === 'PENDENTE' && i.dueDate < today).length);
  // o resumo da lista é o mesmo do detalhe
  const row = (await ok(owner, 'GET', `/loans?clientId=${l.clientId}`)).find((x: Json) => x.id === id);
  for (const k of ['saldoDevedorCents', 'payoffCents', 'status', 'overdueCount', 'nextValueCents', 'nextDueDate']) expect(row[k], k).toEqual(l[k]);
  return l;
}

beforeAll(async () => {
  owner = (await ok('', 'POST', '/auth/login', { email: 'thiago@lendcontrol.app', password: PASS })).accessToken;
  const c = await ok('', 'POST', '/auth/login', { email: 'carlos@lendcontrol.app', password: PASS });
  carlos = c.accessToken;
  carlosId = c.user.id;
  clientId = (await ok(carlos, 'POST', '/clients', { form: form(`Cruzamento ${Date.now()}`) })).id;
});

describe('cruzamento de informações', () => {
  it('liberar 4 modalidades: parcelas, razão, carteira, ficha, painel e métricas batem', async () => {
    const before = await snap();
    const base = { clientId, multaDiaPercent: 1, releaseDate: today, riskAcknowledged: true };
    loans.juros = await ok(carlos, 'POST', '/loans', { ...base, type: 'INTEREST_ONLY', method: 'MONTHLY', principalCents: 20000, ratePercent: 10 });
    loans.price = await ok(carlos, 'POST', '/loans', { ...base, type: 'FIXED_INSTALLMENT', method: 'MONTHLY', principalCents: 30000, ratePercent: 5, installmentsCount: 3 });
    // o caso de arredondamento que deixava lucro negativo na última parcela
    loans.diaria = await ok(carlos, 'POST', '/loans', { ...base, type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100100, ratePercent: 0, installmentCents: 33367, installmentsCount: 3 });
    loans.acordada = await ok(carlos, 'POST', '/loans', { ...base, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 40000, ratePercent: 0, installmentCents: 15000, installmentsCount: 3, dueDates: [addDays(today, 20), addDays(today, 50), addDays(today, 80)] });
    const all = Object.values(loans);
    const principal = sum(all.map((l) => l.principalCents));

    for (const l of all) {
      expect(l.status).toBe('ATIVO');
      expect(l.saldoDevedorCents).toBe(l.principalCents);
      await checkLoan(l.id);
    }
    expect(sum(loans.diaria.installments.map((i: Json) => i.originalCents))).toBe(3 * 33367);
    expect(sum(loans.acordada.installments.map((i: Json) => i.originalCents))).toBe(45000);

    // razão de caixa do funcionário: uma saída por empréstimo, no valor liberado
    const ledger = await ok(carlos, 'GET', '/ledger');
    for (const l of all) {
      const out = ledger.filter((e: Json) => e.loanId === l.id);
      expect(out.map((e: Json) => [e.type, e.amountCents])).toEqual([['SAIDA_EMPRESTIMO', -l.principalCents]]);
    }

    const after = await snap();
    const d = delta(before, after);
    expect(d.disponivel).toBe(-principal);
    expect(d.naRuaFunc).toBe(principal);
    expect(d.dashEmprestado).toBe(principal);
    expect(d.carlosEmprestado).toBe(principal);
    expect(d.naRua).toBe(principal);
    expect(d.carlosNaRua).toBe(principal);
    expect(d.emprestadoTotal).toBe(principal);
    expect(d.dashAtivos).toBe(4);
    expect(d.metAtivos).toBe(4);
    expect(d.dashAReceber).toBe(sum((await Promise.all(all.map((l) => ok(owner, 'GET', `/loans/${l.id}`)))).map((l: Json) => l.payoffCents)));
    for (const k of ['recebidoTotal', 'lucroBruto', 'recebidoFunc', 'repassar', 'comissaoFunc'] as const) expect(d[k], k).toBe(0);
    await checkClient(4);
  });

  it('pagamento aprovado: partes, parcela, razão, comissão, carteira, painel e métricas batem', async () => {
    const loan = await ok(owner, 'GET', `/loans/${loans.price.id}`);
    const value = loan.nextValueCents;
    const before = await snap();
    const p = await ok(carlos, 'POST', '/payments', { loanId: loan.id, type: 'PARCELA', amountCents: value, paidAt: today, comprovanteFileId: await proof(carlos) });
    expect(p.status).toBe('AGUARDANDO_APROVACAO');
    // aguardando aprovação: nada de dinheiro se move ainda
    const waiting = await snap();
    expect(waiting.dash.pendingApprovals.payments - before.dash.pendingApprovals.payments).toBe(1);
    for (const [k, v] of Object.entries(delta(before, waiting))) expect(v, k).toBe(0);

    const ap = await ok(owner, 'POST', `/payments/${p.id}/approve`, { password: PASS });
    expect(ap.status).toBe('APROVADO');
    const pay = (await ok(owner, 'GET', `/payments?loanId=${loan.id}`)).find((x: Json) => x.id === p.id);
    const a = pay.allocation;
    const parts = { principal: a.principalCents, interest: a.interestCents, fine: a.fineCents, extra: a.extraCents, commission: a.commissionCents };
    expect(pay.valueCents).toBe(value);
    expect(parts.principal + parts.interest + parts.fine + parts.extra).toBe(value);
    expect(parts.commission).toBe(Math.round(((parts.interest + parts.fine + parts.extra) * 30) / 100));

    const l = await checkLoan(loan.id);
    const first = l.installments.find((i: Json) => i.number === 1);
    expect(first.status).toBe('PAGA');
    expect(first.paidCents).toBe(value);
    expect(l.saldoDevedorCents).toBe(loan.saldoDevedorCents - parts.principal);

    const entries = (await ok(carlos, 'GET', '/ledger')).filter((e: Json) => e.paymentId === p.id);
    const byType = (t: string) => sum(entries.filter((e: Json) => e.type === t).map((e: Json) => e.amountCents));
    expect(byType('ENTRADA_PRINCIPAL') + byType('ENTRADA_JUROS') + byType('ENTRADA_MULTA')).toBe(value);
    expect(byType('ENTRADA_PRINCIPAL')).toBe(parts.principal);
    expect(byType('COMISSAO')).toBe(parts.commission);

    const after = await snap();
    const d = delta(before, after);
    const revenue = parts.interest + parts.fine + parts.extra;
    expect(d.recebidoFunc).toBe(value);
    expect(d.naRuaFunc).toBe(-parts.principal);
    expect(d.disponivel).toBe(parts.principal); // Carlos é revolving: o capital volta para ele
    expect(d.repassar).toBe(revenue);
    expect(d.comissaoFunc).toBe(parts.commission);
    expect(d.dashRepasse).toBe(revenue);
    expect(d.dashComissao).toBe(parts.commission);
    expect(d.dashEmprestado).toBe(-parts.principal);
    expect(d.dashJurosMes).toBe(revenue);
    expect(d.naRua).toBe(-parts.principal);
    expect(d.carlosNaRua).toBe(-parts.principal);
    expect(d.recebidoTotal).toBe(value);
    expect(d.recebidoMes).toBe(value);
    expect(d.lucroBruto).toBe(revenue);
    expect(d.comissao).toBe(parts.commission);
    expect(d.dashAtivos).toBe(0);
    expect(after.dash.pendingApprovals.payments).toBe(before.dash.pendingApprovals.payments);
    await checkClient(4);
  });

  it('pagamento recusado não muda nenhum número', async () => {
    const loan = await ok(owner, 'GET', `/loans/${loans.diaria.id}`);
    const before = await snap();
    const p = await ok(carlos, 'POST', '/payments', { loanId: loan.id, type: 'PARCELA', amountCents: loan.nextValueCents, paidAt: today, comprovanteFileId: await proof(carlos) });
    await ok(owner, 'POST', `/payments/${p.id}/reject`, { reason: 'Comprovante não confere' });
    const after = await snap();
    for (const [k, v] of Object.entries(delta(before, after))) expect(v, k).toBe(0);
    const l = await checkLoan(loan.id);
    expect(l.installments.every((i: Json) => i.status === 'PENDENTE')).toBe(true);
    expect(l.saldoDevedorCents).toBe(loan.saldoDevedorCents);
    expect((await ok(carlos, 'GET', '/ledger')).filter((e: Json) => e.paymentId === p.id)).toEqual([]);
  });

  it('quitação: empréstimo fecha e sai de painel, métricas, carteira e ficha', async () => {
    const targets = [loans.juros, loans.diaria];
    const before = await snap();
    let saldo = 0, value = 0, revenue = 0;
    for (const t of targets) {
      const loan = await ok(owner, 'GET', `/loans/${t.id}`);
      saldo += loan.saldoDevedorCents;
      const p = await ok(carlos, 'POST', '/payments', { loanId: loan.id, type: 'QUITACAO', amountCents: loan.payoffCents, paidAt: today, comprovanteFileId: await proof(carlos) });
      const ap = await ok(owner, 'POST', `/payments/${p.id}/approve`, { password: PASS });
      value += loan.payoffCents;
      revenue += loan.payoffCents - loan.saldoDevedorCents;
      expect(ap.status).toBe('APROVADO');
      const l = await ok(owner, 'GET', `/loans/${t.id}`);
      expect(l.status).toBe('QUITADO');
      expect(l.saldoDevedorCents).toBe(0);
      expect(l.installments.filter((i: Json) => i.status === 'PENDENTE')).toEqual([]);
    }
    const after = await snap();
    const d = delta(before, after);
    expect(d.dashAtivos).toBe(-2);
    expect(d.metAtivos).toBe(-2);
    expect(d.dashEmprestado).toBe(-saldo);
    expect(d.naRua).toBe(-saldo);
    expect(d.naRuaFunc).toBe(-saldo);
    expect(d.recebidoFunc).toBe(value);
    expect(d.recebidoTotal).toBe(value);
    expect(d.lucroBruto).toBe(revenue);
    expect(d.repassar).toBe(revenue);
    await checkClient(2);
  });

  it('atraso aparece igual no empréstimo, na ficha, no painel e nas métricas', async () => {
    // com fiador: o cliente em atraso tem a ficha completa como os de verdade (e não atrapalha testes que cobram o fiador)
    const late = (await ok(carlos, 'POST', '/clients', { form: { ...form(`Cruzamento Atraso ${Date.now()}`), hasGuarantor: true, guarantorName: 'Fiador Cruzamento', guarantorCpf: cpf(Math.random() * 1e6), guarantorPhone: '(21) 96666-2222', guarantorRelation: 'PARENTE' } })).id;
    const before = await snap();
    const loan = await ok(carlos, 'POST', '/loans', {
      clientId: late, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 20000, ratePercent: 0,
      installmentCents: 12000, installmentsCount: 2, releaseDate: addDays(today, -40), dueDates: [addDays(today, -10), addDays(today, 20)],
      allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true,
    });
    const l = await checkLoan(loan.id);
    expect(l.overdueCount).toBe(1);
    const overdue = l.installments.find((i: Json) => i.number === 1);
    expect(overdue.diasAtraso).toBe(10);
    expect(overdue.updatedCents).toBeGreaterThan(overdue.originalCents); // multa diária entrou

    const detail = await ok(owner, 'GET', `/clients/${late}`);
    expect(detail.overdueCount).toBe(1);
    expect(detail.emAbertoCents).toBe(l.payoffCents);
    expect((await ok(owner, 'GET', '/clients?overdue=true')).items.some((x: Json) => x.id === late)).toBe(true);

    const after = await snap();
    expect(after.dash.overdueClients - before.dash.overdueClients).toBe(1);
    expect(after.met.atraso.emprestimos - before.met.atraso.emprestimos).toBe(1);
    expect(after.met.atraso.clientes - before.met.atraso.clientes).toBe(1);
    expect(after.met.atraso.valorAtrasadoCents - before.met.atraso.valorAtrasadoCents).toBe(overdue.updatedCents);
    expect(after.met.atraso.principalAtrasadoCents - before.met.atraso.principalAtrasadoCents).toBe(overdue.principalCents);
    const up = after.dash.upcoming.find((x: Json) => x.loanId === loan.id && x.number === 1);
    if (up) expect(up.valueCents).toBe(overdue.updatedCents);
  });

  it('varredura geral: painel, métricas e fichas batem com a soma de todos os empréstimos', async () => {
    const [ativos, perdas, dash, met, clients] = await Promise.all([
      ok(owner, 'GET', '/loans?status=ATIVO'),
      ok(owner, 'GET', '/loans?status=PERDA'),
      ok(owner, 'GET', '/dashboard'),
      ok(owner, 'GET', '/dashboard/metrics'),
      ok(owner, 'GET', '/clients'),
    ]);
    const open = [...ativos, ...perdas];
    expect(dash.activeLoans).toBe(open.length);
    expect(dash.totalEmprestadoCents).toBe(sum(open.map((l: Json) => l.saldoDevedorCents)));
    expect(dash.totalAReceberCents).toBe(sum(open.map((l: Json) => l.payoffCents)));
    expect(dash.totalEmPerdaCents).toBe(sum(perdas.map((l: Json) => l.payoffCents)));
    expect(met.indicadores.emprestimosAtivos).toBe(ativos.length);
    expect(met.resumo.capitalNaRuaCents).toBe(sum(ativos.map((l: Json) => l.saldoDevedorCents)));
    expect(met.resumo.lucroBrutoCents - met.resumo.comissaoCents).toBe(met.resumo.lucroRealizadoCents);
    expect(sum(met.mensal.map((m: Json) => m.recebidoCents))).toBe(met.resumo.periodoRecebidoCents);
    expect(dash.totalClients).toBe(clients.items.length);
    expect(dash.overdueClients).toBe(clients.items.filter((x: Json) => x.overdueCount > 0).length);

    // cada ficha bate com os seus empréstimos em aberto
    const byClient = new Map<string, Json[]>();
    for (const l of open) byClient.set(l.clientId, [...(byClient.get(l.clientId) ?? []), l]);
    for (const c of clients.items) {
      const ls = byClient.get(c.id) ?? [];
      expect(c.activeLoans, c.fullName).toBe(ls.length);
      expect(c.emAbertoCents, c.fullName).toBe(sum(ls.map((l: Json) => l.payoffCents)));
    }
    // sugestão de desconto fidelidade só aponta empréstimo que aceita desconto (margem fixa não aceita)
    for (const c of clients.items.filter((x: Json) => x.classificacao === 'BOM')) {
      const disc = (await ok(owner, 'GET', `/clients/${c.id}`)).fidelity?.discount;
      if (disc) expect(['FLAT', 'AGREED'], c.fullName).not.toContain(open.find((l: Json) => l.id === disc.loanId)?.schedule);
    }
    // cada empréstimo em aberto cumpre as regras de parcelas
    for (const l of open) await checkLoan(l.id);
  });
});
