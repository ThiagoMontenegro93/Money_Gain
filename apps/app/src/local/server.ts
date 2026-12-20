/**
 * Modo teste no aparelho: responde às mesmas rotas da API do LendControl, mas com os dados guardados no celular.
 * As contas (parcelas, juros, multa, atraso longo, quitação, score, negociação) usam o mesmo motor do servidor
 * (@lendcontrol/core). O que depende do servidor (backup, e-mail, PDF, envio automático de WhatsApp,
 * documentos e fotos) responde com um aviso.
 */
import {
  addDays,
  collectionStrategies,
  computeBusinessMetrics,
  computeScore,
  createLoanWithProjection,
  DEFAULT_QUICK_TEMPLATES,
  DEFAULT_TEMPLATES,
  diffDays,
  evaluateCreditLock,
  expectedAmount,
  formatBRL,
  formatCPF,
  formProgress,
  isFixedMargin,
  isoToBR,
  isValidISODate,
  LONG_LATE_DEFAULT_DAYS,
  LoanEngineError,
  maskCPF,
  normalizePhone,
  onlyDigits,
  openInstallments,
  parseWhatsApp,
  pickMessageInstallment,
  planPayment,
  planRenegotiation,
  pct,
  priceSchedule,
  quoteLoan,
  RELATIONS,
  renderTemplate,
  RESIDENCE_TIMES,
  simulateLoanChanges,
  simulatePayoff,
  suggestLimitIncrease,
  suggestRateDiscount,
  TEMPLATE_META,
  todayISO,
  validateClientForm,
  validateLongLate,
  viewInstallment,
  waLink,
  type ClientForm,
  type CreateLoanInput,
  type EngineLoan,
  type QuickTemplate,
  type TemplateKey,
} from '@lendcontrol/core';
import { loadDb, newId, nowIso, restore, saveDb, snapshot, type LClient, type LLoan, type LPayment, type LReneg, type LTransfer, type LUser, type Role, type Tables } from './db';
import { seedDemo, TEST_OWNER } from './seed';

export class LocalError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}
const bad = (m: string, code?: string) => new LocalError(400, m, code);
const notFound = (m: string) => new LocalError(404, m);
const forbidden = (m: string, code?: string) => new LocalError(403, m, code);
const conflict = (m: string, code?: string) => new LocalError(409, m, code);
const SERVER_ONLY = 'Disponível só com o servidor. No modo teste (dados só neste celular) esta função fica desligada.';

type Q = Record<string, string | undefined>;
interface Ctx {
  t: Tables;
  u: LUser | null;
  q: Q;
  b: Record<string, unknown>;
  params: string[];
}
type Handler = (c: Ctx) => unknown;

const today = () => todayISO();
const isAdmin = (u: LUser) => u.role === 'ADMIN' || u.role === 'SUPER_ADMIN';
const ref = (u: { id: string; name: string } | null | undefined) => (u ? { id: u.id, name: u.name } : null);
const need = (c: Ctx): LUser => {
  if (!c.u) throw new LocalError(401, 'Faça login para continuar');
  return c.u;
};
const roles = (c: Ctx, ...r: Role[]) => {
  const u = need(c);
  if (!r.includes(u.role)) throw forbidden('Sem permissão para esta ação');
  return u;
};
/** "Senha" do modo teste: guardada embaralhada (os dados são de teste e ficam só no aparelho). */
export function passHash(p: string) {
  let h = 5381;
  for (let i = 0; i < p.length; i++) h = ((h << 5) + h + p.charCodeAt(i)) | 0;
  return `t1:${(h >>> 0).toString(36)}:${p.length}`;
}
function verifyPassword(u: LUser, p: unknown) {
  if (typeof p !== 'string' || passHash(p) !== u.pass) throw new LocalError(401, 'Senha incorreta', 'BAD_PASSWORD');
}

// ---------------------------------------------------------------------------
// Usuários
// ---------------------------------------------------------------------------
function userDTO(u: LUser) {
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone, pixKey: u.pixKey, role: u.role, isActive: u.isActive, lockedUntil: null, failedLogins: 0,
    commissionPercent: u.commissionPercent, revolving: u.revolving,
    wallet: {
      capitalDisponivelCents: u.capitalDisponivel, capitalEmprestadoCents: u.capitalEmprestado, comissaoAPagarCents: u.comissaoAPagar,
      paraRepassarCents: u.paraRepassar, recebidoClientesCents: u.recebidoClientes,
    },
  };
}
const userById = (t: Tables, id: string) => t.users.find((x) => x.id === id) ?? null;
const owner = (t: Tables) => t.users.find((x) => x.role === 'SUPER_ADMIN' && x.isActive) ?? null;
function notifyAdmins(t: Tables, title: string, message: string) {
  t.notifications.unshift({ id: newId(), userId: null, role: 'SUPER_ADMIN', title, message, readAt: null, createdAt: nowIso() });
  t.notifications = t.notifications.slice(0, 200);
}

// ---------------------------------------------------------------------------
// Empréstimos
// ---------------------------------------------------------------------------
const engineLoan = (l: LLoan): EngineLoan => ({
  type: l.type, method: l.method, principalCents: l.principalCents, saldoDevedorCents: l.saldoDevedorCents, ratePercent: l.ratePercent,
  multaDiaPercent: l.multaDiaPercent, releaseDate: l.releaseDate, status: l.status, allowAmortization: l.allowAmortization, allowLateFee: l.allowLateFee,
  longLateMode: l.longLateMode, longLateAfterDays: l.longLateAfterDays, longLatePercent: l.longLatePercent, longLateFixedCents: l.longLateFixedCents,
  schedule: l.schedule, skipSundays: l.skipSundays, skipHolidays: l.skipHolidays, flatFullPayoff: l.flatFullPayoff,
});
const longLateOf = (l: LLoan) => ({ longLateMode: l.longLateMode, longLateAfterDays: l.longLateAfterDays, longLatePercent: l.longLatePercent, longLateFixedCents: l.longLateFixedCents });

function loanSummary(t: Tables, l: LLoan, asOf: string) {
  const eLoan = engineLoan(l);
  const open = openInstallments(l.installments);
  const next = open[0] ? viewInstallment(open[0], eLoan, asOf) : null;
  const lastPaid = l.installments.filter((i) => i.status === 'PAGA' && i.paidAt).map((i) => i.paidAt!).sort().at(-1) ?? null;
  const active = l.status === 'ATIVO' || l.status === 'PERDA';
  const overdueCount = open.filter((i) => diffDays(asOf, i.dueDate) > 0).length;
  const client = t.clients.find((x) => x.id === l.clientId);
  return {
    id: l.id, code: l.code, clientId: l.clientId, clientName: client?.form.fullName ?? '—',
    lender: ref(userById(t, l.lenderUserId)), funder: ref(userById(t, l.funderUserId)),
    type: l.type, method: l.method, principalCents: l.principalCents, ratePercent: l.ratePercent, multaDiaPercent: l.multaDiaPercent,
    allowAmortization: l.allowAmortization, allowLateFee: l.allowLateFee, ...longLateOf(l),
    schedule: l.schedule, skipSundays: l.skipSundays, skipHolidays: l.skipHolidays, flatFullPayoff: l.flatFullPayoff,
    installmentsCount: l.installmentsCount, releaseDate: l.releaseDate, dueDate: l.dueDate, status: l.status, saldoDevedorCents: l.saldoDevedorCents,
    payoffCents: active ? (simulatePayoff(eLoan, l.installments, asOf)?.amountCents ?? 0) : 0,
    nextDueDate: next?.dueDate ?? null, nextValueCents: next ? next.updatedCents : null, overdueCount,
    diasSemPagar: active && overdueCount > 0 ? Math.max(0, diffDays(asOf, lastPaid ?? l.releaseDate)) : 0,
    quitadoEm: l.quitadoEm, riskAcknowledged: l.riskAcknowledged, notes: l.notes, createdAt: l.createdAt,
  };
}

function loanViews(l: LLoan, asOf: string) {
  const eLoan = engineLoan(l);
  const sorted = [...l.installments].sort((a, b) => a.number - b.number);
  return { installments: sorted.map((i) => ({ id: i.id, ...viewInstallment(i, eLoan, asOf) })), quote: quoteLoan(eLoan, sorted, asOf) };
}

function paymentDTO(t: Tables, p: LPayment) {
  const loan = t.loans.find((l) => l.id === p.loanId)!;
  const client = t.clients.find((x) => x.id === loan.clientId);
  return {
    id: p.id, loanId: p.loanId, loanCode: loan.code, clientId: loan.clientId, clientName: client?.form.fullName ?? '—', type: p.type, status: p.status,
    valueCents: p.valueCents, expectedValueCents: p.expectedValueCents, paidAt: p.paidAt, installmentNumber: p.installmentNumber,
    comprovanteFileId: p.comprovanteFileId, notes: p.notes, createdBy: ref(userById(t, p.createdById))!, approvedBy: ref(p.approvedById ? userById(t, p.approvedById) : null),
    approvedAt: p.approvedAt, rejectionReason: p.rejectionReason, resultMessage: p.resultMessage, allocation: p.status === 'APROVADO' ? p.allocation : null, createdAt: p.createdAt,
  };
}

function renegDTO(t: Tables, r: LReneg) {
  const oldL = t.loans.find((l) => l.id === r.oldLoanId)!;
  const newL = t.loans.find((l) => l.id === r.newLoanId)!;
  return {
    id: r.id, code: r.code, oldLoanId: r.oldLoanId, oldLoanCode: oldL.code, newLoanId: r.newLoanId, newLoanCode: newL.code, newLoanStatus: newL.status,
    clientId: r.clientId, clientName: t.clients.find((x) => x.id === r.clientId)?.form.fullName ?? '—', debtCents: r.debtCents, saldoDevedorCents: r.saldoDevedorCents,
    agreedCents: r.agreedCents, installmentsCount: r.installmentsCount, method: r.method, firstDueDate: r.firstDueDate, writeOffCents: r.writeOffCents,
    discountCents: r.discountCents, reason: r.reason, createdBy: ref(userById(t, r.createdById)), createdAt: r.createdAt,
  };
}

const loanScope = (u: LUser) => (l: LLoan) => isAdmin(u) || l.lenderUserId === u.id;
function findLoan(c: Ctx, id: string) {
  const u = need(c);
  const l = c.t.loans.find((x) => x.id === id);
  if (!l || !loanScope(u)(l)) throw notFound('Empréstimo não encontrado');
  return l;
}

