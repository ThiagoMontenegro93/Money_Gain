import { describe, expect, it } from 'vitest';
import { easter, holidays, isHoliday } from './calendar';
import { createLoanWithProjection, flatSchedule, planPayment, scheduleDueDates, simulatePayoff, applyPlan } from './loanEngine';

describe('Diária com margem fixa (FLAT)', () => {
  it('1000 a 30% em 10 diárias = 10 × 130 (100 de capital + 30 de lucro), começando no dia seguinte', () => {
    const c = createLoanWithProjection({ type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 30, multaDiaPercent: 0, releaseDate: '2026-11-29', installmentsCount: 10 });
    expect(c.installments.map((i) => i.originalCents)).toEqual(Array(10).fill(13000));
    expect(c.installments.every((i) => i.principalCents === 10000 && i.interestCents === 3000)).toBe(true);
    expect(c.installments[0].dueDate).toBe('2026-11-30');
    expect(c.installments[9].dueDate).toBe('2026-12-09');
    expect(c.loan.ratePercent).toBe(30);
    expect(c.loan.allowAmortization).toBe(false);
  });

  it('por valor da parcela: 1000 em 4 × 500 = margem de 100%, 250 de lucro em cada', () => {
    const c = createLoanWithProjection({ type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'WEEKLY', principalCents: 100000, ratePercent: 0, installmentCents: 50000, multaDiaPercent: 0, releaseDate: '2026-11-29', installmentsCount: 4 });
    expect(c.installments.map((i) => [i.principalCents, i.interestCents])).toEqual(Array(4).fill([25000, 25000]));
    expect(c.loan.ratePercent).toBe(100);
    expect(c.installments.map((i) => i.dueDate)).toEqual(['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27']);
  });

  it('centavos que sobram vão para a última parcela; soma fecha exata', () => {
    const f = flatSchedule(100000, 3, { marginPercent: 20 });
    expect(f.rows.reduce((s, r) => s + r.principal + r.interest, 0)).toBe(120000);
    expect(f.rows.reduce((s, r) => s + r.principal, 0)).toBe(100000);
    expect(f.rows.map((r) => r.principal + r.interest)).toEqual([40000, 40000, 40000]);
    expect(flatSchedule(100000, 3, { installmentCents: 40000 }).marginPercent).toBe(20);
  });

  it('parcelas que não cobrem o valor emprestado dão erro', () => {
    expect(() => createLoanWithProjection({ type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 0, installmentCents: 20000, multaDiaPercent: 0, releaseDate: '2026-11-29', installmentsCount: 4 })).toThrow(/não cobrem/);
  });

  it('pula domingos e feriados quando configurado', () => {
    // 29/11/2026 é domingo; 06/12 domingo; 25/12 Natal
    const d = scheduleDueDates('2026-11-29', 'DAILY', 7, { skipSundays: true });
    expect(d).toEqual(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07']);
    const h = scheduleDueDates('2026-12-23', 'DAILY', 3, { skipSundays: true, skipHolidays: true });
    expect(h).toEqual(['2026-12-24', '2026-12-26', '2026-12-28']);
    expect(scheduleDueDates('2026-11-29', 'DAILY', 2)).toEqual(['2026-11-30', '2026-12-01']);
  });

  it('feriados móveis pela Páscoa', () => {
    expect(easter(2026)).toBe('2026-04-05');
    expect(isHoliday('2026-04-03')).toBe(true); // Sexta-feira Santa
    expect(isHoliday('2026-02-17')).toBe(true); // Carnaval
    expect(isHoliday('2026-06-04')).toBe(true); // Corpus Christi
    expect(holidays(2026).has('2026-11-20')).toBe(true);
  });

  it('quitação antecipada cobra as parcelas restantes com a margem (padrão) ou só o capital (opção)', () => {
    const c = createLoanWithProjection({ type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 30, multaDiaPercent: 1, releaseDate: '2026-11-29', installmentsCount: 10 });
    let state = { loan: c.loan, installments: c.installments };
    for (let k = 1; k <= 3; k++) {
      const plan = planPayment(state.loan, state.installments, { type: 'PARCELA', amountCents: 13000, asOf: '2026-11-30' });
      state = applyPlan(state.loan, state.installments, plan);
    }
    expect(state.loan.saldoDevedorCents).toBe(70000);
    expect(simulatePayoff(state.loan, state.installments, '2026-12-01')!.amountCents).toBe(7 * 13000);
    expect(simulatePayoff({ ...state.loan, flatFullPayoff: false }, state.installments, '2026-12-01')!.amountCents).toBe(70000 + 3000);
    const plan = planPayment(state.loan, state.installments, { type: 'QUITACAO', amountCents: 91000, asOf: '2026-12-01' });
    expect(plan.loanChanges.status).toBe('QUITADO');
    expect(plan.allocation).toMatchObject({ principalCents: 70000, interestCents: 21000, fineCents: 0 });
  });

  it('não aceita amortização (margem fechada)', () => {
    const c = createLoanWithProjection({ type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 100000, ratePercent: 30, multaDiaPercent: 0, releaseDate: '2026-11-29', installmentsCount: 10 });
    expect(() => planPayment({ ...c.loan, allowAmortization: true }, c.installments, { type: 'AMORTIZACAO', amountCents: 10000, asOf: '2026-11-29' })).toThrow(/amortização/);
  });
  it('arredondamento: nenhuma parcela fica com lucro negativo e as somas fecham (1001,00 em 3 × 333,67)', () => {
    const f = flatSchedule(100100, 3, { installmentCents: 33367 });
    expect(f.rows.every((r) => r.interest >= 0 && r.principal >= 0)).toBe(true);
    expect(f.rows.reduce((s, r) => s + r.principal, 0)).toBe(100100);
    expect(f.rows.reduce((s, r) => s + r.interest, 0)).toBe(1);
    expect(f.rows.map((r) => r.principal + r.interest)).toEqual([33367, 33367, 33367]);
    for (let p = 100; p < 400; p++)
      for (let n = 1; n < 8; n++)
        for (let m = 0; m < 5; m++) {
          const r = flatSchedule(p, n, { marginPercent: m });
          expect(r.rows.every((x) => x.interest >= 0 && x.principal >= 0)).toBe(true);
          expect(r.rows.reduce((s, x) => s + x.principal, 0)).toBe(p);
          expect(r.rows.reduce((s, x) => s + x.principal + x.interest, 0)).toBe(r.totalCents);
        }
  });
});
