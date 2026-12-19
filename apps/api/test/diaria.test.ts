/** Empréstimo na diária / margem fixa: margem % ou valor da parcela, dias de cobrança e padrão em Configurações. */
import { beforeAll, describe, expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
async function call(token: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => null)) as Json };
}
const ok = async (t: string | null, m: string, p: string, b?: unknown) => {
  const r = await call(t, m, p, b);
  if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};

let owner: string;
let clientId: string;
let original: Json;
beforeAll(async () => {
  owner = (await ok(null, 'POST', '/auth/login', { email: 'thiago@lendcontrol.app', password: 'Lend@2026' })).accessToken;
  clientId = (await ok(owner, 'GET', '/clients?classificacao=BOM')).items[0].id;
  original = await ok(owner, 'GET', '/loans/settings');
});

describe('Diária com margem fixa', () => {
  it('1000 a 30% em 10 diárias: 10 × 130 a partir do dia seguinte, lucro de 30 em cada', async () => {
    const pv = await ok(owner, 'POST', '/loans/preview', { type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 30, releaseDate: '2026-11-29', installmentsCount: 10, skipSundays: false });
    expect(pv.installments.map((i: Json) => i.originalCents)).toEqual(Array(10).fill(13000));
    expect(pv.installments[0].dueDate).toBe('2026-11-30');
    expect(pv.installments[9].dueDate).toBe('2026-12-09');
    expect(pv.totalInterestCents).toBe(30000);
  });

  it('por valor da parcela (1000 em 4 × 500) grava a margem equivalente de 100% e não aceita amortização', async () => {
    const loan = await ok(owner, 'POST', '/loans', { clientId, type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'WEEKLY', principalCents: 100000, ratePercent: 0, installmentCents: 50000, releaseDate: new Date().toISOString().slice(0, 10), installmentsCount: 4, allowLateFee: false, riskAcknowledged: true });
    expect(loan).toMatchObject({ schedule: 'FLAT', ratePercent: 100, allowAmortization: false });
    expect(loan.installments.map((i: Json) => [i.principalCents, i.interestCents])).toEqual(Array(4).fill([25000, 25000]));
    // quitação antecipada (padrão): cobra as 4 parcelas com a margem
    expect(loan.quote.payoff.amountCents).toBe(200000);
    // paga 1 parcela: lucro de 250 entra como juros
    const p = await ok(owner, 'POST', '/payments', { loanId: loan.id, type: 'PARCELA', amountCents: 50000, paidAt: new Date().toISOString().slice(0, 10) });
    expect(p.status).toBe('AGUARDANDO_APROVACAO');
    const ap = await ok(owner, 'POST', `/payments/${p.id}/approve`, { password: 'Lend@2026' });
    expect(ap.status).toBe('APROVADO');
    const after = await ok(owner, 'GET', `/loans/${loan.id}`);
    expect(after.saldoDevedorCents).toBe(75000);
    expect(after.quote.payoff.amountCents).toBe(150000);
    const am = await call(owner, 'POST', '/payments', { loanId: loan.id, type: 'AMORTIZACAO', amountCents: 10000, paidAt: new Date().toISOString().slice(0, 10) });
    expect(am.status).toBe(400);
    expect((await call(owner, 'PATCH', `/loans/${loan.id}/options`, { allowAmortization: true })).status).toBe(400);
  });

  it('parcelas que não cobrem o valor emprestado são recusadas', async () => {
    const r = await call(owner, 'POST', '/loans/preview', { type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 0, installmentCents: 20000, releaseDate: '2026-11-29', installmentsCount: 4 });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/não cobrem/);
  });

  it('padrão do modo diária em Configurações: pular domingos vale para os novos', async () => {
    const saved = await ok(owner, 'PUT', '/loans/settings', { ...original, flat: { method: 'DAILY', marginPercent: 25, installmentsCount: 20, skipSundays: true, skipHolidays: true, fullPayoff: false } });
    expect(saved.flat).toMatchObject({ marginPercent: 25, installmentsCount: 20, skipSundays: true });
    const pv = await ok(owner, 'POST', '/loans/preview', { type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 25, releaseDate: '2026-12-04', installmentsCount: 3 });
    // 05/12 sábado, 06/12 domingo (pula), 07/12 segunda
    expect(pv.installments.map((i: Json) => i.dueDate)).toEqual(['2026-12-05', '2026-12-07', '2026-12-08']);
    await ok(owner, 'PUT', '/loans/settings', original);
  });
});