function loanDetail(c: Ctx, id: string) {
  const l = findLoan(c, id);
  const asOf = today();
  const payments = c.t.payments.filter((p) => p.loanId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const to = c.t.renegotiations.find((r) => r.oldLoanId === id);
  const from = c.t.renegotiations.find((r) => r.newLoanId === id);
  return {
    ...loanSummary(c.t, l, asOf),
    ...loanViews(l, asOf),
    payments: payments.map((p) => paymentDTO(c.t, p)),
    client: clientItem(c.t, c.t.clients.find((x) => x.id === l.clientId)!),
    renegotiatedTo: to ? renegDTO(c.t, to) : null,
    renegotiatedFrom: from ? renegDTO(c.t, from) : null,
  };
}

const FLAT_DEFAULTS = { method: 'DAILY', marginPercent: 30, installmentsCount: 10, skipSundays: false, skipHolidays: false, fullPayoff: true };
const LOAN_DEFAULTS = { allowAmortization: true, allowLateFee: true, multaDiaPercent: 1, longLateMode: 'OFF', longLateAfterDays: LONG_LATE_DEFAULT_DAYS, longLatePercent: 0, longLateFixedCents: 0, flat: FLAT_DEFAULTS };
type LoanDefaults = typeof LOAN_DEFAULTS;
function loanDefaults(t: Tables): LoanDefaults {
  const saved = (t.settings['loans.defaults'] ?? {}) as Partial<LoanDefaults>;
  return { ...LOAN_DEFAULTS, ...saved, flat: { ...FLAT_DEFAULTS, ...(saved.flat ?? {}) } };
}

type LoanBody = CreateLoanInput & { clientId?: string; lenderUserId?: string; riskAcknowledged?: boolean; notes?: string };
function withDefaults(t: Tables, b: LoanBody): LoanBody {
  const def = loanDefaults(t);
  const allowLateFee = b.allowLateFee ?? def.allowLateFee;
  const ll = {
    longLateMode: b.longLateMode ?? (def.longLateMode as CreateLoanInput['longLateMode']),
    longLateAfterDays: b.longLateAfterDays ?? def.longLateAfterDays,
    longLatePercent: b.longLatePercent ?? def.longLatePercent,
    longLateFixedCents: b.longLateFixedCents ?? def.longLateFixedCents,
  };
  try {
    validateLongLate(ll);
  } catch (e) {
    throw bad((e as Error).message);
  }
  if (!b.method || !b.type || !(b.principalCents > 0) || !isValidISODate(b.releaseDate ?? '')) throw bad('Preencha valor, tipo, método e data de liberação', 'VALIDATION');
  return {
    ...b,
    ...ll,
    allowAmortization: isFixedMargin(b.schedule) ? false : (b.allowAmortization ?? def.allowAmortization),
    allowLateFee,
    multaDiaPercent: allowLateFee ? (b.multaDiaPercent ?? def.multaDiaPercent) : 0,
    skipSundays: b.skipSundays ?? (b.schedule === 'FLAT' ? def.flat.skipSundays : false),
    skipHolidays: b.skipHolidays ?? (b.schedule === 'FLAT' ? def.flat.skipHolidays : false),
    flatFullPayoff: b.flatFullPayoff ?? def.flat.fullPayoff,
  };
}

function engine<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof LoanEngineError) throw bad(e.message, e.code);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Clientes e score
// ---------------------------------------------------------------------------
const CLASS_ORDER = { BOM: 0, REGULAR: 1, RUIM: 2, PERDA: 3 } as const;
const clientScope = (t: Tables, u: LUser) => (cl: LClient) =>
  isAdmin(u) || cl.responsibleUserId === u.id || t.loans.some((l) => l.clientId === cl.id && l.lenderUserId === u.id);
function findClient(c: Ctx, id: string) {
  const u = need(c);
  const cl = c.t.clients.find((x) => x.id === id);
  if (!cl || !clientScope(c.t, u)(cl)) throw notFound('Cliente não encontrado');
  return cl;
}
const maskedCpf = (cl: LClient) => (cl.form.cpf && onlyDigits(cl.form.cpf).length === 11 ? maskCPF(onlyDigits(cl.form.cpf)) : '');

function clientItem(t: Tables, cl: LClient) {
  const asOf = today();
  const summaries = t.loans.filter((l) => l.clientId === cl.id && l.status !== 'CANCELADO').map((l) => loanSummary(t, l, asOf));
  const active = summaries.filter((l) => l.status === 'ATIVO' || l.status === 'PERDA');
  const resp = cl.responsibleUserId ? userById(t, cl.responsibleUserId) : null;
  return {
    id: cl.id, fullName: cl.form.fullName ?? '', cpfMasked: maskedCpf(cl), whatsapp: cl.form.whatsapp ?? null, city: cl.form.city ?? null, status: cl.status,
    score: cl.score, classificacao: cl.classificacao, pontualidade: cl.pontualidade, diasSemPagar: cl.diasSemPagar, isBlocked: cl.isBlocked,
    responsible: ref(resp), activeLoans: active.length, totalEmprestadoCents: active.reduce((s, l) => s + l.principalCents, 0),
    emAbertoCents: active.reduce((s, l) => s + l.payoffCents, 0), overdueCount: active.reduce((s, l) => s + l.overdueCount, 0), createdAt: cl.createdAt,
  };
}

function evaluateScore(t: Tables, clientId: string, asOf = today()) {
  const loans = t.loans.filter((l) => l.clientId === clientId && l.status !== 'CANCELADO');
  const lastPaid = t.payments.filter((p) => p.status === 'APROVADO' && loans.some((l) => l.id === p.loanId)).map((p) => p.paidAt).sort().at(-1) ?? null;
  const active = loans.filter((l) => l.status === 'ATIVO' || l.status === 'PERDA');
  const firstRelease = active.map((l) => l.releaseDate).sort()[0] ?? null;
  const refDate = [lastPaid, firstRelease].filter(Boolean).sort().at(-1) ?? null;
  const r = computeScore({
    today: asOf,
    lastPaymentAt: refDate,
    firstReleaseAt: firstRelease,
    installments: loans.flatMap((l) => l.installments.map((i) => ({ dueDate: i.dueDate, status: i.status, paidAt: i.paidAt ?? null }))),
  });
  r.openDebtCents = active.reduce((s, l) => s + (simulatePayoff(engineLoan(l), l.installments, asOf)?.amountCents ?? 0), 0);
  return r;
}

function recomputeScore(t: Tables, clientId: string) {
  const cl = t.clients.find((x) => x.id === clientId);
  if (!cl) return;
  const r = evaluateScore(t, clientId);
  const becamePerda = r.isPerda && cl.classificacao !== 'PERDA';
  const leftPerda = !r.isPerda && cl.classificacao === 'PERDA';
  const autoBlocked = cl.isBlocked && (cl.blockedReason ?? '').startsWith('PERDA automática');
  const before = cl.classificacao;
  Object.assign(cl, { score: r.score, classificacao: r.classificacao, pontualidade: r.pontualidade, diasSemPagar: r.diasSemPagar });
  if (becamePerda) Object.assign(cl, { isBlocked: true, blockedReason: `PERDA automática - ${r.diasSemPagar} dias sem pagamento`, unblockedAt: null });
  else if (leftPerda && autoBlocked) Object.assign(cl, { isBlocked: false, blockedReason: null });
  const hist = (type: string, message: string) => t.history.unshift({ id: newId(), clientId, userId: null, type, message, createdAt: nowIso() });
  if (leftPerda) {
    t.loans.filter((l) => l.clientId === clientId && l.status === 'PERDA').forEach((l) => (l.status = 'ATIVO'));
    hist('SAIU_PERDA', `Cliente saiu da PERDA (voltou a pagar) - score ${r.score}/10`);
  }
  if (r.isPerda) t.loans.filter((l) => l.clientId === clientId && l.status === 'ATIVO').forEach((l) => (l.status = 'PERDA'));
  if (becamePerda) {
    const msg = `Cliente ${cl.form.fullName} virou PERDA - ${r.diasSemPagar} dias sem pagamento - ${formatBRL(r.openDebtCents)}`;
    hist('VIROU_PERDA', msg);
    notifyAdmins(t, 'Cliente virou PERDA', msg);
  } else if (before !== r.classificacao) hist('SCORE', `Classificação: ${before} → ${r.classificacao} (score ${r.score}/10)`);
  return r;
}

/** Rotina diária (no servidor roda às 00:00): no aparelho roda ao abrir o app. */
export function dailyRoutine(t: Tables) {
  for (const cl of t.clients) if (t.loans.some((l) => l.clientId === cl.id && (l.status === 'ATIVO' || l.status === 'PERDA'))) recomputeScore(t, cl.id);
}

function creditLockFor(cl: LClient, r: { diasSemPagar: number; openDebtCents: number }) {
  const lock = evaluateCreditLock({ score: cl.score, classificacao: cl.classificacao, isBlocked: cl.isBlocked, pontualidade: cl.pontualidade, diasSemPagar: r.diasSemPagar, openDebtCents: r.openDebtCents });
  if (lock.level === 'BLOCKED' && !cl.isBlocked && cl.unblockedAt)
    return { level: 'WARNING' as const, title: '⚠️ Cliente PERDA desbloqueado pelo Super Admin', message: `Desbloqueado em ${isoToBR(cl.unblockedAt.slice(0, 10))}. Empreste com cautela: histórico de perda.` };
  return lock;
}

function toForm(cl: LClient): ClientForm {
  const f = cl.form;
  return {
    ...(f as ClientForm),
    cpf: maskedCpf(cl),
    guarantorCpf: f.guarantorCpf && onlyDigits(f.guarantorCpf).length === 11 ? maskCPF(onlyDigits(f.guarantorCpf)) : null,
    lgpdConsent: !!cl.lgpdConsentAt,
    responsibleUserId: cl.responsibleUserId,
  };
}

