/**
 * Modo teste no aparelho: "banco" local em JSON guardado no próprio celular (AsyncStorage / localStorage).
 * Cada tabela fica numa chave separada (lc.local.<tabela>) para não estourar o limite por item do Android.
 * Valores em centavos, datas em ISO (AAAA-MM-DD) e horários em ISO completo.
 */
import type { ClientForm, EngineInstallment, InstallmentType, LoanMethod, LoanStatus, LoanType, LongLateMode, ScheduleMode } from '@lendcontrol/core';
import { kvGet, kvKeys, kvRemove, kvSet } from '../offline/kv';

export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR';

export interface LUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  pixKey: string | null;
  pass: string;
  role: Role;
  isActive: boolean;
  commissionPercent: number;
  revolving: boolean;
  capitalDisponivel: number;
  capitalEmprestado: number;
  comissaoAPagar: number;
  paraRepassar: number;
  recebidoClientes: number;
  createdAt: string;
}

export interface LClient {
  id: string;
  status: 'RASCUNHO' | 'ATIVO' | 'INATIVO';
  /** Ficha como o app envia; CPF guardado só com dígitos. */
  form: Partial<ClientForm>;
  responsibleUserId: string | null;
  score: number;
  classificacao: 'BOM' | 'REGULAR' | 'RUIM' | 'PERDA';
  pontualidade: number | null;
  diasSemPagar: number;
  lastPaymentAt: string | null;
  isBlocked: boolean;
  blockedReason: string | null;
  unblockedAt: string | null;
  whatsappOptOut: boolean;
  negativadoEm: string | null;
  lgpdConsentAt: string | null;
  createdAt: string;
}

export type LInstallment = EngineInstallment & { id: string; type: InstallmentType };

export interface LLoan {
  id: string;
  code: number;
  clientId: string;
  funderUserId: string;
  lenderUserId: string;
  principalCents: number;
  ratePercent: number;
  multaDiaPercent: number;
  allowAmortization: boolean;
  allowLateFee: boolean;
  longLateMode: LongLateMode;
  longLateAfterDays: number;
  longLatePercent: number;
  longLateFixedCents: number;
  method: LoanMethod;
  type: LoanType;
  schedule: ScheduleMode;
  skipSundays: boolean;
  skipHolidays: boolean;
  flatFullPayoff: boolean;
  installmentsCount: number | null;
  releaseDate: string;
  dueDate: string;
  status: LoanStatus;
  saldoDevedorCents: number;
  isProjection: boolean;
  parentLoanId: string | null;
  riskAcknowledged: boolean;
  notes: string | null;
  quitadoEm: string | null;
  createdById: string;
  createdAt: string;
  installments: LInstallment[];
}

export interface LPayment {
  id: string;
  loanId: string;
  installmentNumber: number | null;
  type: 'JUROS' | 'QUITACAO' | 'AMORTIZACAO' | 'PARCELA';
  status: 'AGUARDANDO_APROVACAO' | 'APROVADO' | 'REJEITADO';
  valueCents: number;
  expectedValueCents: number | null;
  paidAt: string;
  comprovanteFileId: string | null;
  notes: string | null;
  createdById: string;
  approvedById: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  allocation: { principalCents: number; interestCents: number; fineCents: number; longLateCents: number; extraCents: number; commissionCents: number } | null;
  resultMessage: string | null;
  createdAt: string;
}

export interface LTransfer {
  id: string;
  fromUserId: string;
  toUserId: string;
  valueCents: number;
  type: 'REPASSE_CAPITAL' | 'REPASSE_LUCRO' | 'DEVOLUCAO_CAPITAL' | 'PAGAMENTO_COMISSAO';
  status: 'AGUARDANDO_APROVACAO' | 'APROVADO' | 'REJEITADO';
  notes: string | null;
  approvedById: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

export interface LLedger {
  id: string;
  userId: string;
  type: string;
  amountCents: number;
  description: string;
  loanId: string | null;
  paymentId: string | null;
  transferId: string | null;
  createdAt: string;
}

export interface LReneg {
  id: string;
  code: number;
  oldLoanId: string;
  newLoanId: string;
  clientId: string;
  debtCents: number;
  saldoDevedorCents: number;
  agreedCents: number;
  installmentsCount: number;
  method: LoanMethod;
  firstDueDate: string;
  writeOffCents: number;
  discountCents: number;
  reason: string;
  createdById: string;
  createdAt: string;
}

export interface LHistory { id: string; clientId: string; userId: string | null; type: string; message: string; createdAt: string }
export interface LAttempt { id: string; clientId: string; userId: string; type: string; result: string; date: string }
export interface LMessage {
  id: string; clientId: string | null; loanId: string | null; installmentId: string | null; template: string; toPhone: string; toName: string | null;
  body: string; channel: string; status: string; waLink: string | null; createdById: string | null; createdAt: string;
}
export interface LNotification { id: string; userId: string | null; role: Role | null; title: string; message: string; readAt: string | null; createdAt: string }

export interface Tables {
  users: LUser[];
  clients: LClient[];
  loans: LLoan[];
  payments: LPayment[];
  transfers: LTransfer[];
  ledger: LLedger[];
  renegotiations: LReneg[];
  history: LHistory[];
  attempts: LAttempt[];
  messages: LMessage[];
  notifications: LNotification[];
  settings: Record<string, unknown>;
  seq: { loan: number; reneg: number };
}

const PREFIX = 'lc.local.';
const NAMES: (keyof Tables)[] = ['users', 'clients', 'loans', 'payments', 'transfers', 'ledger', 'renegotiations', 'history', 'attempts', 'messages', 'notifications', 'settings', 'seq'];

const empty = (): Tables => ({
  users: [], clients: [], loans: [], payments: [], transfers: [], ledger: [], renegotiations: [], history: [], attempts: [], messages: [], notifications: [],
  settings: {}, seq: { loan: 0, reneg: 0 },
});

let db: Tables | null = null;
let loading: Promise<Tables> | null = null;

export async function loadDb(): Promise<Tables> {
  if (db) return db;
  if (!loading)
    loading = (async () => {
      const t = empty();
      for (const n of NAMES) {
        const raw = await kvGet(PREFIX + n);
        if (raw) {
          try {
            (t as unknown as Record<string, unknown>)[n] = JSON.parse(raw);
          } catch {
            /* tabela corrompida: começa vazia */
          }
        }
      }
      db = t;
      return t;
    })();
  return loading;
}

/** Grava as tabelas alteradas. Só grava depois de a operação inteira dar certo (sem meio-termo). */
export async function saveDb(changed: (keyof Tables)[] = NAMES) {
  if (!db) return;
  for (const n of new Set(changed)) {
    const ok = await kvSet(PREFIX + n, JSON.stringify(db[n]));
    if (!ok) throw new Error('Sem espaço no aparelho para gravar os dados de teste');
  }
}

/** Apaga todos os dados do modo teste. */
export async function wipeDb() {
  await kvRemove(await kvKeys(PREFIX));
  db = null;
  loading = null;
}

export function snapshot(): string {
  return JSON.stringify(db ?? empty());
}
export function restore(json: string) {
  db = JSON.parse(json) as Tables;
}

let n = 0;
export const newId = () => `l${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const nowIso = () => new Date().toISOString();
