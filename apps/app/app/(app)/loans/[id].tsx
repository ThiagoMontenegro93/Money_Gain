import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { brDateToISO, chargePeriod, describeChargePeriod, isoToBR, LoanMethod, LoanQuote, METHOD_LABEL, todayISO } from '@lendcontrol/core';
import { api } from '@/api';
import { errorMessage } from '@/api/http';
import type { LoanDetail, PaymentType } from '@/api/types';
import { FileSlot } from '@/components/FileSlot';
import { InstallmentTimeline } from '@/components/InstallmentTimeline';
import { describeLongLate, draftFromLongLate, LongLateDraft, LongLateEditor, longLateFromDraft } from '@/components/LongLateEditor';
import { PaymentList } from '@/components/PaymentList';
import { RenegotiationModal } from '@/components/RenegotiationModal';
import { SimulationModal } from '@/components/SimulationModal';
import { Screen } from '@/components/Screen';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, Checkbox, ErrorState, InlineError, Input, KV, Loading, Modal, MoneyInput, Notice, ScoreBadge, Segmented, StatusChip, Stack } from '@/components/ui';
import { useAsync } from '@/hooks/useAsync';
import { useAuth } from '@/auth/AuthContext';
import { QuickWhatsApp } from '@/components/QuickWhatsApp';
import { QUEUED_MESSAGE, submitOrQueue, useOutbox } from '@/offline/outbox';
import { useLayout } from '@/hooks/useLayout';
import { colors } from '@/theme';
import { brl, dateBR, LOAN_STATUS_LABEL, LOAN_TYPE_LABEL, PAYMENT_TYPE_LABEL, rateLabel } from '@/utils/format';

function suggested(q: LoanQuote | null, t: PaymentType): number | null {
  if (!q) return null;
  if (t === 'JUROS') return q.interestOnlyCents;
  if (t === 'PARCELA') return q.installmentCents;
  if (t === 'QUITACAO') return q.payoff?.amountCents ?? null;
  return null;
}

function QuoteBox({ q }: { q: LoanQuote }) {
  return (
    <View style={styles.kvRow}>
      {q.next ? <KV k="Próxima parcela" v={`#${q.next.number} · ${dateBR(q.next.dueDate)}`} /> : null}
      {q.interestOnlyCents != null ? <KV k="Pagar só juros" v={brl(q.interestOnlyCents)} /> : null}
      {q.installmentCents != null ? <KV k="Valor da parcela" v={brl(q.installmentCents)} /> : null}
      {q.payoff ? <KV k="Quitação total" v={<Text style={{ color: '#6EE7B7', fontWeight: '900', fontSize: 18 }}>{brl(q.payoff.amountCents)}</Text>} /> : null}
      {q.payoff ? <KV k="Composição" v={`principal ${brl(q.payoff.principalCents)} + juros ${brl(q.payoff.interestCents)} + multa ${brl(q.payoff.fineCents)}`} /> : null}
      {q.payoff?.longLateCents ? <KV k="Da multa, atraso longo" v={<Text testID="quote-long-late" style={{ color: '#FCA5A5', fontWeight: '900' }}>{brl(q.payoff.longLateCents)}</Text>} /> : null}
      <KV k="Parcelas atrasadas" v={String(q.overdueCount)} />
    </View>
  );
}