function clientDetail(c: Ctx, id: string) {
  const cl = findClient(c, id);
  const t = c.t;
  const asOf = today();
  const item = clientItem(t, cl);
  const scoreDetail = evaluateScore(t, id, asOf);
  const loans = t.loans.filter((l) => l.clientId === id && l.status !== 'CANCELADO').map((l) => loanSummary(t, l, asOf)).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  const activeLoans = loans.filter((l) => l.status === 'ATIVO');
  let fidelity = null;
  if (cl.classificacao === 'BOM') {
    const limitBase = cl.form.creditLimitCents ?? Math.max(0, ...loans.map((l) => l.principalCents));
    // margem fixa (diária / parcela acordada) não aceita desconto de taxa: só sugere nos empréstimos com juros
    const target = activeLoans.filter((l) => !isFixedMargin(l.schedule)).sort((a, b) => b.ratePercent - a.ratePercent)[0];
    const first = loans.map((l) => l.releaseDate).sort()[0];
    const months = first ? Math.max(0, Math.floor(diffDays(asOf, first) / 30)) : 0;
    const late = scoreDetail.late1to7 + scoreDetail.late8to30 + scoreDetail.lateOver30;
    fidelity = {
      limit: suggestLimitIncrease(limitBase),
      discount: target ? { loanId: target.id, ...suggestRateDiscount(target.ratePercent, target.saldoDevedorCents) } : null,
      summary: `Cliente bom há ${months} ${months === 1 ? 'mês' : 'meses'}, ${scoreDetail.onTime} parcelas pagas em dia, ${late} atrasos`,
    };
  }
  const f = cl.form;
  const strategies =
    cl.classificacao === 'RUIM' || cl.classificacao === 'PERDA'
      ? collectionStrategies(
          cl.classificacao,
          scoreDetail.openDebtCents,
          {
            emergencyName: f.emergencyName ?? null,
            emergencyRelation: RELATIONS.find((r) => r.value === f.emergencyRelation)?.label ?? f.emergencyRelation ?? null,
            emergencyPhone: f.emergencyPhone1 ?? null,
            guarantorName: f.guarantorName ?? null,
            guarantorPhone: f.guarantorPhone ?? null,
            address: [f.street, f.number].filter(Boolean).join(' ') + (f.district ? `, ${f.district}` : ''),
            reference: f.reference ?? null,
            residenceTime: RESIDENCE_TIMES.find((r) => r.value === f.residenceTime)?.label ?? null,
          },
          scoreDetail.diasSemPagar,
        )
      : [];
  const form = toForm(cl);
  const g = f.guarantorClientId ? t.clients.find((x) => x.id === f.guarantorClientId) : null;
  const r = f.referrerClientId ? t.clients.find((x) => x.id === f.referrerClientId) : null;
  return {
    ...item,
    form,
    progress: formProgress(form),
    whatsappImportedAt: f.whatsappImportedAt ?? null,
    whatsappOptOut: cl.whatsappOptOut,
    negativadoEm: cl.negativadoEm,
    lgpdConsentAt: cl.lgpdConsentAt,
    scoreDetail,
    creditLock: creditLockFor(cl, scoreDetail),
    fidelity,
    strategies,
    loans,
    history: t.history.filter((h) => h.clientId === id).slice(0, 50).map((h) => ({ id: h.id, type: h.type, message: h.message, createdAt: h.createdAt, userName: h.userId ? (userById(t, h.userId)?.name ?? null) : null })),
    collectionAttempts: t.attempts.filter((a) => a.clientId === id).map((a) => ({ id: a.id, date: a.date, type: a.type, result: a.result, userName: userById(t, a.userId)?.name ?? '' })),
    guarantorClient: g ? { id: g.id, fullName: g.form.fullName ?? '' } : null,
    referrerClient: r ? { id: r.id, fullName: r.form.fullName ?? '', since: r.createdAt } : null,
  };
}

function cleanForm(form: Partial<ClientForm>): Partial<ClientForm> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(form)) out[k] = typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v;
  if (out.state) out.state = String(out.state).toUpperCase().slice(0, 2);
  if (form.hasGuarantor === false) Object.assign(out, { guarantorName: null, guarantorPhone: null, guarantorRelation: null, guarantorClientId: null, guarantorCpf: null, guarantorDocFileId: null });
  return out as Partial<ClientForm>;
}

function validateForm(form: Partial<ClientForm>, draft: boolean, isUpdate: boolean) {
  const toCheck = { ...form };
  if (isUpdate && form.cpf && onlyDigits(form.cpf).length !== 11) delete toCheck.cpf;
  if (isUpdate && form.guarantorCpf && onlyDigits(form.guarantorCpf).length !== 11) delete toCheck.guarantorCpf;
  const issues = validateClientForm(toCheck, { draft });
  const filtered = isUpdate ? issues.filter((i) => !(i.message.includes('obrigatório') && (i.key === 'cpf' || i.key === 'guarantorCpf'))) : issues;
  if (filtered.length) throw bad(filtered.map((i) => i.message).join('; '), 'VALIDATION');
}

function assertCpfUnique(t: Tables, cpf: string | null | undefined, selfId?: string) {
  const d = onlyDigits(cpf);
  if (d.length !== 11) return;
  if (t.clients.some((x) => x.id !== selfId && onlyDigits(x.form.cpf) === d)) throw conflict('Já existe um cliente com este CPF', 'DUPLICATE_CPF');
}

// ---------------------------------------------------------------------------
// Mensagens
// ---------------------------------------------------------------------------
const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;
function pixKeyFor(t: Tables, userId: string) {
  return userById(t, userId)?.pixKey || owner(t)?.pixKey || '(consulte seu atendente)';
}
const quickTemplates = (t: Tables): QuickTemplate[] => {
  const s = t.settings['whatsapp.quickTemplates'] as QuickTemplate[] | undefined;
  return Array.isArray(s) && s.length ? s : DEFAULT_QUICK_TEMPLATES;
};
const templates = (t: Tables) => ({ ...DEFAULT_TEMPLATES, ...((t.settings['whatsapp.templates'] ?? {}) as Partial<Record<TemplateKey, string>>) });
const DEFAULT_WA = { enabled: false, provider: 'LINK', baseUrl: '', instance: '', metaPhoneNumberId: '', windowStart: '08:00', windowEnd: '20:00', sendTime: '09:00', autoPaymentOk: true, notifyGuarantorD7: true, blacklist: [] as string[] };

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, path: string, h: Handler) => routes.push([method, new RegExp('^' + path.replace(/:\w+/g, '([^/]+)') + '$'), h]);

on('GET', '/health', () => ({ status: 'ok', db: true, redis: 'off', version: '6.9.0-aparelho', time: nowIso(), today: today() }));

on('POST', '/auth/login', (c) => {
  const email = String(c.b.email ?? '').toLowerCase().trim();
  const u = c.t.users.find((x) => x.email === email);
  if (!u || !u.isActive || passHash(String(c.b.password ?? '')) !== u.pass) throw new LocalError(401, 'E-mail ou senha inválidos');
  return { accessToken: `local:${u.id}`, user: userDTO(u) };
});
on('GET', '/auth/me', (c) => userDTO(need(c)));
on('GET', '/users', (c) => {
  const u = need(c);
  const order = { SUPER_ADMIN: 0, ADMIN: 1, OPERATOR: 2 };
  return c.t.users.filter((x) => isAdmin(u) || x.id === u.id).sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name)).map(userDTO);
});
on('PUT', '/users/me', (c) => {
  const u = need(c);
  if (c.b.phone !== undefined) u.phone = (c.b.phone as string) || null;
  if (c.b.pixKey !== undefined) u.pixKey = (c.b.pixKey as string) || null;
  if (c.b.newPassword) {
    verifyPassword(u, c.b.currentPassword);
    if (String(c.b.newPassword).length < 8) throw bad('Nova senha deve ter ao menos 8 caracteres');
    u.pass = passHash(String(c.b.newPassword));
  }
  return userDTO(u);
});
on('POST', '/users', (c) => {
  roles(c, 'SUPER_ADMIN');
  const b = c.b as { name?: string; email?: string; password?: string; role?: Role; phone?: string; commissionPercent?: number; revolving?: boolean };
  const email = String(b.email ?? '').toLowerCase().trim();
  if (!b.name || b.name.length < 2 || !/^\S+@\S+\.\S+$/.test(email)) throw bad('Informe nome e e-mail válidos', 'VALIDATION');
  if (!b.password || b.password.length < 8) throw bad('Senha deve ter ao menos 8 caracteres', 'VALIDATION');
  if (c.t.users.some((x) => x.email === email)) throw conflict('Já existe um usuário com este e-mail');
  const user: LUser = {
    id: newId(), name: b.name, email, phone: b.phone ?? null, pixKey: null, pass: passHash(b.password), role: b.role ?? 'OPERATOR', isActive: true,
    commissionPercent: b.commissionPercent ?? 30, revolving: b.revolving ?? true, capitalDisponivel: 0, capitalEmprestado: 0, comissaoAPagar: 0, paraRepassar: 0, recebidoClientes: 0, createdAt: nowIso(),
  };
  c.t.users.push(user);
  return userDTO(user);
});
on('PUT', '/users/:id', (c) => {
  const me = roles(c, 'SUPER_ADMIN');
  const id = c.params[0];
  const u = userById(c.t, id);
  if (!u) throw notFound('Usuário não encontrado');
  if (id === me.id && (c.b.isActive === false || (c.b.role && c.b.role !== 'SUPER_ADMIN'))) throw forbidden('Você não pode desativar ou rebaixar a si mesmo');
  for (const k of ['name', 'phone', 'pixKey', 'role', 'isActive', 'commissionPercent', 'revolving'] as const) if (c.b[k] !== undefined) (u as unknown as Record<string, unknown>)[k] = c.b[k];
  return userDTO(u);
});
on('POST', '/users/:id/unlock', (c) => {
  roles(c, 'SUPER_ADMIN');
  const u = userById(c.t, c.params[0]);
  if (!u) throw notFound('Usuário não encontrado');
  return userDTO(u);
});

