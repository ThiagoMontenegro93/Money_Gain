/**
 * Métricas do negócio (tela "Métricas"), em centavos. Função pura: o servidor e o modo teste do app
 * montam a entrada a partir dos próprios dados e chamam computeBusinessMetrics.
 *
 * Definições:
 * - Dinheiro na rua: saldo devedor (principal que ainda não voltou) dos empréstimos ATIVOS.
 * - Quanto vai voltar: soma das parcelas em aberto (sem as projeções só de juros), com multa nas atrasadas.
 *   Lucro a realizar = quanto vai voltar − dinheiro na rua.
 * - Lucro recebido: juros + multas + extras dos pagamentos APROVADOS, menos a comissão dos funcionários.
 * - Perdas: capital perdido em negociações emergenciais + saldo dos empréstimos marcados como PERDA.
 * - Em atraso: parcelas vencidas e não pagas (valor atualizado) e o capital exposto nesses empréstimos.
 */
import { addDays, ISODate } from './dates';
import { EngineInstallment, EngineLoan, viewInstallment } from './loanEngine';

export interface MetricsLoanInput {
  id: string;
  clientId: string;
  clientName: string;
  lenderId: string;
  lenderName: string;
  principalCents: number;
  saldoDevedorCents: number;
  status: string;
  /** Acordo de renegociação (não é dinheiro novo saindo) */
  isProjection: boolean;
  releaseDate: ISODate;
  method: string;
  type: string;
  schedule: string;
  engine: EngineLoan;
  installments: EngineInstallment[];
}
export interface MetricsPaymentInput {
  loanId: string;
  paidAt: ISODate;
  valueCents: number;
  principalCents: number;
  interestCents: number;
  fineCents: number;
  extraCents: number;
  commissionCents: number;
}
export interface MetricsRenegInput {
  oldLoanId: string;
  writeOffCents: number;
  discountCents: number;
  /** Dia do acordo (fuso do negócio) */
  date: ISODate;
}
export interface MetricsInput {
  asOf: ISODate;
  months?: number;
  /** Dono/gestor: inclui o quadro por funcionário */
  admin: boolean;
  loans: MetricsLoanInput[];
  /** Só pagamentos APROVADOS */
  payments: MetricsPaymentInput[];
  renegotiations: MetricsRenegInput[];
}

export const METRIC_MONTHS = [3, 6, 12, 24] as const;

