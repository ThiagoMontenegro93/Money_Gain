/** Parcela fixa acordada: valor de cada parcela e datas combinadas, sem taxa (lucro = total - emprestado). */
import { beforeAll, describe, expect, it } from 'vitest';
import { todayISO } from '@lendcontrol/core';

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
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

let owner: string;
let clientId: string;
const today = todayISO();
beforeAll(async () => {
  owner = (await ok(null, 'POST', '/auth/login', { email: 'thiago@lendcontrol.app', password: 'Lend@2026' })).accessToken;
  clientId = (await ok(owner, 'GET', '/clients?classificacao=BOM')).items[0].id;
});

describe('Parcela fixa acordada', () => {
  it('prévia: 1000 em 5 × 300 nas datas combinadas, lucro 500', async () => {
    const dueDates = ['2027-01-05', '2027-01-20', '2027-02-10', '2027-03-10', '2027-04-10'];
    const pv = await ok(owner, 'POST', '/loans/preview', { type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 30000, installmentsCount: 5, releaseDate: '2026-12-09', dueDates });
    expect(pv.installments.map((i: Json) => i.originalCents)).toEqual(Array(5).fill(30000));
    expect(pv.installments.map((i: Json) => i.dueDate)).toEqual(dueDates);
    expect(pv.totalInterestCents).toBe(50000);
    expect(pv.dueDate).toBe('2027-04-10');
  });

  it('recusa datas fora de ordem, antes do empréstimo ou em número diferente das parcelas', async () => {
    const b = { type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 30000, installmentsCount: 2, releaseDate: '2026-12-09' };
    expect((await call(owner, 'POST', '/loans/preview', { ...b, dueDates: ['2027-01-10', '2027-01-05'] })).status).toBe(400);
    expect((await call(owner, 'POST', '/loans/preview', { ...b, dueDates: ['2026-12-01', '2027-01-05'] })).status).toBe(400);
    expect((await call(owner, 'POST', '/loans/preview', { ...b, dueDates: ['2027-01-05'] })).status).toBe(400);
    expect((await call(owner, 'POST', '/loans/preview', { ...b, installmentCents: 40000, dueDates: ['2027-01-05', '2027-02-05'] })).status).toBe(400);
  });

  it('cria, recebe a 1ª parcela e cobra a quitação das restantes; sem amortização', async () => {
    const dueDates = [addDays(today, 10), addDays(today, 25), addDays(today, 40), addDays(today, 70), addDays(today, 100)];
    const loan = await ok(owner, 'POST', '/loans', { clientId, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 35000, installmentsCount: 5, releaseDate: today, dueDates, allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true });
    expect(loan).toMatchObject({ schedule: 'AGREED', ratePercent: 75, allowAmortization: false });
    expect(loan.installments.map((i: Json) => i.dueDate)).toEqual(dueDates);
    expect(loan.quote.payoff.amountCents).toBe(175000);
    const p = await ok(owner, 'POST', '/payments', { loanId: loan.id, type: 'PARCELA', amountCents: 35000, paidAt: today });
    await ok(owner, 'POST', `/payments/${p.id}/approve`, { password: 'Lend@2026' });
    const after = await ok(owner, 'GET', `/loans/${loan.id}`);
    expect(after.saldoDevedorCents).toBe(80000);
    expect(after.quote.payoff.amountCents).toBe(140000);
    expect((await call(owner, 'POST', '/payments', { loanId: loan.id, type: 'AMORTIZACAO', amountCents: 10000, paidAt: today })).status).toBe(400);
    expect((await call(owner, 'PATCH', `/loans/${loan.id}/options`, { allowAmortization: true })).status).toBe(400);
  });
});