on('GET', '/dashboard', (c) => {
  const u = need(c);
  const t = c.t;
  const asOf = today();
  const admin = isAdmin(u);
  const loans = t.loans.filter((l) => (admin || l.lenderUserId === u.id) && (l.status === 'ATIVO' || l.status === 'PERDA'));
  let totalEmprestado = 0, totalAReceber = 0, totalPerda = 0, llAcc = 0, llLoans = 0;
  const upcoming: { loanId: string; clientName: string; dueDate: string; valueCents: number; number: number }[] = [];
  const limit = addDays(asOf, 7);
  for (const l of loans) {
    const eLoan = engineLoan(l);
    totalEmprestado += l.saldoDevedorCents;
    const q = simulatePayoff(eLoan, l.installments, asOf);
    totalAReceber += q?.amountCents ?? 0;
    if (q?.longLateCents) {
      llAcc += q.longLateCents;
      llLoans++;
    }
    if (l.status === 'PERDA') totalPerda += q?.amountCents ?? 0;
    const name = t.clients.find((x) => x.id === l.clientId)?.form.fullName ?? '—';
    for (const i of l.installments.filter((x) => x.status === 'PENDENTE' && x.dueDate <= limit))
      upcoming.push({ loanId: l.id, clientName: name, dueDate: i.dueDate, valueCents: viewInstallment(i, eLoan, asOf).updatedCents, number: i.number });
  }
  upcoming.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const monthStart = asOf.slice(0, 8) + '01';
  const myLoan = (loanId: string) => admin || t.loans.find((l) => l.id === loanId)?.lenderUserId === u.id;
  const paid = t.payments.filter((p) => p.status === 'APROVADO' && p.paidAt >= monthStart && myLoan(p.loanId) && p.allocation);
  const sum = (k: 'interestCents' | 'fineCents' | 'extraCents' | 'longLateCents') => paid.reduce((s, p) => s + (p.allocation![k] ?? 0), 0);
  const reneg = t.renegotiations.filter((r) => r.createdAt.slice(0, 10) >= monthStart && myLoan(r.oldLoanId));
  const users = t.users.filter((x) => (admin ? x.role === 'OPERATOR' : x.id === u.id));
  const all = t.clients.filter(clientScope(t, u)).map((x) => clientItem(t, x));
  const withHistory = all.filter((x) => x.pontualidade !== null);
  return {
    asOf,
    capitalTotalCents: totalEmprestado + users.reduce((s, x) => s + x.capitalDisponivel + x.paraRepassar, 0),
    capitalComFuncionariosCents: users.reduce((s, x) => s + x.capitalDisponivel + x.capitalEmprestado, 0),
    totalEmprestadoCents: totalEmprestado,
    totalAReceberCents: totalAReceber,
    totalEmPerdaCents: totalPerda,
    jurosRecebidosMesCents: sum('interestCents') + sum('fineCents') + sum('extraCents'),
    multasRecebidasMesCents: sum('fineCents'),
    atrasoLongoRecebidoMesCents: sum('longLateCents'),
    atrasoLongoAReceberCents: llAcc,
    atrasoLongoEmprestimos: llLoans,
    renegociacoesMes: { count: reneg.length, acordadoCents: reneg.reduce((s, r) => s + r.agreedCents, 0), prejuizoCents: reneg.reduce((s, r) => s + r.writeOffCents, 0), descontoCents: reneg.reduce((s, r) => s + r.discountCents, 0) },
    repassePendenteCents: users.reduce((s, x) => s + x.paraRepassar, 0),
    comissaoAPagarCents: users.reduce((s, x) => s + x.comissaoAPagar, 0),
    pendingApprovals: {
      payments: t.payments.filter((p) => p.status === 'AGUARDANDO_APROVACAO' && (admin || p.createdById === u.id)).length,
      transfers: t.transfers.filter((x) => x.status === 'AGUARDANDO_APROVACAO' && (admin || x.fromUserId === u.id)).length,
    },
    scoreCounts: { BOM: all.filter((x) => x.classificacao === 'BOM').length, REGULAR: all.filter((x) => x.classificacao === 'REGULAR').length, RUIM: all.filter((x) => x.classificacao === 'RUIM').length, PERDA: all.filter((x) => x.classificacao === 'PERDA').length },
    overdueClients: all.filter((x) => x.overdueCount > 0).length,
    totalClients: all.length,
    activeLoans: loans.length,
    topBons: withHistory.filter((x) => x.classificacao === 'BOM').sort((a, b) => b.score - a.score || (b.pontualidade ?? 0) - (a.pontualidade ?? 0)).slice(0, 5),
    topPiores: all.filter((x) => x.classificacao === 'PERDA' || x.classificacao === 'RUIM' || (x.classificacao === 'REGULAR' && x.overdueCount > 0)).sort((a, b) => a.score - b.score || b.emAbertoCents - a.emAbertoCents).slice(0, 5),
    upcoming: upcoming.slice(0, 20),
  };
});
on('GET', '/dashboard/metrics', (c) => {
  const u = need(c);
  const t = c.t;
  const admin = isAdmin(u);
  const loans = t.loans.filter((l) => l.status !== 'CANCELADO' && (admin || l.lenderUserId === u.id));
  const mine = new Set(loans.map((l) => l.id));
  return computeBusinessMetrics({
    asOf: today(),
    months: Number(c.q.months),
    admin,
    loans: loans.map((l) => ({
      id: l.id,
      clientId: l.clientId,
      clientName: t.clients.find((x) => x.id === l.clientId)?.form.fullName ?? '—',
      lenderId: l.lenderUserId,
      lenderName: t.users.find((x) => x.id === l.lenderUserId)?.name ?? '—',
      principalCents: l.principalCents,
      saldoDevedorCents: l.saldoDevedorCents,
      status: l.status,
      isProjection: l.isProjection,
      releaseDate: l.releaseDate,
      method: l.method,
      type: l.type,
      schedule: l.schedule,
      engine: engineLoan(l),
      installments: l.installments,
    })),
    payments: t.payments
      .filter((p) => p.status === 'APROVADO' && p.allocation && mine.has(p.loanId))
      .map((p) => ({ loanId: p.loanId, paidAt: p.paidAt, valueCents: p.valueCents, principalCents: p.allocation!.principalCents, interestCents: p.allocation!.interestCents, fineCents: p.allocation!.fineCents, extraCents: p.allocation!.extraCents, commissionCents: p.allocation!.commissionCents })),
    renegotiations: t.renegotiations.filter((r) => mine.has(r.oldLoanId)).map((r) => ({ oldLoanId: r.oldLoanId, writeOffCents: r.writeOffCents, discountCents: r.discountCents, date: todayISO(new Date(r.createdAt)) })),
  });
});
on('GET', '/notifications', (c) => {
  const u = need(c);
  return c.t.notifications.filter((n) => n.userId === u.id || (u.role === 'SUPER_ADMIN' && n.role === 'SUPER_ADMIN')).slice(0, 50).map((n) => ({ id: n.id, title: n.title, message: n.message, readAt: n.readAt, createdAt: n.createdAt }));
});
on('POST', '/notifications/:id/read', (c) => {
  need(c);
  const n = c.t.notifications.find((x) => x.id === c.params[0]);
  if (n) n.readAt = nowIso();
  return { ok: true, at: today() };
});
on('POST', '/jobs/daily/run', (c) => {
  roles(c, 'SUPER_ADMIN');
  dailyRoutine(c.t);
  return { ok: true };
});

// ---- clientes ----
on('GET', '/clients', (c) => {
  const u = need(c);
  const t = c.t;
  let rows = t.clients.filter(clientScope(t, u));
  const s = (c.q.search ?? '').trim().toLowerCase();
  if (s) {
    const digits = onlyDigits(s);
    rows = rows.filter((cl) => (cl.form.fullName ?? '').toLowerCase().includes(s) || (cl.form.city ?? '').toLowerCase().includes(s) || (digits.length >= 4 && (onlyDigits(cl.form.whatsapp).includes(digits.slice(-4)) || onlyDigits(cl.form.cpf).endsWith(digits.slice(-5)))));
  }
  if (c.q.responsibleUserId) rows = rows.filter((x) => x.responsibleUserId === c.q.responsibleUserId);
  if (c.q.status) rows = rows.filter((x) => x.status === c.q.status);
  const all = rows.map((x) => clientItem(t, x));
  const counts = {
    all: all.length, BOM: all.filter((x) => x.classificacao === 'BOM').length, REGULAR: all.filter((x) => x.classificacao === 'REGULAR').length,
    RUIM: all.filter((x) => x.classificacao === 'RUIM').length, PERDA: all.filter((x) => x.classificacao === 'PERDA').length, atrasados: all.filter((x) => x.overdueCount > 0).length,
  };
  let items = all;
  if (c.q.classificacao) items = items.filter((x) => x.classificacao === c.q.classificacao);
  if (c.q.overdue === 'true') items = items.filter((x) => x.overdueCount > 0);
  items.sort((a, b) => CLASS_ORDER[a.classificacao] - CLASS_ORDER[b.classificacao] || b.score - a.score || a.fullName.localeCompare(b.fullName, 'pt-BR'));
  return { items, counts };
});
on('GET', '/clients/lookup', (c) => {
  const u = need(c);
  const q = (c.q.q ?? '').trim().toLowerCase();
  if (q.length < 2) return [];
  const digits = onlyDigits(q);
  return c.t.clients
    .filter(clientScope(c.t, u))
    .filter((cl) => (cl.form.fullName ?? '').toLowerCase().includes(q) || (digits.length >= 4 && onlyDigits(cl.form.whatsapp).includes(digits.slice(-4))) || (digits.length === 11 && onlyDigits(cl.form.cpf) === digits))
    .sort((a, b) => (a.form.fullName ?? '').localeCompare(b.form.fullName ?? ''))
    .slice(0, 10)
    .map((r) => ({ id: r.id, fullName: r.form.fullName ?? '', whatsapp: r.form.whatsapp ?? null, classificacao: r.classificacao, since: r.createdAt }));
});
on('POST', '/clients/import/parse', (c) => parseWhatsApp(String(c.b.text ?? '')));
on('GET', '/clients/:id', (c) => clientDetail(c, c.params[0]));
on('POST', '/clients', (c) => {
  const u = need(c);
  const form = (c.b.form ?? {}) as Partial<ClientForm>;
  const draft = !!c.b.draft;
  validateForm(form, draft, false);
  assertCpfUnique(c.t, form.cpf);
  const clean = cleanForm(form);
  if (clean.cpf) clean.cpf = onlyDigits(clean.cpf);
  if (clean.guarantorCpf) clean.guarantorCpf = onlyDigits(clean.guarantorCpf);
  const cl: LClient = {
    id: newId(), status: draft ? 'RASCUNHO' : 'ATIVO', form: clean,
    responsibleUserId: isAdmin(u) ? (form.responsibleUserId ?? u.id) : u.id,
    score: 5, classificacao: 'REGULAR', pontualidade: null, diasSemPagar: 0, lastPaymentAt: null, isBlocked: false, blockedReason: null, unblockedAt: null,
    whatsappOptOut: false, negativadoEm: null, lgpdConsentAt: form.lgpdConsent ? nowIso() : null, createdAt: nowIso(),
  };
  c.t.clients.push(cl);
  return clientDetail(c, cl.id);
});
on('PUT', '/clients/:id', (c) => {
  const u = need(c);
  const cl = findClient(c, c.params[0]);
  const form = (c.b.form ?? {}) as Partial<ClientForm>;
  const draft = !!c.b.draft;
  validateForm({ ...toForm(cl), ...form }, draft, true);
  const clean = cleanForm(form);
  if (clean.cpf !== undefined) {
    const d = onlyDigits(clean.cpf);
    if (d.length === 11) {
      assertCpfUnique(c.t, d, cl.id);
      clean.cpf = d;
    } else if (clean.cpf) delete clean.cpf; // veio mascarado: mantém o atual
  }
  if (clean.guarantorCpf !== undefined) {
    const d = onlyDigits(clean.guarantorCpf);
    if (d.length === 11) clean.guarantorCpf = d;
    else if (clean.guarantorCpf) delete clean.guarantorCpf;
  }
  if (!isAdmin(u)) delete clean.responsibleUserId;
  cl.form = { ...cl.form, ...clean };
  if (clean.responsibleUserId !== undefined) cl.responsibleUserId = clean.responsibleUserId ?? cl.responsibleUserId;
  if (form.lgpdConsent && !cl.lgpdConsentAt) cl.lgpdConsentAt = nowIso();
  cl.status = draft ? (cl.status === 'ATIVO' ? 'ATIVO' : 'RASCUNHO') : 'ATIVO';
  return clientDetail(c, cl.id);
});
on('GET', '/clients/:id/cpf', (c) => {
  const cl = findClient(c, c.params[0]);
  return { cpf: cl.form.cpf ? formatCPF(cl.form.cpf) : null, guarantorCpf: cl.form.guarantorCpf ? formatCPF(cl.form.guarantorCpf) : null };
});
on('POST', '/clients/:id/unblock', (c) => {
  const u = roles(c, 'SUPER_ADMIN');
  verifyPassword(u, c.b.password);
  const reason = String(c.b.reason ?? '').trim();
  if (reason.length < 5) throw bad('Informe o motivo do desbloqueio (mín. 5 caracteres)');
  const cl = findClient(c, c.params[0]);
  Object.assign(cl, { isBlocked: false, blockedReason: null, unblockedAt: nowIso() });
  c.t.history.unshift({ id: newId(), clientId: cl.id, userId: u.id, type: 'DESBLOQUEIO', message: `Desbloqueado por ${u.name}: ${reason}`, createdAt: nowIso() });
  return clientDetail(c, cl.id);
});
on('POST', '/clients/:id/fidelity', (c) => {
  const u = need(c);
  if (!isAdmin(u)) throw forbidden('Apenas administradores aplicam condições de fidelidade');
  const cl = findClient(c, c.params[0]);
  if (cl.classificacao !== 'BOM') throw bad('Condições de fidelidade são exclusivas para clientes BOM');
  const when = isoToBR(today());
  if (c.b.kind === 'DISCOUNT') {
    const loan = c.t.loans.find((l) => l.id === c.b.loanId && l.clientId === cl.id && l.status === 'ATIVO');
    if (!loan) throw notFound('Empréstimo ativo não encontrado');
    if (isFixedMargin(loan.schedule)) throw bad('Empréstimo com margem fixa (diária ou parcela acordada): para dar desconto use a negociação');
    const to = Number(c.b.newRatePercent);
    const from = loan.ratePercent;
    if (!(to >= 0 && to < from)) throw bad('Nova taxa deve ser menor que a atual');
    const open = loan.installments.filter((i) => i.status === 'PENDENTE').sort((a, b) => a.number - b.number);
    const rows = loan.type === 'INTEREST_ONLY' ? open.map((i) => ({ principal: i.principalCents, interest: pct(loan.saldoDevedorCents, to) })) : priceSchedule(loan.saldoDevedorCents, to, open.length);
    open.forEach((i, idx) => Object.assign(i, { principalCents: rows[idx].principal, interestCents: rows[idx].interest, originalCents: rows[idx].principal + rows[idx].interest }));
    loan.ratePercent = to;
    c.t.history.unshift({ id: newId(), clientId: cl.id, userId: u.id, type: 'DESCONTO_FIDELIDADE', message: `Desconto fidelidade aplicado por ${u.name} em ${when}: ${from}% -> ${to}% (empréstimo #${loan.code})`, createdAt: nowIso() });
  } else {
    const from = cl.form.creditLimitCents ?? 0;
    cl.form.creditLimitCents = Number(c.b.newLimitCents);
    c.t.history.unshift({ id: newId(), clientId: cl.id, userId: u.id, type: 'AUMENTO_LIMITE', message: `Limite alterado por ${u.name} em ${when}: ${formatBRL(from)} -> ${formatBRL(Number(c.b.newLimitCents))}`, createdAt: nowIso() });
  }
  return clientDetail(c, cl.id);
});
on('POST', '/clients/:id/collection-attempts', (c) => {
  const u = need(c);
  const cl = findClient(c, c.params[0]);
  const a = { id: newId(), clientId: cl.id, userId: u.id, type: String(c.b.type ?? 'OUTRO'), result: String(c.b.result ?? ''), date: nowIso() };
  c.t.attempts.unshift(a);
  return { id: a.id, date: a.date, type: a.type, result: a.result, userName: u.name };
});
on('POST', '/clients/:id/negativate', (c) => {
  const u = need(c);
  if (!isAdmin(u)) throw forbidden('Sem permissão para esta ação');
  const cl = findClient(c, c.params[0]);
  cl.negativadoEm = c.b.mark ? nowIso() : null;
  return { negativadoEm: cl.negativadoEm };
});
on('PUT', '/clients/:id/whatsapp-opt-out', (c) => {
  const cl = findClient(c, c.params[0]);
  cl.whatsappOptOut = !!c.b.optOut;
  return { whatsappOptOut: cl.whatsappOptOut };
});
on('GET', '/clients/:id/documents', (c) => (findClient(c, c.params[0]), []));
on('GET', '/clients/:id/receipts', (c) => (findClient(c, c.params[0]), []));
on('GET', '/cep/:cep', (c) => ({ cep: c.params[0], street: '', district: '', city: '', state: '', found: false, source: 'aparelho' }));

