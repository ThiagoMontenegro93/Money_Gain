/** Cobrança com um toque: modelos prontos editáveis e mensagem pronta para o WhatsApp do cliente. */
import { beforeAll, describe, expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const PASS = 'Lend@2026';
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
const cpfGen = () => {
  const d = String(Date.now()).slice(-9).split('').map(Number);
  const c = (l: number) => { let s = 0; for (let i = 0; i < l; i++) s += d[i] * (l + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
  d.push(c(9)); d.push(c(10));
  return d.join('');
};

let owner: string;
let carlos: string;
let clientId: string;
let loanId: string;
beforeAll(async () => {
  owner = (await ok(null, 'POST', '/auth/login', { email: 'thiago@lendcontrol.app', password: PASS })).accessToken;
  carlos = (await ok(null, 'POST', '/auth/login', { email: 'carlos@lendcontrol.app', password: PASS })).accessToken;
  await ok(owner, 'PUT', '/messaging/quick-templates', { templates: null });
  const cl = await ok(carlos, 'POST', '/clients', { form: {
    fullName: 'Marina Cobrança Rápida', cpf: cpfGen(), birthDate: '1991-02-10', whatsapp: '(21) 98765-4321',
    cep: '20745-000', street: 'Rua B', number: '1', district: 'Centro', city: 'Rio de Janeiro', state: 'RJ',
    pixKey: 'marina@email.com', pixType: 'EMAIL', emergencyName: 'Ana', emergencyRelation: 'MAE', emergencyPhone1: '(21) 97777-0000',
    hasGuarantor: false, lgpdConsent: true,
  } });
  clientId = cl.id;
  const me = await ok(carlos, 'GET', '/auth/me');
  await ok(owner, 'POST', '/transfers', { type: 'REPASSE_CAPITAL', toUserId: me.id, valueCents: 200000, notes: 'teste cobrança rápida' });
  const d = new Date(); d.setMonth(d.getMonth() - 1); d.setDate(d.getDate() - 5);
  const release = d.toISOString().slice(0, 10);
  loanId = (await ok(carlos, 'POST', '/loans', { clientId, type: 'INTEREST_ONLY', method: 'MONTHLY', principalCents: 100000, ratePercent: 10, multaDiaPercent: 1, releaseDate: release, riskAcknowledged: true })).id;
});

describe('Cobrança com um toque', () => {
  it('lista os modelos prontos (sem ameaça) e a chave PIX de quem está logado', async () => {
    const r = await ok(carlos, 'GET', '/messaging/quick-templates');
    expect(r.isDefault).toBe(true);
    expect(r.templates.map((t: Json) => t.id)).toEqual(expect.arrayContaining(['lembrete', 'vence-hoje', 'atrasada', 'acordo']));
    expect(typeof r.pixKey).toBe('string');
  });

  it('um toque monta a mensagem da parcela atrasada e devolve o link do WhatsApp do cliente', async () => {
    const r = await ok(carlos, 'POST', `/clients/${clientId}/quick-message`, { templateId: 'atrasada' });
    expect(r.waLink).toMatch(/^https:\/\/wa\.me\/5521987654321\?text=/);
    expect(r.text).toMatch(/^Olá Marina\. A parcela que venceu em \d{2}\/\d{2}\/\d{4} ainda está em aberto, com [1-9]\d* dia\(s\) de atraso\. Valor atualizado hoje: R\$/);
    expect(r.text).not.toMatch(/\{\w+\}/);
    const detail = await ok(carlos, 'GET', `/clients/${clientId}`);
    expect(detail.collectionAttempts.some((a: Json) => a.type === 'WHATSAPP' && a.result.includes('Parcela atrasada'))).toBe(true);
    const logs = await ok(carlos, 'GET', `/messaging/logs?clientId=${clientId}`);
    expect(logs[0]).toMatchObject({ template: 'RAPIDA:atrasada', status: 'LINK_GERADO' });
  });

  it('acordo usa o total em aberto; modelo inexistente dá erro claro', async () => {
    const r = await ok(carlos, 'POST', `/clients/${clientId}/quick-message`, { templateId: 'acordo', loanId });
    expect(r.text).toMatch(/O total em aberto hoje é R\$ [\d.]+,\d{2}/);
    const bad = await call(carlos, 'POST', `/clients/${clientId}/quick-message`, { templateId: 'nao-existe' });
    expect(bad.status).toBe(400);
  });

  it('só o dono edita os modelos; edição vale na hora; restaurar volta aos prontos', async () => {
    const list = (await ok(owner, 'GET', '/messaging/quick-templates')).templates;
    expect((await call(carlos, 'PUT', '/messaging/quick-templates', { templates: list })).status).toBe(403);
    const mine = [...list, { id: 'visita', label: '🏠 Aviso de visita', text: 'Oi {nome}, passo aí amanhã para conversarmos sobre {valor_atualizado}.' }];
    const saved = await ok(owner, 'PUT', '/messaging/quick-templates', { templates: mine });
    expect(saved.isDefault).toBe(false);
    const r = await ok(carlos, 'POST', `/clients/${clientId}/quick-message`, { templateId: 'visita' });
    expect(r.text).toMatch(/^Oi Marina, passo aí amanhã para conversarmos sobre R\$/);
    expect((await call(owner, 'PUT', '/messaging/quick-templates', { templates: [{ id: 'x', label: '', text: 'abc' }] })).status).toBe(400);
    const back = await ok(owner, 'PUT', '/messaging/quick-templates', { templates: null });
    expect(back.isDefault).toBe(true);
  });

  it('funcionário não cobra cliente de outra carteira', async () => {
    const gestorList = await ok(owner, 'GET', '/clients');
    const other = gestorList.items.find((c: Json) => c.responsible?.name && c.responsible.name !== 'Carlos' && c.id !== clientId);
    if (!other) return;
    expect([403, 404]).toContain((await call(carlos, 'POST', `/clients/${other.id}/quick-message`, { templateId: 'lembrete' })).status);
  });
});
