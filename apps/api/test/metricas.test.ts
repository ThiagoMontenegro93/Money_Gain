/** Métricas do negócio: capital na rua, lucro, previsto a receber, atraso e ranking de clientes. */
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

describe('Métricas do negócio', () => {
  it('formato: período, série mensal, previsão de 6 meses e faixas de atraso', async () => {
    const m = await ok(owner, 'GET', '/dashboard/metrics?months=6');
    expect(m.months).toBe(6);
    expect(m.mensal).toHaveLength(6);
    expect(m.mensal[5].month).toBe(today.slice(0, 7));
    expect(m.previsao).toHaveLength(6);
    expect(m.atraso.aging.map((a: Json) => a.key)).toEqual(['1-15', '16-30', '31-60', '61-90', '90+']);
    expect((await ok(owner, 'GET', '/dashboard/metrics?months=999')).months).toBe(12);
    expect(m.scope).toBe('TODOS');
    expect(Array.isArray(m.funcionarios)).toBe(true);
  });

  it('novo empréstimo e pagamento movem capital na rua, previsto, lucro e recebido do mês', async () => {
    const before = await ok(owner, 'GET', '/dashboard/metrics');
    const dueDates = [addDays(today, 10), addDays(today, 40), addDays(today, 70), addDays(today, 100), addDays(today, 130)];
    const loan = await ok(owner, 'POST', '/loans', { clientId, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 30000, installmentsCount: 5, releaseDate: today, dueDates, allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true });
    const mid = await ok(owner, 'GET', '/dashboard/metrics');
    expect(mid.resumo.capitalNaRuaCents - before.resumo.capitalNaRuaCents).toBe(100000);
    expect(mid.resumo.previstoReceberCents - before.resumo.previstoReceberCents).toBe(150000);
    expect(mid.resumo.emprestadoTotalCents - before.resumo.emprestadoTotalCents).toBe(100000);
    expect(mid.mensal.at(-1).emprestadoCents - before.mensal.at(-1).emprestadoCents).toBe(100000);

    const p = await ok(owner, 'POST', '/payments', { loanId: loan.id, type: 'PARCELA', amountCents: 30000, paidAt: today });
    await ok(owner, 'POST', `/payments/${p.id}/approve`, { password: 'Lend@2026' });
    const after = await ok(owner, 'GET', '/dashboard/metrics');
    expect(after.resumo.capitalNaRuaCents - mid.resumo.capitalNaRuaCents).toBe(-20000);
    expect(after.resumo.previstoReceberCents - mid.resumo.previstoReceberCents).toBe(-30000);
    expect(after.resumo.lucroBrutoCents - mid.resumo.lucroBrutoCents).toBe(10000);
    expect(after.resumo.recebidoMesCents - mid.resumo.recebidoMesCents).toBe(30000);
    const row = [...after.clientes.maisLucro, ...after.clientes.prejuizo].find((c: Json) => c.clientId === clientId);
    expect(row).toBeTruthy();
    expect(row.emprestadoCents).toBeGreaterThanOrEqual(100000);
  });

  it('funcionário vê só a própria carteira, sem ranking da equipe', async () => {
    const login = await ok(null, 'POST', '/auth/login', { email: 'carlos@lendcontrol.app', password: 'Lend@2026' });
    const m = await ok(login.accessToken, 'GET', '/dashboard/metrics');
    expect(m.scope).toBe('MINHA_CARTEIRA');
    expect(m.funcionarios).toEqual([]);
  });
});