on('POST', '/clients/:id/quick-message', (c) => {
  const u = need(c);
  const t = c.t;
  const cl = findClient(c, c.params[0]);
  const tpl = quickTemplates(t).find((x) => x.id === c.b.templateId);
  if (!tpl) throw bad('Modelo de mensagem não encontrado');
  if (!cl.form.whatsapp) throw bad('Cliente sem WhatsApp cadastrado');
  const asOf = today();
  let total = 0;
  const views: { loanId: string; lenderUserId: string; id: string; status: string; diasAtraso: number; dueDate: string; originalCents: number; updatedCents: number }[] = [];
  for (const l of t.loans.filter((x) => x.clientId === cl.id && (x.status === 'ATIVO' || x.status === 'PERDA'))) {
    const eLoan = engineLoan(l);
    total += simulatePayoff(eLoan, l.installments, asOf)?.amountCents ?? 0;
    for (const i of l.installments) {
      if (c.b.loanId && l.id !== c.b.loanId) continue;
      if (c.b.installmentId && i.id !== c.b.installmentId) continue;
      const v = viewInstallment(i, eLoan, asOf);
      views.push({ loanId: l.id, lenderUserId: l.lenderUserId, id: i.id, status: i.status, diasAtraso: v.diasAtraso, dueDate: v.dueDate, originalCents: v.originalCents, updatedCents: v.updatedCents });
    }
  }
  const inst = pickMessageInstallment(views);
  const body = renderTemplate(tpl.text, {
    nome: firstName(cl.form.fullName ?? ''), valor: inst ? formatBRL(inst.originalCents) : '', vencimento: inst ? isoToBR(inst.dueDate) : '',
    valor_atualizado: inst ? formatBRL(inst.updatedCents) : formatBRL(total), dias_atraso: String(inst?.diasAtraso ?? 0),
    pix_chave: pixKeyFor(t, inst?.lenderUserId ?? u.id), fiador_nome: cl.form.guarantorName ?? '', total_aberto: formatBRL(total),
  });
  const link = waLink(cl.form.whatsapp, body);
  const id = newId();
  t.messages.unshift({ id, clientId: cl.id, loanId: inst?.loanId ?? null, installmentId: inst?.id ?? null, template: `RAPIDA:${tpl.id}`, toPhone: normalizePhone(cl.form.whatsapp), toName: cl.form.fullName ?? null, body, channel: 'LINK', status: 'LINK_GERADO', waLink: link, createdById: u.id, createdAt: nowIso() });
  t.attempts.unshift({ id: newId(), clientId: cl.id, userId: u.id, type: 'WHATSAPP', result: `WhatsApp com um toque: ${tpl.label}`, date: nowIso() });
  return { id, text: body, waLink: link, phone: normalizePhone(cl.form.whatsapp), template: tpl.label };
});
on('POST', '/clients/:id/collection-message', (c) => {
  const u = need(c);
  const t = c.t;
  const cl = findClient(c, c.params[0]);
  const target = c.b.target === 'FIADOR' ? 'FIADOR' : 'CLIENTE';
  const phone = target === 'FIADOR' ? cl.form.guarantorPhone : cl.form.whatsapp;
  if (!phone) throw bad(target === 'FIADOR' ? 'Cliente sem fiador com telefone' : 'Cliente sem WhatsApp');
  const asOf = today();
  let debt = 0, maxLate = 0;
  const loans = t.loans.filter((x) => x.clientId === cl.id && (x.status === 'ATIVO' || x.status === 'PERDA'));
  for (const l of loans) {
    debt += simulatePayoff(engineLoan(l), l.installments, asOf)?.amountCents ?? 0;
    for (const i of l.installments.filter((x) => x.status === 'PENDENTE')) maxLate = Math.max(maxLate, viewInstallment(i, engineLoan(l), asOf).diasAtraso);
  }
  const key: TemplateKey = target === 'FIADOR' ? 'D_PLUS_7_FIADOR' : 'COBRANCA_FIRME';
  const body = renderTemplate(templates(t)[key], {
    nome: target === 'FIADOR' ? (cl.form.fullName ?? '') : firstName(cl.form.fullName ?? ''), valor_atualizado: formatBRL(debt), valor: formatBRL(debt),
    dias_atraso: String(maxLate), pix_chave: pixKeyFor(t, loans[0]?.lenderUserId ?? u.id), fiador_nome: cl.form.guarantorName ?? '',
  });
  const id = newId();
  const link = waLink(phone, body);
  t.messages.unshift({ id, clientId: cl.id, loanId: null, installmentId: null, template: key, toPhone: normalizePhone(phone), toName: target === 'FIADOR' ? (cl.form.guarantorName ?? null) : (cl.form.fullName ?? null), body, channel: 'LINK', status: 'LINK_GERADO', waLink: link, createdById: u.id, createdAt: nowIso() });
  t.attempts.unshift({ id: newId(), clientId: cl.id, userId: u.id, type: target === 'FIADOR' ? 'WHATSAPP_FIADOR' : 'WHATSAPP_FIRME', result: 'Mensagem de cobrança gerada (link wa.me)', date: nowIso() });
  return { id, text: body, waLink: link, phone: normalizePhone(phone) };
});

