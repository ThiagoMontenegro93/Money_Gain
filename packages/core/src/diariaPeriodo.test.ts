import { describe, expect, it } from 'vitest';
import { chargePeriod, createLoanWithProjection, describeChargePeriod, scheduleDueDates } from './loanEngine';

describe('Plano diário de 28 parcelas de R$ 103 (caso real do Thiago)', () => {
  const c = createLoanWithProjection({
    type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY',
    principalCents: 220000, ratePercent: 0, installmentCents: 10300, multaDiaPercent: 0,
    releaseDate: '2026-12-18', installmentsCount: 28,
  });

  it('gera 28 parcelas de R$ 103 de 19/12/2026 a 15/01/2027, cobrando domingos e feriados', () => {
    expect(c.installments).toHaveLength(28);
    expect(c.installments.every((i) => i.originalCents === 10300)).toBe(true);
    expect(c.installments[0].dueDate).toBe('2026-12-19');
    expect(c.installments.map((i) => i.dueDate)).toContain('2026-12-25');
    expect(c.installments.map((i) => i.dueDate)).toContain('2027-01-01');
    expect(c.installments[27].dueDate).toBe('2027-01-15');
  });

  it('total de R$ 2.884 e lucro de R$ 684 sobre R$ 2.200', () => {
    const total = c.installments.reduce((s, i) => s + i.originalCents, 0);
    const capital = c.installments.reduce((s, i) => s + i.principalCents, 0);
    expect(total).toBe(288400);
    expect(capital).toBe(220000);
    expect(total - capital).toBe(68400);
    expect(c.loan.ratePercent).toBeCloseTo(31.0909, 3);
  });
});

describe('Período da diária (valor que pegou + quantidade de dias)', () => {
  it('28 dias corridos de 19/12/2026 a 15/01/2027', () => {
    const d = scheduleDueDates('2026-12-18', 'DAILY', 28);
    expect(describeChargePeriod(chargePeriod(d)!)).toBe('28 dias · 19/12/2026 a 15/01/2027');
  });
  it('pulando domingos mostra diárias × dias corridos', () => {
    const d = scheduleDueDates('2026-12-18', 'DAILY', 28, { skipSundays: true });
    const p = chargePeriod(d)!;
    expect(p.count).toBe(28);
    expect(p.calendarDays).toBeGreaterThan(28);
    expect(describeChargePeriod(p)).toMatch(/^28 diárias em \d+ dias · 19\/12\/2026 a /);
  });
});