const monthOf = (d: ISODate) => d.slice(0, 7);
function addMonths(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const AGING = [
  { key: '1-15', label: '1 a 15 dias', min: 1, max: 15 },
  { key: '16-30', label: '16 a 30 dias', min: 16, max: 30 },
  { key: '31-60', label: '31 a 60 dias', min: 31, max: 60 },
  { key: '61-90', label: '61 a 90 dias', min: 61, max: 90 },
  { key: '90+', label: 'Mais de 90 dias', min: 91, max: Infinity },
] as const;

const METHOD_LABEL: Record<string, string> = { DAILY: 'Diária', WEEKLY: 'Semanal', BIWEEKLY: 'Quinzenal', MONTHLY: 'Mensal' };
function modalityOf(l: { method: string; type: string; schedule: string; isProjection: boolean }) {
  if (l.isProjection) return 'Acordo (renegociação)';
  if (l.type === 'INTEREST_ONLY') return `${METHOD_LABEL[l.method] ?? l.method} · só juros`;
  if (l.schedule === 'FLAT') return `${METHOD_LABEL[l.method] ?? l.method} · margem fixa`;
  if (l.schedule === 'AGREED') return `${METHOD_LABEL[l.method] ?? l.method} · parcela acordada`;
  return `${METHOD_LABEL[l.method] ?? l.method} · parcelado`;
}

export interface MetricsClientAgg {
  clientId: string;
  name: string;
  emprestadoCents: number;
  recebidoCents: number;
  lucroCents: number;
  perdaCents: number;
  naRuaCents: number;
  atrasadoCents: number;
  maxDiasAtraso: number;
  loans: number;
}

export function computeBusinessMetrics(input: MetricsInput) {
  const { asOf, admin, loans, payments } = input;
  const months = (METRIC_MONTHS as readonly number[]).includes(Number(input.months)) ? Number(input.months) : 12;
  const curMonth = monthOf(asOf);
  const firstMonth = addMonths(curMonth, -(months - 1));
  const renegs = input.renegotiations;
  const loanById = new Map(loans.map((l) => [l.id, l]));

  // ---- Série mensal (histórico) -------------------------------------------------
  const monthKeys: string[] = [];
  for (let i = 0; i < months; i++) monthKeys.push(addMonths(firstMonth, i));
  const monthly = new Map(monthKeys.map((m) => [m, { month: m, recebidoCents: 0, principalCents: 0, lucroCents: 0, comissaoCents: 0, emprestadoCents: 0, perdaCents: 0, novosEmprestimos: 0 }]));

  // ---- Agregados por cliente / funcionário / modalidade -------------------------
  const clients = new Map<string, MetricsClientAgg>();
  const cli = (id: string, name: string) => {
    let a = clients.get(id);
    if (!a) clients.set(id, (a = { clientId: id, name, emprestadoCents: 0, recebidoCents: 0, lucroCents: 0, perdaCents: 0, naRuaCents: 0, atrasadoCents: 0, maxDiasAtraso: 0, loans: 0 }));
    return a;
  };
  const lenders = new Map<string, { userId: string; name: string; naRuaCents: number; lucroCents: number; atrasadoCents: number; emprestadoCents: number; loansAtivos: number }>();
  const lender = (id: string, name: string) => {
    let a = lenders.get(id);
    if (!a) lenders.set(id, (a = { userId: id, name, naRuaCents: 0, lucroCents: 0, atrasadoCents: 0, emprestadoCents: 0, loansAtivos: 0 }));
    return a;
  };
  const modal = new Map<string, { label: string; naRuaCents: number; lucroCents: number; emprestadoCents: number; loans: number }>();
  const mod = (label: string) => {
    let a = modal.get(label);
    if (!a) modal.set(label, (a = { label, naRuaCents: 0, lucroCents: 0, emprestadoCents: 0, loans: 0 }));
    return a;
  };

  // ---- Carteira atual ---------------------------------------------------------
  let naRua = 0, previsto = 0, atrasado = 0, principalAtrasado = 0, expostoAtraso = 0, perdaSaldo = 0;
  let emprestadoTotal = 0, loansReleased = 0, ativos = 0, emAtrasoLoans = 0;
  const aging = AGING.map((b) => ({ key: b.key, label: b.label, valorCents: 0, parcelas: 0 }));
  const forecast = new Map<string, number>();
  const forecastMonths = 6;
  for (let i = 0; i < forecastMonths; i++) forecast.set(addMonths(curMonth, i), 0);
  let previsto30 = 0;
  const in30 = addDays(asOf, 30);
  const clientsAtraso = new Set<string>();

  for (const l of loans) {
    const a = cli(l.clientId, l.clientName);
    const ld = lender(l.lenderId, l.lenderName);
    const md = mod(modalityOf(l));
    a.loans++;
    const principal = l.principalCents;
    if (!l.isProjection) {
      // acordo de renegociação não é dinheiro novo saindo
      a.emprestadoCents += principal;
      ld.emprestadoCents += principal;
      md.emprestadoCents += principal;
      emprestadoTotal += principal;
      loansReleased++;
      const rm = monthOf(l.releaseDate);
      const row = monthly.get(rm);
      if (row) {
        row.emprestadoCents += principal;
        row.novosEmprestimos++;
      }
    }
    if (l.status === 'PERDA') {
      const s = l.saldoDevedorCents;
      perdaSaldo += s;
      a.perdaCents += s;
    }
    if (l.status !== 'ATIVO') continue;

    ativos++;
    const saldo = l.saldoDevedorCents;
    md.loans++;
    naRua += saldo;
    a.naRuaCents += saldo;
    ld.naRuaCents += saldo;
    ld.loansAtivos++;
    md.naRuaCents += saldo;

    const eLoan = l.engine;
    let loanLate = false;
    for (const e of l.installments) {
      if (e.status !== 'PENDENTE' || e.isProjection) continue;
      const v = viewInstallment(e, eLoan, asOf);
      previsto += v.updatedCents;
      if (v.diasAtraso > 0) {
        loanLate = true;
        atrasado += v.updatedCents;
        principalAtrasado += e.principalCents;
        a.atrasadoCents += v.updatedCents;
        a.maxDiasAtraso = Math.max(a.maxDiasAtraso, v.diasAtraso);
        ld.atrasadoCents += v.updatedCents;
        const b = AGING.findIndex((x) => v.diasAtraso >= x.min && v.diasAtraso <= x.max);
        if (b >= 0) {
          aging[b].valorCents += v.updatedCents;
          aging[b].parcelas++;
        }
        // atrasado entra na previsão do mês corrente (cobrança imediata)
        forecast.set(curMonth, (forecast.get(curMonth) ?? 0) + v.updatedCents);
        previsto30 += v.updatedCents;
      } else {
        const fm = monthOf(e.dueDate);
        if (forecast.has(fm)) forecast.set(fm, (forecast.get(fm) ?? 0) + v.updatedCents);
        if (e.dueDate <= in30) previsto30 += v.updatedCents;
      }
    }
    if (loanLate) {
      expostoAtraso += saldo;
      emAtrasoLoans++;
      clientsAtraso.add(l.clientId);
    }
  }

  // ---- Pagamentos aprovados ---------------------------------------------------
  let recebidoTotal = 0, lucroBruto = 0, comissaoTotal = 0;
  for (const p of payments) {
    const l = loanById.get(p.loanId);
    const lucro = p.interestCents + p.fineCents + p.extraCents;
    const com = p.commissionCents;
    const val = p.valueCents;
    recebidoTotal += val;
    lucroBruto += lucro;
    comissaoTotal += com;
    const row = monthly.get(monthOf(p.paidAt));
    if (row) {
      row.recebidoCents += val;
      row.principalCents += p.principalCents;
      row.lucroCents += lucro - com;
      row.comissaoCents += com;
    }
    if (l) {
      const a = cli(l.clientId, l.clientName);
      a.recebidoCents += val;
      a.lucroCents += lucro - com;
      lender(l.lenderId, l.lenderName).lucroCents += lucro - com;
      mod(modalityOf(l)).lucroCents += lucro - com;
    }
  }

  // ---- Renegociações (capital perdido) ---------------------------------------
  let writeOffTotal = 0, descontoTotal = 0;
  for (const r of renegs) {
    const w = r.writeOffCents;
    writeOffTotal += w;
    descontoTotal += r.discountCents;
    const old = loanById.get(r.oldLoanId);
    if (old) cli(old.clientId, old.clientName).perdaCents += w;
    const row = monthly.get(monthOf(r.date));
    if (row) row.perdaCents += w;
  }

  const lucroLiquido = lucroBruto - comissaoTotal;
  const perdas = writeOffTotal + perdaSaldo;
  const resultado = lucroLiquido - perdas;

  const series = monthKeys.map((m) => monthly.get(m)!);
  // média dos últimos 3 meses fechados (sem o mês corrente, que ainda está andando)
  const closed = series.slice(0, -1).slice(-3);
  const avg = (k: 'recebidoCents' | 'lucroCents') => (closed.length ? Math.round(closed.reduce((s, r) => s + r[k], 0) / closed.length) : 0);
  const mesAtual = series[series.length - 1];
  const periodo = series.reduce(
    (s, r) => ({ recebido: s.recebido + r.recebidoCents, lucro: s.lucro + r.lucroCents, emprestado: s.emprestado + r.emprestadoCents, perda: s.perda + r.perdaCents }),
    { recebido: 0, lucro: 0, emprestado: 0, perda: 0 },
  );

  // ---- Ranking de clientes ----------------------------------------------------
  const ranked = [...clients.values()].map((a) => ({
    ...a,
    resultadoCents: a.lucroCents - a.perdaCents,
    retornoPercent: a.emprestadoCents > 0 ? Math.round(((a.lucroCents - a.perdaCents) / a.emprestadoCents) * 1000) / 10 : null,
  }));
  const maisLucro = ranked.filter((x) => x.resultadoCents > 0).sort((a, b) => b.resultadoCents - a.resultadoCents).slice(0, 10);
  const prejuizo = ranked.filter((x) => x.resultadoCents < 0).sort((a, b) => a.resultadoCents - b.resultadoCents).slice(0, 10);
  const emRisco = ranked.filter((x) => x.atrasadoCents > 0).sort((a, b) => b.atrasadoCents - a.atrasadoCents).slice(0, 10);

  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

  return {
    asOf,
    months,
    scope: admin ? 'TODOS' : 'MINHA_CARTEIRA',
    resumo: {
      capitalNaRuaCents: naRua,
      previstoReceberCents: previsto,
      lucroAReceberCents: Math.max(0, previsto - naRua),
      previsto30DiasCents: previsto30,
      lucroRealizadoCents: lucroLiquido,
      lucroBrutoCents: lucroBruto,
      comissaoCents: comissaoTotal,
      perdasCents: perdas,
      perdasRenegociacaoCents: writeOffTotal,
      perdasEmprestimosPerdaCents: perdaSaldo,
      descontoRenegociacaoCents: descontoTotal,
      resultadoCents: resultado,
      recebidoTotalCents: recebidoTotal,
      emprestadoTotalCents: emprestadoTotal,
      recebidoMesCents: mesAtual.recebidoCents,
      lucroMesCents: mesAtual.lucroCents,
      mediaRecebidoMesCents: avg('recebidoCents'),
      mediaLucroMesCents: avg('lucroCents'),
      periodoRecebidoCents: periodo.recebido,
      periodoLucroCents: periodo.lucro,
      periodoEmprestadoCents: periodo.emprestado,
      periodoPerdaCents: periodo.perda,
    },
    atraso: {
      valorAtrasadoCents: atrasado,
      principalAtrasadoCents: principalAtrasado,
      capitalExpostoCents: expostoAtraso,
      emprestimos: emAtrasoLoans,
      clientes: clientsAtraso.size,
      /** % do capital na rua que está em empréstimos com parcela atrasada */
      inadimplenciaPercent: pct(expostoAtraso, naRua),
      aging,
    },
    indicadores: {
      emprestimosAtivos: ativos,
      emprestimosLiberados: loansReleased,
      ticketMedioCents: loansReleased ? Math.round(emprestadoTotal / loansReleased) : 0,
      /** Resultado (lucro − perdas) sobre tudo que já foi emprestado */
      retornoSobreEmprestadoPercent: pct(resultado, emprestadoTotal),
      /** Lucro médio por mês sobre o capital na rua hoje */
      rendimentoMensalPercent: pct(avg('lucroCents'), naRua),
      perdaSobreEmprestadoPercent: pct(perdas, emprestadoTotal),
    },
    mensal: series,
    previsao: [...forecast.entries()].map(([month, valorCents]) => ({ month, valorCents })),
    clientes: { maisLucro, prejuizo, emRisco, total: ranked.length },
    funcionarios: admin ? [...lenders.values()].sort((a, b) => b.naRuaCents - a.naRuaCents) : [],
    modalidades: [...modal.values()].filter((m) => m.loans > 0 || m.lucroCents !== 0).sort((a, b) => b.naRuaCents - a.naRuaCents),
  };
}

export type BusinessMetrics = ReturnType<typeof computeBusinessMetrics>;
