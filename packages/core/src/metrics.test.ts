import { describe, expect, it } from 'vitest';
import { createLoanWithProjection, type CreateLoanInput } from './loanEngine';
import { computeBusinessMetrics, type MetricsLoanInput } from './metrics';

const agreed: CreateLoanInput = {
  type: 'FIXED_INSTALLMENT',
  schedule: 'AGREED',
  method: 'MONTHLY',
  principalCents: 100000,
  ratePercent: 0,
  installmentCents: 30000,
  multaDiaPercent: 0,
  allowLateFee: false,
  releaseDate: '2026-10-01',
  installmentsCount: 5,
  dueDates: ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01'],
};

function loan(id: string, client: string, input: CreateLoanInput, extra: Partial<MetricsLoanInput> = {}): MetricsLoanInput {
  const c = createLoanWithProjection(input);
  return {
    id, clientId: client, clientName: client.toUpperCase(), lenderId: 'u1', lenderName: 'Thiago',
    principalCents: input.principalCents, saldoDevedorCents: input.principalCents, status: 'ATIVO', isProjection: false,
    releaseDate: input.releaseDate, method: input.method, type: input.type, schedule: input.schedule ?? 'PRICE',
    engine: c.loan, installments: c.installments, ...extra,
  };
}

describe('computeBusinessMetrics', () => {
  // A: 1000 em 5×300; pagou a 1ª (nov) e a 2ª (dez, venceu 01/12) está... paga também. B: perda total de 500.
  const a = loan('A', 'ana', agreed);
  a.installments[0].status = 'PAGA';
  a.saldoDevedorCents = 80000;
  const b = loan('B', 'bruno', { ...agreed, principalCents: 50000, installmentCents: 15000 }, { status: 'PERDA' });
  const m = computeBusinessMetrics({
    asOf: '2026-12-18',
    months: 3,
    admin: true,
    loans: [a, b],
    payments: [{ loanId: 'A', paidAt: '2026-11-01', valueCents: 30000, principalCents: 20000, interestCents: 10000, fineCents: 0, extraCents: 0, commissionCents: 3000 }],
    renegotiations: [],
  });

  it('dinheiro na rua, quanto vai voltar e atraso', () => {
    expect(m.resumo.capitalNaRuaCents).toBe(80000);
    expect(m.resumo.previstoReceberCents).toBe(120000); // 4 × 300 em aberto
    expect(m.resumo.lucroAReceberCents).toBe(40000);
    expect(m.atraso.valorAtrasadoCents).toBe(30000); // parcela de 01/12, 17 dias
    expect(m.atraso.aging.find((x) => x.key === '16-30')).toMatchObject({ valorCents: 30000, parcelas: 1 });
    expect(m.atraso.capitalExpostoCents).toBe(80000);
    expect(m.atraso.inadimplenciaPercent).toBe(100);
  });

  it('lucro sem comissão, perdas e resultado', () => {
    expect(m.resumo.lucroRealizadoCents).toBe(7000);
    expect(m.resumo.perdasCents).toBe(50000);
    expect(m.resumo.resultadoCents).toBe(-43000);
    expect(m.resumo.emprestadoTotalCents).toBe(150000);
  });

  it('série mensal e previsão', () => {
    expect(m.mensal.map((r) => r.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(m.mensal[0].emprestadoCents).toBe(150000);
    expect(m.mensal[1]).toMatchObject({ recebidoCents: 30000, lucroCents: 7000, comissaoCents: 3000, principalCents: 20000 });
    expect(m.previsao[0]).toEqual({ month: '2026-12', valorCents: 30000 }); // atrasada entra no mês atual
    expect(m.previsao[1]).toEqual({ month: '2027-01', valorCents: 30000 });
  });

  it('ranking: quem dá lucro e quem dá prejuízo', () => {
    expect(m.clientes.maisLucro.map((x) => x.clientId)).toEqual(['ana']);
    expect(m.clientes.prejuizo.map((x) => x.clientId)).toEqual(['bruno']);
    expect(m.clientes.emRisco[0]).toMatchObject({ clientId: 'ana', atrasadoCents: 30000, maxDiasAtraso: 17 });
  });

  it('período fora da lista vira 12 meses; operador não recebe quadro por funcionário', () => {
    const x = computeBusinessMetrics({ asOf: '2026-12-18', months: 7, admin: false, loans: [], payments: [], renegotiations: [] });
    expect(x.months).toBe(12);
    expect(x.funcionarios).toEqual([]);
    expect(x.indicadores.retornoSobreEmprestadoPercent).toBeNull();
  });
});