// ---- mensagens / configurações ----
on('GET', '/messaging/config', (c) => {
  roles(c, 'ADMIN', 'SUPER_ADMIN');
  return { ...DEFAULT_WA, ...((c.t.settings['whatsapp.config'] ?? {}) as object), hasApiKey: false, hasMetaToken: false, queue: 'MEMORIA' };
});
on('PUT', '/messaging/config', (c) => {
  roles(c, 'SUPER_ADMIN');
  const { apiKey: _a, metaToken: _m, ...rest } = c.b;
  c.t.settings['whatsapp.config'] = { ...((c.t.settings['whatsapp.config'] ?? {}) as object), ...rest, provider: 'LINK' };
  return { ...DEFAULT_WA, ...(c.t.settings['whatsapp.config'] as object), hasApiKey: false, hasMetaToken: false, queue: 'MEMORIA' };
});
const listTemplates = (t: Tables) => {
  const tp = templates(t);
  return (Object.keys(DEFAULT_TEMPLATES) as TemplateKey[]).map((key) => ({ key, ...TEMPLATE_META[key], text: tp[key], isDefault: tp[key] === DEFAULT_TEMPLATES[key] }));
};
on('GET', '/messaging/templates', (c) => (need(c), listTemplates(c.t)));
on('PUT', '/messaging/templates/:key', (c) => {
  roles(c, 'SUPER_ADMIN');
  const key = c.params[0] as TemplateKey;
  if (!(key in DEFAULT_TEMPLATES)) throw bad('Template inválido');
  const cur = (c.t.settings['whatsapp.templates'] ?? {}) as Record<string, string>;
  const text = typeof c.b.text === 'string' && c.b.text.trim() ? c.b.text.trim() : DEFAULT_TEMPLATES[key];
  c.t.settings['whatsapp.templates'] = { ...cur, [key]: text };
  return listTemplates(c.t);
});
const quickDTO = (c: Ctx) => {
  const list = quickTemplates(c.t);
  return { templates: list, isDefault: JSON.stringify(list) === JSON.stringify(DEFAULT_QUICK_TEMPLATES), pixKey: pixKeyFor(c.t, need(c).id) };
};
on('GET', '/messaging/quick-templates', (c) => quickDTO(c));
on('PUT', '/messaging/quick-templates', (c) => {
  roles(c, 'SUPER_ADMIN');
  const list = c.b.templates as QuickTemplate[] | null;
  if (list?.length) c.t.settings['whatsapp.quickTemplates'] = list.map((x, i) => ({ id: x.id || `modelo-${i + 1}`, label: x.label.trim(), text: x.text.trim() }));
  else delete c.t.settings['whatsapp.quickTemplates'];
  return quickDTO(c);
});
on('GET', '/messaging/logs', (c) => {
  const u = need(c);
  const limit = Math.min(Number(c.q.limit) || 100, 500);
  return c.t.messages
    .filter((m) => (!c.q.clientId || m.clientId === c.q.clientId) && (!c.q.status || m.status === c.q.status) && (isAdmin(u) || m.createdById === u.id))
    .slice(0, limit)
    .map((m) => ({ ...m, attempts: 0, lastError: null, scheduledFor: m.createdAt, sentAt: null, client: m.clientId ? { id: m.clientId, fullName: c.t.clients.find((x) => x.id === m.clientId)?.form.fullName ?? '' } : null }));
});
on('GET', '/messaging/status', (c) => {
  need(c);
  const by: Record<string, number> = {};
  for (const m of c.t.messages) by[m.status] = (by[m.status] ?? 0) + 1;
  return { queue: 'MEMORIA', jobs: null, byStatus: by };
});
on('GET', '/backups', () => ({ backups: [], restores: [], smtpConfigured: false }));
on('GET', '/backups/settings', () => ({ enabled: false, email: '', extraEmails: [], protection: 'LINK', hasFilePassword: false }));
on('GET', '/backups/offsite', () => ({ enabled: false, endpoint: '', region: '', bucket: '', accessKeyId: '', prefix: '', hasSecret: false, hasPassword: false, filesPending: 0, last: null }));

