/**
 * Dados iniciais do modo teste: dono de teste, um funcionário e clientes de exemplo cobrindo as modalidades
 * (parcela fixa acordada, parcelas com juros, só juros e diária). Tudo passa pelas mesmas rotas que o app usa,
 * então carteiras, caixa e score ficam coerentes.
 */
import { addDays } from '@lendcontrol/core';

export const TEST_OWNER = { name: 'Dono (teste)', email: 'dono@teste.app', password: '12345678' };
export const TEST_OPERATOR = { name: 'Funcionário (teste)', email: 'func@teste.app', password: '12345678' };

type Call = (method: string, path: string, body: Record<string, unknown>, userId: string) => Record<string, unknown>;

/** CPF válido (com dígitos verificadores) a partir de 9 dígitos. */
export function cpfFrom(base: string) {
  const d = base.split('').map(Number);
  for (const len of [9, 10]) {
    let s = 0;
    for (let i = 0; i < len; i++) s += d[i] * (len + 1 - i);
    const r = (s * 10) % 11;
    d.push(r === 10 ? 0 : r);
  }
  return d.join('');
}

const form = (name: string, cpfBase: string, phone: string) => ({
  fullName: name,
  cpf: cpfFrom(cpfBase),
  birthDate: '1990-05-20',
  whatsapp: phone,
  cep: '20040-020',
  street: 'Rua de Exemplo',
  number: '100',
  district: 'Centro',
  city: 'Rio de Janeiro',
  state: 'RJ',
  pixKey: `${cpfBase}@exemplo.app`,
  pixType: 'EMAIL',
  emergencyName: 'Contato de exemplo',
  emergencyRelation: 'MAE',
  emergencyPhone1: '(21) 97777-0000',
  hasGuarantor: false,
  lgpdConsent: true,
});

export function seedDemo(call: Call, ownerId: string, today: string) {
  const op = call('POST', '/users', { name: TEST_OPERATOR.name, email: TEST_OPERATOR.email, password: TEST_OPERATOR.password, role: 'OPERATOR', commissionPercent: 30 }, ownerId);
  const opId = String(op.id);
  call('POST', '/transfers', { type: 'REPASSE_CAPITAL', valueCents: 300000, toUserId: opId, notes: 'Capital inicial de teste' }, ownerId);

  const client = (name: string, cpfBase: string, phone: string, by: string) => String(call('POST', '/clients', { form: form(name, cpfBase, phone) }, by).id);
  const ana = client('Ana Souza (exemplo)', '111444777', '(21) 99111-1111', ownerId);
  const bruno = client('Bruno Lima (exemplo)', '222555888', '(21) 99222-2222', ownerId);
  const carla = client('Carla Dias (exemplo)', '333666999', '(21) 99333-3333', opId);
  const diego = client('Diego Rocha (exemplo)', '123456780', '(21) 99444-4444', ownerId);

  // 1) Parcela fixa acordada: empresta R$ 1.000 e recebe 5x R$ 300 em datas combinadas (lucro R$ 500).
  const dueDates = [1, 2, 3, 4, 5].map((m) => addDays(today, 30 * m));
  call('POST', '/loans', {
    clientId: ana, type: 'FIXED_INSTALLMENT', schedule: 'AGREED', method: 'MONTHLY', principalCents: 100000, ratePercent: 0, installmentCents: 30000,
    installmentsCount: 5, releaseDate: today, dueDates, allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true, notes: 'Exemplo: parcela fixa acordada',
  }, ownerId);

  // 2) Parcelas com juros (Price), liberado há 70 dias: tem parcela em atraso para testar cobrança e negociação.
  call('POST', '/loans', {
    clientId: bruno, type: 'FIXED_INSTALLMENT', schedule: 'PRICE', method: 'MONTHLY', principalCents: 200000, ratePercent: 10, installmentsCount: 6,
    releaseDate: addDays(today, -70), allowLateFee: true, multaDiaPercent: 1, riskAcknowledged: true, notes: 'Exemplo: parcelas em atraso',
  }, ownerId);

  // 3) Só juros, emprestado pelo funcionário, com um pagamento aguardando aprovação do dono.
  const carlaLoan = call('POST', '/loans', {
    clientId: carla, type: 'INTEREST_ONLY', method: 'MONTHLY', principalCents: 50000, ratePercent: 20, releaseDate: today, riskAcknowledged: true,
    notes: 'Exemplo: só juros (funcionário)',
  }, opId);
  call('POST', '/payments', { loanId: carlaLoan.id, type: 'JUROS', amountCents: 10000, paidAt: today, notes: 'Exemplo: aprove em Aprovações' }, opId);

  // 4) Diária com margem fixa: R$ 500 em 20 diárias de R$ 30.
  call('POST', '/loans', {
    clientId: diego, type: 'FIXED_INSTALLMENT', schedule: 'FLAT', method: 'DAILY', principalCents: 50000, ratePercent: 0, installmentCents: 3000,
    installmentsCount: 20, releaseDate: today, allowLateFee: false, riskAcknowledged: true, notes: 'Exemplo: diária',
  }, ownerId);
}
