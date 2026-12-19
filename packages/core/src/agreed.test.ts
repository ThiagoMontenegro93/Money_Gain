import { describe, expect, it } from 'vitest';
import { applyPlan, createLoanWithProjection, planPayment, simulatePayoff, type CreateLoanInput } from './loanEngine';

const base: CreateLoanInput = {
  type: 'FIXED_INSTALLMENT',
  schedule: 'AGREED',
  method: 'MONTHLY',
  principalCents: 100000,
  ratePercent: 0,
  installmentCents: 30000,
  multaDiaPercent: 1,
  releaseDate: '2026-12-09',
  installmentsCount: 5,
  dueDates: ['2026-12-20', '2027-01-10', '2027-02-05', '2027-03-15', '2027-04-01'],
};

describe('Parcela fixa acordada (AGREED)', () => {
  it('1000 em 5 × 300 nas datas combinadas: total 1500, lucro 500 (margem 50%)', () => {
    const c = createLoanWithProjection(base);
    expect(c.installments.map((i) => i.originalCents)).toEqual(Array(5).fill(30000));
    expect(c.installments.map((i) => i.dueDate)).toEqual(base.dueDates);
    expect(c.installments.every((i) => i.principalCents === 20000 && i.interestCents === 10000)).toBe(true);
    expect(c.loan.ratePercent).toBe(50);
    expect(c.loan.allowAmortization).toBe(false);
    expect(c.dueDate).toBe('2027-04-01');
  });

  it('5 × 350 = 1750, lucro 750 (75%)', () => {
    const c = createLoanWithProjection({ ...base, installmentCents: 35000 });
    expect(c.installments.reduce((s, i) => s + i.interestCents, 0)).toBe(75000);
    expect(c.loan.ratePercent).toBe(75);
  });

  it('a taxa digitada é ignorada: o lucro vem só do valor das parcelas', () => {
    expect(createLoanWithProjection({ ...base, ratePercent: 30 }).loan.ratePercent).toBe(50);
  });

  it('sem datas, gera pela frequência (mensal a partir do empréstimo)', () => {
    const c = createLoanWithProjection({ ...base, dueDates: undefined });
    expect(c.installments.map((i) => i.dueDate)).toEqual(['2027-01-09', '2027-02-09', '2027-03-09', '2027-04-09', '2027-05-09']);
  });

  it('valida as datas e o valor', () => {
    expect(() => createLoanWithProjection({ ...base, installmentCents: undefined })).toThrow(/valor de cada parcela/);
    expect(() => createLoanWithProjection({ ...base, installmentCents: 15000 })).toThrow(/não cobrem/);
    expect(() => createLoanWithProjection({ ...base, dueDates: base.dueDates!.slice(0, 4) })).toThrow(/uma data para cada/);
    expect(() => createLoanWithProjection({ ...base, dueDates: ['2026-12-09', ...base.dueDates!.slice(1)] })).toThrow(/depois do dia do empréstimo/);
    expect(() => createLoanWithProjection({ ...base, dueDates: ['2026-12-20', '2026-12-20', ...base.dueDates!.slice(2)] })).toThrow(/depois da parcela 1/);
    expect(() => createLoanWithProjection({ ...base, dueDates: ['2026-02-30', ...base.dueDates!.slice(1)] })).toThrow(/inválida/);
  });

  it('atraso: multa diária sobre a parcela vencida; quitação cobra as restantes', () => {
    const c = createLoanWithProjection(base);
    let state = { loan: c.loan, installments: c.installments };
    const plan = planPayment(state.loan, state.installments, { type: 'PARCELA', amountCents: 30000, asOf: '2026-12-20' });
    state = applyPlan(state.loan, state.installments, plan);
    expect(state.loan.saldoDevedorCents).toBe(80000);
    // 2ª venceu em 10/01; em 15/01 tem 5 dias de atraso a 1% ao dia
    const p = simulatePayoff(state.loan, state.installments, '2027-01-15')!;
    expect(p.amountCents).toBe(30000 * 1.05 + 3 * 30000);
    expect(() => planPayment({ ...state.loan, allowAmortization: true }, state.installments, { type: 'AMORTIZACAO', amountCents: 10000, asOf: '2027-01-01' })).toThrow(/amortização/);
  });
});

describe('agreedDueDates', () => {
  it('repete a partir do 1º vencimento', async () => {
    const { agreedDueDates } = await import('./loanEngine');
    expect(agreedDueDates('2027-01-31', 'MONTHLY', 3)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(agreedDueDates('2026-12-20', 'WEEKLY', 2)).toEqual(['2026-12-20', '2026-12-27']);
  });
});