// ---- empréstimos ----
on('POST', '/loans/preview', (c) => {
  need(c);
  const b = withDefaults(c.t, c.b as unknown as LoanBody);
  const created = engine(() => createLoanWithProjection(b));
  return { dueDate: created.dueDate, installments: created.installments.map((i) => viewInstallment(i, created.loan, b.releaseDate)), totalInterestCents: created.installments.reduce((s, i) => s + i.interestCents, 0) };
});
on('GET', '/loans/settings', (c) => (need(c), loanDefaults(c.t)));
on('PUT', '/loans/settings', (c) => {
  roles(c, 'SUPER_ADMIN');
  const raw = c.b as Partial<LoanDefaults>;
  try {
    validateLongLate(raw as never);
  } catch (e) {
    throw bad((e as Error).message);
  }
  c.t.settings['loans.defaults'] = { ...loanDefaults(c.t), ...raw, flat: { ...loanDefaults(c.t).flat, ...(raw.flat ?? {}) } };
  return loanDefaults(c.t);
});
on('GET', '/loans/credit-check', (c) => {
  const cl = findClient(c, c.q.clientId ?? '');
  const r = recomputeScore(c.t, cl.id)!;
  if (cl.status !== 'ATIVO') return { level: 'BLOCKED', title: 'Ficha incompleta', message: 'Complete a ficha do cliente (Salvar Cliente Completo) antes de emprestar.' };
  return creditLockFor(cl, r);
});
on('GET', '/loans/renegotiations/list', (c) => {
  const u = need(c);
  return c.t.renegotiations
    .filter((r) => (!c.q.clientId || r.clientId === c.q.clientId) && (isAdmin(u) || c.t.loans.find((l) => l.id === r.oldLoanId)?.lenderUserId === u.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => renegDTO(c.t, r));
});
on('POST', '/loans', (c) => {
  const u = need(c);
  const t = c.t;
  const b = withDefaults(t, c.b as unknown as LoanBody);
  const cl = findClient(c, b.clientId ?? '');
  const r = recomputeScore(t, cl.id)!;
  const lock = cl.status !== 'ATIVO' ? { level: 'BLOCKED', title: 'Ficha incompleta', message: 'Complete a ficha do cliente (Salvar Cliente Completo) antes de emprestar.' } : creditLockFor(cl, r);
  if (lock.level === 'BLOCKED') throw bad(`${lock.title}. ${lock.message}`, 'CREDIT_BLOCKED');
  if (lock.level === 'WARNING' && !b.riskAcknowledged) throw bad(`${lock.title}. ${lock.message}`, 'RISK_NOT_ACKNOWLEDGED');
  const lenderId = b.lenderUserId && isAdmin(u) ? b.lenderUserId : u.id;
  if (b.lenderUserId && !isAdmin(u) && b.lenderUserId !== u.id) throw forbidden('Operador só empresta pela própria carteira');
  const lender = userById(t, lenderId);
  if (!lender || !lender.isActive) throw notFound('Funcionário não encontrado');
  const funderId = lender.role === 'OPERATOR' ? (owner(t)?.id ?? lender.id) : lender.id;
  const created = engine(() => createLoanWithProjection(b));
  if (lender.role === 'OPERATOR') {
    if (lender.capitalDisponivel < b.principalCents) throw bad(`Capital disponível insuficiente na carteira de ${lender.name}`, 'INSUFFICIENT_CAPITAL');
    lender.capitalDisponivel -= b.principalCents;
  }
  lender.capitalEmprestado += b.principalCents;
  t.seq.loan += 1;
  const loan: LLoan = {
    id: newId(), code: t.seq.loan, clientId: cl.id, funderUserId: funderId, lenderUserId: lenderId, principalCents: b.principalCents, ratePercent: created.loan.ratePercent,
    multaDiaPercent: b.multaDiaPercent, allowAmortization: created.loan.allowAmortization ?? !!b.allowAmortization, allowLateFee: !!b.allowLateFee,
    longLateMode: b.longLateMode ?? 'OFF', longLateAfterDays: b.longLateAfterDays ?? LONG_LATE_DEFAULT_DAYS, longLatePercent: b.longLatePercent ?? 0, longLateFixedCents: b.longLateFixedCents ?? 0,
    method: b.method, type: b.type, schedule: b.schedule ?? 'PRICE', skipSundays: !!b.skipSundays, skipHolidays: !!b.skipHolidays, flatFullPayoff: b.flatFullPayoff ?? true,
    installmentsCount: b.type === 'FIXED_INSTALLMENT' ? (b.installmentsCount ?? null) : null, releaseDate: b.releaseDate, dueDate: created.dueDate, status: 'ATIVO',
    saldoDevedorCents: b.principalCents, isProjection: false, parentLoanId: null, riskAcknowledged: !!b.riskAcknowledged, notes: b.notes ?? null, quitadoEm: null,
    createdById: u.id, createdAt: nowIso(), installments: created.installments.map((i) => ({ ...i, id: newId() })),
  };
  t.loans.unshift(loan);
  t.ledger.unshift({ id: newId(), userId: lenderId, type: 'SAIDA_EMPRESTIMO', amountCents: -b.principalCents, description: `Empréstimo #${loan.code} liberado`, loanId: loan.id, paymentId: null, transferId: null, createdAt: nowIso() });
  if (!cl.responsibleUserId) cl.responsibleUserId = lenderId;
  recomputeScore(t, cl.id);
  return loanDetail(c, loan.id);
});
on('GET', '/loans', (c) => {
  const u = need(c);
  const asOf = today();
  return c.t.loans
    .filter(loanScope(u))
    .filter((l) => (!c.q.clientId || l.clientId === c.q.clientId) && (!c.q.status || l.status === c.q.status) && (!c.q.lenderUserId || l.lenderUserId === c.q.lenderUserId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((l) => loanSummary(c.t, l, asOf));
});
on('GET', '/loans/:id', (c) => loanDetail(c, c.params[0]));
on('GET', '/loans/:id/quote', (c) => {
  const l = findLoan(c, c.params[0]);
  const asOf = c.q.asOf && isValidISODate(c.q.asOf) ? c.q.asOf : today();
  return quoteLoan(engineLoan(l), l.installments, asOf);
});
on('PATCH', '/loans/:id/options', (c) => {
  roles(c, 'ADMIN', 'SUPER_ADMIN');
  const l = findLoan(c, c.params[0]);
  if (l.status !== 'ATIVO' && l.status !== 'PERDA') throw bad('Empréstimo encerrado: opções não podem mais ser alteradas');
  const b = c.b as Partial<LLoan> & { longLateFixedCents?: number };
  if (isFixedMargin(l.schedule) && b.allowAmortization) throw bad('Empréstimo com margem fixa não aceita amortização');
  const allowLateFee = b.allowLateFee ?? l.allowLateFee;
  const ll = { longLateMode: b.longLateMode ?? l.longLateMode, longLateAfterDays: b.longLateAfterDays ?? l.longLateAfterDays, longLatePercent: b.longLatePercent ?? l.longLatePercent, longLateFixedCents: b.longLateFixedCents ?? l.longLateFixedCents };
  try {
    validateLongLate(ll);
  } catch (e) {
    throw bad((e as Error).message);
  }
  Object.assign(l, ll, {
    allowAmortization: b.allowAmortization ?? l.allowAmortization,
    allowLateFee,
    multaDiaPercent: b.multaDiaPercent ?? (l.multaDiaPercent || (allowLateFee && !l.allowLateFee ? loanDefaults(c.t).multaDiaPercent : 0)),
  });
  recomputeScore(c.t, l.clientId);
  return loanDetail(c, l.id);
});
on('POST', '/loans/:id/simulate', (c) => {
  roles(c, 'ADMIN', 'SUPER_ADMIN');
  const l = findLoan(c, c.params[0]);
  if (l.status !== 'ATIVO' && l.status !== 'PERDA') throw bad('Empréstimo encerrado: nada para simular');
  const { asOf, ...changes } = c.b as Record<string, unknown>;
  return engine(() => simulateLoanChanges(engineLoan(l), l.installments, changes, typeof asOf === 'string' && isValidISODate(asOf) ? asOf : today()));
});
function renegPlan(c: Ctx) {
  const l = findLoan(c, c.params[0]);
  const b = c.b as { agreedCents: number; installmentsCount: number; method: LLoan['method']; firstDueDate: string; allowLateFee?: boolean; multaDiaPercent?: number };
  if (!(b.agreedCents > 0) || !(b.installmentsCount >= 1) || !isValidISODate(b.firstDueDate ?? '')) throw bad('Preencha valor do acordo, parcelas e 1º vencimento', 'VALIDATION');
  return { l, b, plan: engine(() => planRenegotiation(engineLoan(l), l.installments, { ...b, asOf: today() })) };
}
on('POST', '/loans/:id/renegotiate/preview', (c) => {
  roles(c, 'ADMIN', 'SUPER_ADMIN');
  const { plan } = renegPlan(c);
  return {
    debtCents: plan.debtCents, saldoDevedorCents: plan.saldoDevedorCents, agreedCents: plan.agreedCents, principalCents: plan.principalCents, revenueCents: plan.revenueCents,
    writeOffCents: plan.writeOffCents, discountCents: plan.discountCents, recoveryPercent: plan.recoveryPercent, dueDate: plan.dueDate,
    installments: plan.installments.map((i) => ({ number: i.number, dueDate: i.dueDate, valueCents: i.originalCents, principalCents: i.principalCents, interestCents: i.interestCents })),
  };
});
on('POST', '/loans/:id/renegotiate', (c) => {
  const u = roles(c, 'ADMIN', 'SUPER_ADMIN');
  verifyPassword(u, c.b.password);
  const reason = String(c.b.reason ?? '').trim();
  if (reason.length < 3) throw bad('Explique o motivo do acordo');
  const t = c.t;
  const { l, b, plan } = renegPlan(c);
  if (t.payments.some((p) => p.loanId === l.id && p.status === 'AGUARDANDO_APROVACAO')) throw conflict('Há um recibo aguardando aprovação neste empréstimo. Aprove ou rejeite antes de renegociar.', 'PENDING_PAYMENT');
  if (l.status !== 'ATIVO' && l.status !== 'PERDA') throw conflict('O empréstimo mudou enquanto você renegociava. Abra de novo e confira.', 'STALE');
  const asOf = today();
  l.status = 'RENEGOCIADO';
  l.saldoDevedorCents = 0;
  l.installments.filter((i) => i.status === 'PENDENTE').forEach((i) => (i.status = 'CANCELADA'));
  t.seq.loan += 1;
  const nl: LLoan = {
    ...l, id: newId(), code: t.seq.loan, principalCents: plan.principalCents, ratePercent: 0, multaDiaPercent: plan.loan.multaDiaPercent, allowAmortization: false,
    allowLateFee: !!plan.loan.allowLateFee, longLateMode: 'OFF', method: b.method, type: 'FIXED_INSTALLMENT', schedule: 'PRICE', installmentsCount: b.installmentsCount,
    releaseDate: asOf, dueDate: plan.dueDate, status: 'ATIVO', saldoDevedorCents: plan.principalCents, isProjection: true, parentLoanId: l.id, riskAcknowledged: true,
    notes: `Acordo da negociação emergencial do empréstimo #${l.code}. Motivo: ${reason}`, quitadoEm: null, createdById: u.id, createdAt: nowIso(),
    installments: plan.installments.map((i) => ({ ...i, id: newId(), type: 'PARCELA_FIXA', isProjection: false })),
  };
  t.loans.unshift(nl);
  const lender = userById(t, l.lenderUserId);
  if (lender) lender.capitalEmprestado -= plan.writeOffCents;
  if (plan.writeOffCents > 0)
    t.ledger.unshift({ id: newId(), userId: l.lenderUserId, type: 'PERDA_RENEGOCIACAO', amountCents: -plan.writeOffCents, description: `Empréstimo #${l.code} - prejuízo na negociação emergencial (acordo #${nl.code})`, loanId: l.id, paymentId: null, transferId: null, createdAt: nowIso() });
  t.seq.reneg += 1;
  t.renegotiations.unshift({
    id: newId(), code: t.seq.reneg, oldLoanId: l.id, newLoanId: nl.id, clientId: l.clientId, debtCents: plan.debtCents, saldoDevedorCents: plan.saldoDevedorCents, agreedCents: plan.agreedCents,
    installmentsCount: b.installmentsCount, method: b.method, firstDueDate: b.firstDueDate, writeOffCents: plan.writeOffCents, discountCents: plan.discountCents, reason, createdById: u.id, createdAt: nowIso(),
  });
  recomputeScore(t, l.clientId);
  return loanDetail(c, nl.id);
});

// ---- pagamentos ----
on('POST', '/payments', (c) => {
  const u = need(c);
  const t = c.t;
  const b = c.b as { loanId: string; type: LPayment['type']; amountCents: number; paidAt: string; installmentNumber?: number; comprovanteFileId?: string; notes?: string };
  const loan = findLoan(c, b.loanId);
  if (!(b.amountCents > 0) || !isValidISODate(b.paidAt ?? '')) throw bad('Informe valor e data do pagamento', 'VALIDATION');
  if (diffDays(b.paidAt, today()) > 0) throw bad('Data do pagamento não pode ser futura');
  if (b.paidAt < loan.releaseDate) throw bad('Data do pagamento anterior à liberação do empréstimo');
  if (t.payments.some((p) => p.loanId === loan.id && p.status === 'AGUARDANDO_APROVACAO')) throw conflict('Já existe um recibo aguardando aprovação neste empréstimo', 'PENDING_EXISTS');
  const eLoan = engineLoan(loan);
  const plan = engine(() => planPayment(eLoan, loan.installments, { type: b.type, amountCents: b.amountCents, asOf: b.paidAt, installmentNumber: b.installmentNumber }));
  const expected = b.type === 'AMORTIZACAO' ? b.amountCents : expectedAmount(eLoan, loan.installments, b.type, b.paidAt);
  const p: LPayment = {
    id: newId(), loanId: loan.id, installmentNumber: plan.installmentNumber, type: b.type, status: 'AGUARDANDO_APROVACAO', valueCents: b.amountCents, expectedValueCents: expected,
    paidAt: b.paidAt, comprovanteFileId: b.comprovanteFileId ?? null, notes: b.notes ?? null, createdById: u.id, approvedById: null, approvedAt: null, rejectionReason: null,
    allocation: null, resultMessage: null, createdAt: nowIso(),
  };
  t.payments.unshift(p);
  notifyAdmins(t, 'Recibo aguardando aprovação', `${u.name} lançou ${b.type} de ${formatBRL(b.amountCents)} - ${t.clients.find((x) => x.id === loan.clientId)?.form.fullName ?? ''}`);
  return paymentDTO(t, p);
});
on('GET', '/payments', (c) => {
  const u = need(c);
  return c.t.payments
    .filter((p) => (isAdmin(u) || c.t.loans.find((l) => l.id === p.loanId)?.lenderUserId === u.id) && (!c.q.status || p.status === c.q.status) && (!c.q.loanId || p.loanId === c.q.loanId))
    .map((p) => paymentDTO(c.t, p));
});
on('POST', '/payments/:id/approve', (c) => {
  const u = roles(c, 'ADMIN', 'SUPER_ADMIN');
  verifyPassword(u, c.b.password);
  const t = c.t;
  const p = t.payments.find((x) => x.id === c.params[0]);
  if (!p) throw notFound('Pagamento não encontrado');
  if (p.status !== 'AGUARDANDO_APROVACAO') throw conflict('Este recibo já foi processado');
  if (p.createdById === u.id && u.role !== 'SUPER_ADMIN') throw forbidden('Você não pode aprovar o próprio lançamento', 'SELF_APPROVAL');
  const loan = t.loans.find((l) => l.id === p.loanId)!;
  const plan = engine(() => planPayment(engineLoan(loan), loan.installments, { type: p.type, amountCents: p.valueCents, asOf: p.paidAt }));
  for (const upd of plan.updates) {
    const inst = loan.installments.find((i) => i.number === upd.number);
    if (inst) Object.assign(inst, upd.changes);
  }
  for (const cr of plan.creates) loan.installments.push({ ...cr, id: newId() });
  const lc = plan.loanChanges;
  if (lc.saldoDevedorCents !== undefined) loan.saldoDevedorCents = lc.saldoDevedorCents;
  loan.status = lc.status ?? (loan.status === 'PERDA' ? 'ATIVO' : loan.status);
  if (lc.quitadoEm) loan.quitadoEm = lc.quitadoEm;
  const a = plan.allocation;
  const revenue = a.interestCents + a.fineCents + a.extraCents;
  const lender = userById(t, loan.lenderUserId)!;
  const isOperator = lender.role === 'OPERATOR';
  const commission = isOperator ? Math.round((revenue * lender.commissionPercent) / 100) : 0;
  lender.recebidoClientes += p.valueCents;
  lender.capitalEmprestado -= a.principalCents;
  if (isOperator) {
    if (lender.revolving) {
      lender.capitalDisponivel += a.principalCents;
      lender.paraRepassar += revenue;
    } else lender.paraRepassar += revenue + a.principalCents;
    lender.comissaoAPagar += commission;
  } else lender.capitalDisponivel += p.valueCents;
  const tag = `Empréstimo #${loan.code}`;
  const led = (type: string, amountCents: number, description: string) => t.ledger.unshift({ id: newId(), userId: lender.id, type, amountCents, description, loanId: loan.id, paymentId: p.id, transferId: null, createdAt: nowIso() });
  const longLate = a.longLateCents ?? 0;
  if (a.principalCents) led('ENTRADA_PRINCIPAL', a.principalCents, `${tag} - principal`);
  if (a.interestCents + a.extraCents) led('ENTRADA_JUROS', a.interestCents + a.extraCents, `${tag} - juros`);
  if (a.fineCents - longLate) led('ENTRADA_MULTA', a.fineCents - longLate, `${tag} - multa por atraso`);
  if (longLate) led('ENTRADA_MULTA', longLate, `${tag} - cobrança por atraso longo`);
  if (commission) led('COMISSAO', commission, `${tag} - comissão ${lender.commissionPercent}% sobre juros/multa (a receber do dono)`);
  Object.assign(p, {
    status: 'APROVADO', approvedById: u.id, approvedAt: nowIso(), installmentNumber: plan.installmentNumber ?? p.installmentNumber, resultMessage: plan.message,
    allocation: { principalCents: a.principalCents, interestCents: a.interestCents, fineCents: a.fineCents, longLateCents: longLate, extraCents: a.extraCents, commissionCents: commission },
  });
  const cl = t.clients.find((x) => x.id === loan.clientId);
  if (cl) cl.lastPaymentAt = p.paidAt;
  recomputeScore(t, loan.clientId);
  return paymentDTO(t, p);
});
on('POST', '/payments/:id/reject', (c) => {
  const u = roles(c, 'ADMIN', 'SUPER_ADMIN');
  const reason = String(c.b.reason ?? '').trim();
  if (reason.length < 3) throw bad('Informe o motivo da rejeição');
  const p = c.t.payments.find((x) => x.id === c.params[0]);
  if (!p || p.status !== 'AGUARDANDO_APROVACAO') throw conflict('Este recibo já foi processado');
  Object.assign(p, { status: 'REJEITADO', rejectionReason: reason, approvedById: u.id, approvedAt: nowIso() });
  return paymentDTO(c.t, p);
});

// ---- carteira e repasses ----
function transferDTO(t: Tables, x: LTransfer) {
  return {
    id: x.id, type: x.type, status: x.status, valueCents: x.valueCents, notes: x.notes, from: ref(userById(t, x.fromUserId))!, to: ref(userById(t, x.toUserId))!,
    approvedBy: ref(x.approvedById ? userById(t, x.approvedById) : null), approvedAt: x.approvedAt, rejectionReason: x.rejectionReason, createdAt: x.createdAt,
  };
}
function settle(t: Tables, x: LTransfer, approverId: string) {
  const from = userById(t, x.fromUserId)!;
  const to = userById(t, x.toUserId)!;
  const v = x.valueCents;
  const desc = (s: string) => `${s} - ${formatBRL(v)}${x.notes ? ` (${x.notes})` : ''}`;
  const led = (userId: string, amountCents: number, d: string) => t.ledger.unshift({ id: newId(), userId, type: x.type, amountCents, description: desc(d), loanId: null, paymentId: null, transferId: x.id, createdAt: nowIso() });
  if (x.type === 'REPASSE_CAPITAL') {
    to.capitalDisponivel += v;
    from.capitalDisponivel -= v;
    led(to.id, v, 'Capital recebido do dono');
    led(from.id, -v, 'Capital repassado ao funcionário');
  } else if (x.type === 'REPASSE_LUCRO' || x.type === 'DEVOLUCAO_CAPITAL') {
    const field = x.type === 'REPASSE_LUCRO' ? 'paraRepassar' : 'capitalDisponivel';
    if (from[field] < v) throw bad('Saldo insuficiente na carteira do funcionário para este repasse');
    from[field] -= v;
    to.capitalDisponivel += v;
    const label = x.type === 'REPASSE_LUCRO' ? 'Repasse para o dono' : 'Devolução de capital ao dono';
    led(from.id, -v, label);
    led(to.id, v, `${label} recebido`);
  } else {
    if (to.comissaoAPagar < v) throw bad('Valor maior que a comissão a pagar');
    to.comissaoAPagar -= v;
    from.capitalDisponivel -= v;
    led(to.id, v, 'Comissão recebida');
    led(from.id, -v, 'Comissão paga');
  }
  Object.assign(x, { status: 'APROVADO', approvedById: approverId, approvedAt: nowIso() });
}
on('GET', '/wallets', (c) => {
  const u = need(c);
  return c.t.users.filter((x) => (isAdmin(u) ? x.role === 'OPERATOR' : x.id === u.id)).sort((a, b) => a.name.localeCompare(b.name)).map(userDTO);
});
on('GET', '/ledger', (c) => {
  const u = need(c);
  const target = isAdmin(u) && c.q.userId ? c.q.userId : u.id;
  return c.t.ledger.filter((r) => r.userId === target).slice(0, 200).map((r) => ({ id: r.id, type: r.type, amountCents: r.amountCents, description: r.description, createdAt: r.createdAt, loanId: r.loanId, paymentId: r.paymentId, transferId: r.transferId }));
});
on('POST', '/transfers', (c) => {
  const u = need(c);
  const t = c.t;
  const b = c.b as { type: LTransfer['type']; valueCents: number; toUserId?: string; notes?: string };
  if (!(b.valueCents > 0)) throw bad('Informe o valor', 'VALIDATION');
  const own = owner(t);
  if (!own) throw notFound('Dono (Super Admin) não cadastrado');
  const x: LTransfer = { id: newId(), fromUserId: u.id, toUserId: own.id, valueCents: b.valueCents, type: b.type, status: 'AGUARDANDO_APROVACAO', notes: b.notes ?? null, approvedById: null, approvedAt: null, rejectionReason: null, createdAt: nowIso() };
  if (b.type === 'REPASSE_CAPITAL' || b.type === 'PAGAMENTO_COMISSAO') {
    if (u.role !== 'SUPER_ADMIN') throw forbidden('Só o dono repassa capital ou paga comissão');
    const to = b.toUserId ? userById(t, b.toUserId) : null;
    if (!to || to.role !== 'OPERATOR') throw bad('Destino deve ser um funcionário (OPERATOR)');
    x.toUserId = to.id;
    t.transfers.unshift(x);
    settle(t, x, u.id);
    return transferDTO(t, x);
  }
  if (u.role !== 'OPERATOR') throw forbidden('Repasse para o dono é feito pelo funcionário');
  const available = b.type === 'REPASSE_LUCRO' ? u.paraRepassar : u.capitalDisponivel;
  const pending = t.transfers.filter((y) => y.fromUserId === u.id && y.type === b.type && y.status === 'AGUARDANDO_APROVACAO').reduce((s, y) => s + y.valueCents, 0);
  if (b.valueCents + pending > available) throw bad(`Valor acima do disponível (${formatBRL(available - pending)} considerando repasses pendentes)`);
  t.transfers.unshift(x);
  notifyAdmins(t, 'Repasse aguardando aprovação', `${u.name} solicitou ${b.type === 'REPASSE_LUCRO' ? 'repasse' : 'devolução de capital'} de ${formatBRL(b.valueCents)}`);
  return transferDTO(t, x);
});
on('GET', '/transfers', (c) => {
  const u = need(c);
  return c.t.transfers.filter((x) => (isAdmin(u) || x.fromUserId === u.id || x.toUserId === u.id) && (!c.q.status || x.status === c.q.status)).map((x) => transferDTO(c.t, x));
});
on('POST', '/transfers/:id/approve', (c) => {
  const u = roles(c, 'ADMIN', 'SUPER_ADMIN');
  verifyPassword(u, c.b.password);
  const x = c.t.transfers.find((y) => y.id === c.params[0]);
  if (!x || x.status !== 'AGUARDANDO_APROVACAO') throw conflict('Repasse já processado ou inexistente');
  if (x.fromUserId === u.id) throw forbidden('Você não pode aprovar o próprio repasse');
  settle(c.t, x, u.id);
  return transferDTO(c.t, x);
});
on('POST', '/transfers/:id/reject', (c) => {
  const u = roles(c, 'ADMIN', 'SUPER_ADMIN');
  const reason = String(c.b.reason ?? '').trim();
  if (reason.length < 3) throw bad('Informe o motivo');
  const x = c.t.transfers.find((y) => y.id === c.params[0]);
  if (!x || x.status !== 'AGUARDANDO_APROVACAO') throw conflict('Repasse já processado ou inexistente');
  Object.assign(x, { status: 'REJEITADO', rejectionReason: reason, approvedById: u.id, approvedAt: nowIso() });
  return transferDTO(c.t, x);
});
/** Comprovante no modo teste: a foto fica no aparelho; aqui só registramos um identificador. */
on('POST', '/files', (c) => (need(c), { id: newId(), originalName: 'comprovante', mimeType: 'image/jpeg', size: 0 }));
on('GET', '/files/:id/url', () => {
  throw bad(SERVER_ONLY);
});

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------
let booted = false;

/** Chama uma rota por dentro (usado para criar os exemplos pelas mesmas regras do app). */
function callAs(t: Tables, method: string, path: string, body: Record<string, unknown>, userId: string): Record<string, unknown> {
  for (const [m, re, h] of routes) {
    if (m !== method) continue;
    const match = re.exec(path);
    if (!match) continue;
    return h({ t, u: userById(t, userId), q: {}, b: body, params: match.slice(1) }) as Record<string, unknown>;
  }
  throw new LocalError(404, `Rota ${method} ${path} inexistente`);
}

/** Primeira vez: cria o dono de teste e exemplos. Depois: roda a rotina diária (score/PERDA). */
export async function bootLocal() {
  const t = await loadDb();
  if (!t.users.length) {
    const ownerUser: LUser = {
      id: newId(), name: TEST_OWNER.name, email: TEST_OWNER.email, phone: null, pixKey: null, pass: passHash(TEST_OWNER.password), role: 'SUPER_ADMIN', isActive: true,
      commissionPercent: 0, revolving: true, capitalDisponivel: 0, capitalEmprestado: 0, comissaoAPagar: 0, paraRepassar: 0, recebidoClientes: 0, createdAt: nowIso(),
    };
    t.users.push(ownerUser);
    const before = snapshot();
    try {
      seedDemo((m, p, b, uid) => callAs(t, m, p, b, uid), ownerUser.id, today());
    } catch (e) {
      // exemplos são opcionais: se algo falhar, fica só o dono de teste
      console.warn('[modo teste] exemplos não criados', e);
      restore(before);
    }
    await saveDb();
  }
  const cur = await loadDb();
  if (!booted) {
    booted = true;
    dailyRoutine(cur);
    await saveDb(['clients', 'loans', 'history', 'notifications']);
  }
  return cur;
}

export async function localRequest(method: string, path: string, query: Record<string, unknown> | undefined, body: unknown, token: string | null): Promise<unknown> {
  const t = await bootLocal();
  const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
  const qs: Q = {};
  const inline = path.includes('?') ? new URLSearchParams(path.split('?')[1]) : null;
  inline?.forEach((v, k) => (qs[k] = v));
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') qs[k] = String(v);
  const uid = token?.startsWith('local:') ? token.slice(6) : null;
  const u = uid ? (t.users.find((x) => x.id === uid && x.isActive) ?? null) : null;
  if (uid && !u) throw new LocalError(401, 'Sessão expirada. Faça login novamente');
  const decoded = clean.split('/').map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  }).join('/');
  for (const [m, re, h] of routes) {
    if (m !== method) continue;
    const match = re.exec(decoded);
    if (!match) continue;
    const ctx: Ctx = { t, u, q: qs, b: (body && typeof body === 'object' ? body : {}) as Record<string, unknown>, params: match.slice(1) };
    if (method === 'GET') return h(ctx);
    // alterações: tudo ou nada (como uma transação do banco)
    const before = snapshot();
    try {
      const out = h(ctx);
      await saveDb();
      return out;
    } catch (e) {
      restore(before);
      throw e;
    }
  }
  if (/^\/(backups|messaging\/(scan|test)|documents|receipts)/.test(decoded) || /\/(documents|receipts)$/.test(decoded) || /\.pdf$/.test(decoded)) throw bad(SERVER_ONLY, 'SERVER_ONLY');
  if (/^\/messaging\/[^/]+\/retry$/.test(decoded)) throw bad(SERVER_ONLY, 'SERVER_ONLY');
  throw new LocalError(404, 'Função não disponível no modo teste');
}