export default function LoanDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { isDesktop } = useLayout();
  const { data: loan, error, loading, reload } = useAsync<LoanDetail>(() => api.loans.get(String(id)), [id]);
  const outbox = useOutbox();
  const { hasRole } = useAuth();
  const [optBusy, setOptBusy] = useState(false);
  const [llDraft, setLlDraft] = useState<LongLateDraft | null>(null);
  const [renegOpen, setRenegOpen] = useState(false);
  const [simOptOpen, setSimOptOpen] = useState(false);
  useEffect(() => {
    if (loan) setLlDraft(draftFromLongLate(loan));
  }, [loan]);

  const [simOpen, setSimOpen] = useState(false);
  const [simDate, setSimDate] = useState(isoToBR(todayISO()));
  const [simQuote, setSimQuote] = useState<LoanQuote | null>(null);
  const [simErr, setSimErr] = useState<string | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  const [payOpen, setPayOpen] = useState(false);
  const [payType, setPayType] = useState<PaymentType>('JUROS');
  const [payDate, setPayDate] = useState(isoToBR(todayISO()));
  const [payQuote, setPayQuote] = useState<LoanQuote | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  const [touchedAmount, setTouchedAmount] = useState(false);
  const [fileId, setFileId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [payErr, setPayErr] = useState<string | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  const payTypes: { value: PaymentType; label: string }[] = (
    loan?.type === 'FIXED_INSTALLMENT'
      ? [{ value: 'PARCELA', label: 'PARCELA' }, { value: 'QUITACAO', label: 'QUITAÇÃO' }, { value: 'AMORTIZACAO', label: 'AMORTIZAÇÃO' }]
      : [{ value: 'JUROS', label: 'JUROS' }, { value: 'QUITACAO', label: 'QUITAÇÃO' }, { value: 'AMORTIZACAO', label: 'AMORTIZAÇÃO' }]
  ).filter((t) => t.value !== 'AMORTIZACAO' || loan?.allowAmortization !== false) as { value: PaymentType; label: string }[];

  // atualiza a cotação para a data do pagamento (valor sugerido)
  useEffect(() => {
    if (!payOpen || !loan) return;
    const iso = brDateToISO(payDate);
    if (!iso) return;
    let alive = true;
    api.loans.quote(loan.id, iso).then((q) => alive && setPayQuote(q)).catch(() => alive && setPayQuote(loan.quote));
    return () => {
      alive = false;
    };
  }, [payOpen, payDate, loan]);

  useEffect(() => {
    if (!touchedAmount) setAmount(suggested(payQuote, payType));
  }, [payQuote, payType, touchedAmount]);

  if (loading && !loan) return <Loading />;
  if (error && !loan) return <ErrorState message={error} onRetry={reload} />;
  if (!loan) return null;
  /** Diária: valor que o cliente pegou + quantidade de dias, do 1º ao último vencimento combinado. */
  const flatPeriod = loan.schedule === 'FLAT'
    ? chargePeriod((loan.installments ?? []).filter((i) => i.type === 'PARCELA_FIXA').sort((a, b) => a.number - b.number).map((i) => i.dueDate.slice(0, 10)))
    : null;

  const active = loan.status === 'ATIVO' || loan.status === 'PERDA';
  const changeOptions = async (b: Parameters<typeof api.loans.options>[1], msg: string) => {
    setOptBusy(true);
    try {
      await api.loans.options(loan.id, b);
      toast(msg);
      await reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setOptBusy(false);
    }
  };
  const pending = loan.payments.find((p) => p.status === 'AGUARDANDO_APROVACAO');
  // recibo salvo no aparelho (sem internet) para este empréstimo, ainda não enviado
  const queued = outbox.items.find((i) => i.kind === 'payment' && i.meta?.loanId === loan.id && i.status === 'pending');
  const q = loan.quote;

  const openPay = () => {
    setPayType(loan.type === 'FIXED_INSTALLMENT' ? 'PARCELA' : 'JUROS');
    setPayDate(isoToBR(todayISO()));
    setPayQuote(loan.quote);
    setTouchedAmount(false);
    setFileId(null);
    setNotes('');
    setPayErr(null);
    setPayOpen(true);
  };

  const simulate = async () => {
    const iso = brDateToISO(simDate);
    if (!iso) return setSimErr('Data inválida (dd/mm/aaaa)');
    setSimBusy(true);
    setSimErr(null);
    try {
      setSimQuote(await api.loans.quote(loan.id, iso));
    } catch (e) {
      setSimErr(errorMessage(e));
    } finally {
      setSimBusy(false);
    }
  };

  const submitPayment = async () => {
    const iso = brDateToISO(payDate);
    if (!iso) return setPayErr('Data do pagamento inválida');
    if (!amount || amount <= 0) return setPayErr('Informe o valor recebido');
    setPayBusy(true);
    setPayErr(null);
    try {
      const num = payType === 'JUROS' || payType === 'PARCELA' ? payQuote?.next?.number : undefined;
      const body = { loanId: loan.id, type: payType, amountCents: amount, paidAt: iso, ...(num ? { installmentNumber: num } : {}), ...(fileId ? { comprovanteFileId: fileId } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) };
      const r = await submitOrQueue({
        kind: 'payment',
        label: `Recibo ${PAYMENT_TYPE_LABEL[payType] ?? payType} de ${brl(amount)} · empréstimo #${loan.code} (${loan.clientName})`,
        path: '/payments',
        body,
        fileFields: ['comprovanteFileId'],
        meta: { loanId: loan.id },
      });
      setPayOpen(false);
      if (r.queued) toast(`${QUEUED_MESSAGE}. O recibo vai para aprovação do administrador.`, 'info');
      else {
        toast('Recibo lançado - aguardando aprovação do administrador');
        await reload();
      }
    } catch (e) {
      setPayErr(errorMessage(e));
    } finally {
      setPayBusy(false);
    }
  };

  return (
    <Screen
      title={`Empréstimo #${loan.code}`}
      subtitle={`${loan.schedule === 'AGREED' ? 'Parcela fixa acordada' : loan.schedule === 'FLAT' ? 'Diária / margem fixa' : (LOAN_TYPE_LABEL[loan.type] ?? loan.type)} · ${rateLabel(loan, METHOD_LABEL)} · ${loan.allowLateFee ? `multa ${loan.multaDiaPercent}%/dia` : 'sem multa por atraso'}${loan.allowAmortization ? '' : ' · sem amortização'}`}
      maxWidth={1400}
      onRefresh={reload}
      refreshing={loading}
      actions={
        <>
          <StatusChip size="md" status={loan.status} label={LOAN_STATUS_LABEL[loan.status]} />
          <Button testID="simulate" title="Simular Quitação" icon="🧮" variant="secondary" disabled={!active} onPress={() => { setSimQuote(null); setSimErr(null); setSimOpen(true); }} />
          <Button testID="launch-receipt" title="Lançar recibo" icon="🧾" variant="success" disabled={!active || !!pending || !!queued} onPress={openPay} />
        </>
      }
    >
      {queued && !pending ? <Notice testID="queued-receipt" tone="warning" text={`📴 Recibo de ${brl(Number(queued.body.amountCents))} salvo no aparelho — será enviado para aprovação quando a internet voltar.`} /> : null}
      {pending ? <Notice tone="warning" text={`⏳ Há um recibo de ${brl(pending.valueCents)} (${PAYMENT_TYPE_LABEL[pending.type] ?? pending.type}) aguardando aprovação. Novos lançamentos ficam bloqueados até a decisão.`} /> : null}
      {loan.status === 'PERDA' ? <Notice tone="danger" text={`💀 Dias sem pagar: ${loan.diasSemPagar} dias - PERDA`} /> : null}
      {loan.status === 'QUITADO' ? <Notice tone="success" text={`✅ Quitado em ${dateBR(loan.quitadoEm)}`} /> : null}
      {active ? (
        <Card style={{ marginBottom: 12 }} testID="loan-quick-wa">
          <QuickWhatsApp clientId={loan.client.id} clientName={loan.client.fullName} whatsapp={loan.client.whatsapp} loanId={loan.id} installments={loan.installments} />
        </Card>
      ) : null}
      {loan.renegotiatedTo ? (
        <View testID="reneg-to" style={styles.renegBox}>
          <Text style={styles.renegText}>
            🤝 Renegociado em {dateBR(loan.renegotiatedTo.createdAt.slice(0, 10))} por {loan.renegotiatedTo.createdBy.name}: dívida de {brl(loan.renegotiatedTo.debtCents)} virou acordo de {brl(loan.renegotiatedTo.agreedCents)} em {loan.renegotiatedTo.installmentsCount}x. Prejuízo de capital: {brl(loan.renegotiatedTo.writeOffCents)}.
          </Text>
          <Text style={styles.renegText}>Motivo: {loan.renegotiatedTo.reason}</Text>
          <Text style={styles.link} onPress={() => router.push(`/loans/${loan.renegotiatedTo!.newLoanId}`)}>Abrir o acordo (empréstimo #{loan.renegotiatedTo.newLoanCode}) ›</Text>
        </View>
      ) : null}
      {loan.renegotiatedFrom ? (
        <View testID="reneg-from" style={styles.renegBox}>
          <Text style={styles.renegText}>
            🤝 Acordo da negociação emergencial do empréstimo #{loan.renegotiatedFrom.oldLoanCode}: dívida de {brl(loan.renegotiatedFrom.debtCents)}, acordo de {brl(loan.renegotiatedFrom.agreedCents)}. Desconto concedido: {brl(loan.renegotiatedFrom.discountCents)}.
          </Text>
          <Text style={styles.link} onPress={() => router.push(`/loans/${loan.renegotiatedFrom!.oldLoanId}`)}>Ver a dívida original ›</Text>
        </View>
      ) : null}

      <Stack row={isDesktop} style={styles.row}>
        <Card title="Resumo" style={{ flex: 1 }}>
          <View style={styles.kvRow}>
            <KV k="Cliente" v={<Text onPress={() => router.push(`/clients/${loan.clientId}`)} style={styles.link}>{loan.clientName} ›</Text>} />
            <KV k="Score" v={<ScoreBadge cls={loan.client.classificacao} score={loan.client.score} size="sm" />} />
            <KV k="Funcionário (empresta)" v={loan.lender?.name ?? '—'} />
            <KV k="Capital de (dono)" v={loan.funder?.name ?? '—'} />
            <KV k="Principal" v={brl(loan.principalCents)} />
            <KV k="Saldo devedor" v={brl(loan.saldoDevedorCents)} />
            <KV k="Liberação" v={dateBR(loan.releaseDate)} />
            <KV k="Vencimento" v={dateBR(loan.dueDate)} />
            {loan.installmentsCount ? <KV k="Parcelas" v={String(loan.installmentsCount)} /> : null}
            {loan.schedule === 'FLAT' && flatPeriod ? <KV k={loan.method === 'DAILY' ? 'Valor que pegou / dias' : 'Valor que pegou / período'} v={<Text testID="flat-period" style={{ color: colors.text, fontWeight: '700' }}>{`${brl(loan.principalCents)} · ${describeChargePeriod(flatPeriod)}`}</Text>} /> : null}
            <KV k="Dias sem pagar" v={String(loan.diasSemPagar)} />
            <KV k="Multa por atraso" v={loan.allowLateFee ? `${loan.multaDiaPercent}% ao dia` : 'Não cobra'} />
            <KV k="Amortização" v={loan.allowAmortization ? 'Aceita' : 'Não aceita'} />
            {loan.schedule === 'AGREED' ? <KV k="Parcela acordada" v={<Text testID="agreed-detail" style={{ color: colors.text, fontWeight: '700' }}>{`${loan.installments?.length ?? ''}× ${brl(loan.installments?.[0]?.originalCents ?? 0)} · total ${brl((loan.installments ?? []).reduce((s, i) => s + i.originalCents, 0))} · lucro ${brl((loan.installments ?? []).reduce((s, i) => s + i.interestCents, 0))} (${String(loan.ratePercent).replace('.', ',')}%) · quitação ${loan.flatFullPayoff === false ? 'só capital' : 'todas as parcelas'}`}</Text>} /> : null}
            {loan.schedule === 'FLAT' ? <KV k="Margem fixa" v={<Text testID="flat-detail" style={{ color: colors.text, fontWeight: '700' }}>{`${String(loan.ratePercent).replace('.', ',')}% · ${loan.skipSundays ? 'sem domingos' : 'com domingos'} · ${loan.skipHolidays ? 'sem feriados' : 'com feriados'} · quitação ${loan.flatFullPayoff === false ? 'só capital' : 'todas as parcelas'}`}</Text>} /> : null}
            <KV k="Atraso longo" v={<Text testID="long-late-summary" style={{ color: colors.text, fontWeight: '700' }}>{describeLongLate(loan)}</Text>} />
          </View>
          {hasRole('ADMIN', 'SUPER_ADMIN') && active ? (
            <View testID="loan-options-admin" style={styles.optionsBox}>
              <Checkbox testID="opt-late-fee" checked={loan.allowLateFee} onChange={(v) => void changeOptions({ allowLateFee: v }, v ? 'Multa por atraso ligada' : 'Multa por atraso perdoada: parcelas voltam ao valor original')} label="Cobrar multa diária por atraso" />
              {loan.schedule === 'FLAT' || loan.schedule === 'AGREED' ? null : <Checkbox testID="opt-amortization" checked={loan.allowAmortization} onChange={(v) => void changeOptions({ allowAmortization: v }, v ? 'Amortização liberada' : 'Amortização bloqueada')} label="Aceitar amortização" />}
              <LongLateEditor prefix="loan-ll" value={llDraft ?? draftFromLongLate(loan)} onChange={setLlDraft} />
              <View style={{ flexDirection: 'row' }}>
                <Button
                  testID="loan-ll-save"
                  title="Salvar atraso longo"
                  icon="💾"
                  size="sm"
                  variant="secondary"
                  loading={optBusy}
                  onPress={() => {
                    const r = longLateFromDraft(llDraft ?? draftFromLongLate(loan));
                    if ('error' in r) return toast(r.error, 'error');
                    void changeOptions(r.value, r.value.longLateMode === 'OFF' ? 'Cobrança por atraso longo desligada' : `Atraso longo: ${describeLongLate(r.value)}`);
                  }}
                />
              </View>
              {optBusy ? <Text style={{ color: colors.textMuted, fontSize: 12 }}>Salvando…</Text> : null}
              <View style={styles.adminActions}>
                <Button testID="open-simulation" title="Simular mudanças" icon="🧪" size="sm" variant="secondary" onPress={() => setSimOptOpen(true)} />
                <Button testID="open-reneg" title="Negociação emergencial" icon="🤝" size="sm" variant="warning" disabled={!!pending} onPress={() => setRenegOpen(true)} />
              </View>
            </View>
          ) : null}
          {loan.notes ? <KV k="Observações" v={loan.notes} /> : null}
        </Card>
        <Card title="Hoje" style={{ flex: 1 }}>
          <QuoteBox q={q} />
          {q.nextProjectionDate ? (
            <View testID="next-projection" style={styles.proj}>
              <Text style={{ color: '#E2E8F0', fontWeight: '800' }}>🔄 Próxima projeção: {dateBR(q.nextProjectionDate)} se pagar só juros</Text>
            </View>
          ) : null}
        </Card>
      </Stack>

      <Stack row={isDesktop} style={styles.row}>
        <Card title="Timeline das parcelas" style={{ flex: 1.2 }}>
          <View style={styles.legend}>
            <Badge size="sm" text="PAGA" bg="#10B981" color="#FFF" />
            <Badge size="sm" text="PENDENTE" bg="#3B82F6" color="#FFF" />
            <Badge size="sm" text="ATRASADA" bg="#EF4444" color="#FFF" />
            <Badge size="sm" text="PROJEÇÃO" bg="#94A3B8" color="#0F172A" />
            <Badge size="sm" text="CANCELADA" bg="#334155" color="#94A3B8" />
          </View>
          <InstallmentTimeline items={loan.installments} />
        </Card>
        <Card title={`Pagamentos (${loan.payments.length})`} style={{ flex: 1 }}>
          <PaymentList payments={loan.payments} />
        </Card>
      </Stack>

      {hasRole('ADMIN', 'SUPER_ADMIN') && active ? (
        <>
          <RenegotiationModal
            loan={loan}
            visible={renegOpen}
            onClose={() => setRenegOpen(false)}
            onDone={(novo) => {
              setRenegOpen(false);
              toast(`Acordo fechado: empréstimo #${novo.code}`);
              router.replace(`/loans/${novo.id}`);
            }}
          />
          <SimulationModal
            loan={loan}
            visible={simOptOpen}
            onClose={() => setSimOptOpen(false)}
            onApplied={() => {
              setSimOptOpen(false);
              toast('Mudanças aplicadas no empréstimo');
              void reload();
            }}
          />
        </>
      ) : null}
      <Modal testID="simulate-modal" visible={simOpen} title="🧮 Simular Quitação" onClose={() => setSimOpen(false)} width={640}
        footer={<><Button title="Fechar" variant="secondary" onPress={() => setSimOpen(false)} /><Button testID="simulate-run" title="Simular" loading={simBusy} onPress={() => void simulate()} /></>}>
        <Text style={{ color: colors.text, marginBottom: 10, fontWeight: '600' }}>Quanto o cliente pagaria para quitar na data escolhida (com multa diária, se houver atraso).</Text>
        <Input testID="simulate-date" label="Data da quitação" mask="date" value={simDate} onChangeText={setSimDate} placeholder="dd/mm/aaaa" onSubmitEditing={() => void simulate()} />
        <InlineError message={simErr} />
        {simQuote ? (
          <>
            {simQuote.payoff ? (
              <View style={styles.payoff}>
                <Text style={styles.payoffLabel}>QUITAÇÃO EM {dateBR(simQuote.asOf)}</Text>
                <Text style={styles.payoffVal}>{brl(simQuote.payoff.amountCents)}</Text>
                <Text style={{ color: '#D1FAE5', fontWeight: '700' }}>
                  principal {brl(simQuote.payoff.principalCents)} + juros {brl(simQuote.payoff.interestCents)} + multa {brl(simQuote.payoff.fineCents)}
                </Text>
                <Text style={{ color: '#D1FAE5', marginTop: 6 }}>
                  Parcelas pagas: {simQuote.payoff.coveredNumbers.join(', ') || '—'} · projeções removidas: {simQuote.payoff.cancelledNumbers.join(', ') || 'nenhuma'}
                </Text>
              </View>
            ) : <Notice tone="info" text="Nada a quitar nesta data." />}
            <QuoteBox q={simQuote} />
          </>
        ) : null}
      </Modal>

      <Modal testID="receipt-modal" visible={payOpen} title="🧾 Lançar recibo" onClose={() => setPayOpen(false)} width={680}
        footer={<><Button title="Cancelar" variant="secondary" onPress={() => setPayOpen(false)} /><Button testID="receipt-submit" title="Enviar para aprovação" variant="success" loading={payBusy} onPress={() => void submitPayment()} /></>}>
        <Segmented testIDPrefix="ptype" label="Tipo" required value={payType} onChange={(t) => { setPayType(t); setTouchedAmount(false); }} options={payTypes} />
        <Text style={styles.help}>
          {payType === 'JUROS' ? 'Só juros: a parcela é marcada como paga, o principal continua e uma nova projeção é criada no final.' : payType === 'QUITACAO' ? 'Quitação total: paga principal + juros (+ multa) e cancela todas as projeções futuras.' : payType === 'PARCELA' ? 'Pagamento da próxima parcela fixa (com multa se atrasada).' : 'Amortização: abate parte do principal.'}
        </Text>
        <Stack row={isDesktop} style={styles.row}>
          <Input testID="receipt-date" label="Data do pagamento" required mask="date" value={payDate} onChangeText={setPayDate} placeholder="dd/mm/aaaa" style={{ flex: 1 }} />
          <MoneyInput testID="receipt-amount" label="Valor recebido" required big value={amount} onChange={(v) => { setTouchedAmount(true); setAmount(v); }} style={{ flex: 1 }}
            hint={suggested(payQuote, payType) != null ? `Valor sugerido: ${brl(suggested(payQuote, payType))}${payQuote?.next && (payType === 'JUROS' || payType === 'PARCELA') ? ` (parcela ${payQuote.next.number})` : ''}` : undefined} />
        </Stack>
        {touchedAmount && suggested(payQuote, payType) != null ? <Button size="sm" variant="ghost" title="Usar valor sugerido" onPress={() => setTouchedAmount(false)} style={{ alignSelf: 'flex-start', marginTop: -8, marginBottom: 6 }} /> : null}
        <FileSlot testID="receipt-file" label="Comprovante PIX" fileId={fileId} onChange={setFileId} kind="imageOrPdf" hint="Imagem ou PDF até 10 MB" offline />
        <Input label="Observações" value={notes} onChangeText={setNotes} multiline rows={2} placeholder="Opcional" />
        <Notice tone="info" text="🔒 O recibo fica AGUARDANDO APROVAÇÃO. A parcela só é baixada e a carteira atualizada após o administrador aprovar." />
        <InlineError message={payErr} />
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  renegBox: { backgroundColor: 'rgba(124,58,237,0.12)', borderColor: '#7C3AED', borderWidth: 1, borderRadius: 12, padding: 12, gap: 6, marginBottom: 12 },
  renegText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  adminActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  optionsBox: { gap: 8, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border },
  row: { flexDirection: 'row', gap: 12, marginBottom: 12 },
  kvRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 },
  link: { color: '#93C5FD', fontWeight: '800', fontSize: 15 },
  proj: { marginTop: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#64748B', borderRadius: 10, padding: 12, backgroundColor: 'rgba(148,163,184,0.1)' },
  legend: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginBottom: 12 },
  payoff: { backgroundColor: '#065F46', borderRadius: 12, padding: 16, marginVertical: 12 },
  payoffLabel: { color: '#A7F3D0', fontWeight: '900', fontSize: 12, letterSpacing: 1 },
  payoffVal: { color: '#FFFFFF', fontWeight: '900', fontSize: 32 },
  help: { color: colors.textMuted, marginTop: -6, marginBottom: 12, fontWeight: '600' },
});
