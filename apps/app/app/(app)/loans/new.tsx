import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { agreedDueDates, brDateToISO, chargePeriod, createLoanWithProjection, describeChargePeriod, scheduleDueDates, dueDateFor, flatSchedule, isoToBR, LoanMethod, LoanType, METHOD_LABEL, todayISO, viewInstallment, type CreateLoanInput } from '@lendcontrol/core';
import { api } from '@/api';
import { ApiError, errorMessage } from '@/api/http';
import type { ClientListItem, CreateLoanBody, CreditLock, LoanPreview } from '@/api/types';
import { useAuth } from '@/auth/AuthContext';
import { ClientPicker } from '@/components/ClientPicker';
import { InstallmentTimeline } from '@/components/InstallmentTimeline';
import { describeLongLate, draftFromLongLate, LongLateEditor, longLateFromDraft } from '@/components/LongLateEditor';
import { Screen } from '@/components/Screen';
import { useToast } from '@/components/Toast';
import { Badge, Button, Card, Checkbox, InlineError, Input, KV, Loading, Modal, MoneyInput, Notice, ScoreBadge, Segmented, Select, Stack } from '@/components/ui';
import { useLayout } from '@/hooks/useLayout';
import { useUsers } from '@/hooks/useUsers';
import { QUEUED_MESSAGE, submitOrQueue } from '@/offline/outbox';
import { useNetState } from '@/offline/state';
import { colors } from '@/theme';
import { brl, dateBR, decimalText, parseDecimal } from '@/utils/format';

const METHODS: { value: LoanMethod; label: string }[] = (['DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY'] as LoanMethod[]).map((m) => ({ value: m, label: METHOD_LABEL[m] }));
type Kind = LoanType | 'FLAT' | 'AGREED';
const TYPES: { value: Kind; label: string }[] = [
  { value: 'INTEREST_ONLY', label: 'Juros com projeção automática' },
  { value: 'FIXED_INSTALLMENT', label: 'Parcela fixa (Price)' },
  { value: 'FLAT', label: 'Diária / margem fixa' },
  { value: 'AGREED', label: 'Parcela fixa acordada' },
];
type FlatBy = 'MARGIN' | 'VALUE';
const FLAT_BY: { value: FlatBy; label: string }[] = [
  { value: 'MARGIN', label: 'Pela margem %' },
  { value: 'VALUE', label: 'Pelo valor da parcela' },
];

export default function NewLoan() {
  const params = useLocalSearchParams<{ clientId?: string; rate?: string }>();
  const router = useRouter();
  const toast = useToast();
  const { user, hasRole } = useAuth();
  const { isDesktop } = useLayout();
  const users = useUsers();
  const [step, setStep] = useState(1);
  const [client, setClient] = useState<ClientListItem | null>(null);
  const [lock, setLock] = useState<CreditLock | null>(null);
  const [lenderId, setLenderId] = useState<string | null>(null);
  const [principal, setPrincipal] = useState<number | null>(null);
  const [rate, setRate] = useState(params.rate ? decimalText(Number(params.rate)) : '10');
  const [fine, setFine] = useState('1');
  const [allowFee, setAllowFee] = useState(true);
  const [allowAmort, setAllowAmort] = useState(true);
  const [longLate, setLongLate] = useState(draftFromLongLate(null));
  // modo diária / margem fixa
  const [flatBy, setFlatBy] = useState<FlatBy>('MARGIN');
  const [flatValue, setFlatValue] = useState<number | null>(null);
  const [skipSundays, setSkipSundays] = useState(false);
  const [skipHolidays, setSkipHolidays] = useState(false);
  const [fullPayoff, setFullPayoff] = useState(true);
  const [flatDef, setFlatDef] = useState<{ method: LoanMethod; marginPercent: number; installmentsCount: number } | null>(null);
  // padrão geral (Configurações > Empréstimos)
  useEffect(() => {
    api.loans
      .defaults()
      .then((d) => {
        setAllowFee(d.allowLateFee);
        setAllowAmort(d.allowAmortization);
        setFine(decimalText(d.multaDiaPercent));
        setLongLate(draftFromLongLate(d));
        if (d.flat) {
          setFlatDef(d.flat);
          setSkipSundays(d.flat.skipSundays);
          setSkipHolidays(d.flat.skipHolidays);
          setFullPayoff(d.flat.fullPayoff);
        }
      })
      .catch(() => {});
  }, []);
  const [method, setMethod] = useState<LoanMethod>('MONTHLY');
  const [type, setTypeRaw] = useState<Kind>('INTEREST_ONLY');
  const isFlat = type === 'FLAT';
  const isAgreed = type === 'AGREED';
  const setType = (t: Kind) => {
    setTypeRaw(t);
    if (t === 'AGREED' && type !== 'AGREED') {
      setMethod('MONTHLY');
      setCount('5');
      setFirstDue('');
      setDueEdits({});
    }
    // ao escolher a diária, aplica o padrão de Configurações > Empréstimos
    if (t === 'FLAT' && type !== 'FLAT') {
      const fd = flatDef ?? { method: 'DAILY' as LoanMethod, marginPercent: 30, installmentsCount: 10 };
      setMethod(fd.method);
      setRate(decimalText(fd.marginPercent));
      setCount(String(fd.installmentsCount));
    }
  };
  const [count, setCount] = useState('6');
  const [release, setRelease] = useState(isoToBR(todayISO()));
  // parcela fixa acordada: valor de cada parcela + datas combinadas
  const [agreedValue, setAgreedValue] = useState<number | null>(null);
  const [firstDue, setFirstDueRaw] = useState('');
  const [dueEdits, setDueEdits] = useState<Record<number, string>>({});
  const setFirstDue = (v: string) => {
    setFirstDueRaw(v);
    setDueEdits({});
  };
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<LoanPreview | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<CreditLock | null>(null);
  const [previewLocal, setPreviewLocal] = useState(false);
  const net = useNetState();

  // cliente pré-selecionado (?clientId=)
  useEffect(() => {
    if (!params.clientId) return;
    api.clients.get(String(params.clientId)).then((d) => pickClient(d)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.clientId]);

  const pickClient = (c: ClientListItem) => {
    setClient(c);
    setLock(null);
    api.loans.creditCheck(c.id).then(setLock).catch(() => setLock(null));
  };

  const lenderOptions = users.filter((u) => u.isActive !== false);
  const lender = lenderOptions.find((u) => u.id === (lenderId ?? user?.id)) ?? (user ?? null);
  const rateN = parseDecimal(rate);
  const fineN = parseDecimal(fine);
  const releaseISO = brDateToISO(release);
  const countN = Number(count) || 0;
  const longLateParsed = useMemo(() => longLateFromDraft(longLate), [longLate]);

  /** Datas da parcela acordada: sugeridas pelo 1º vencimento + intervalo; cada uma pode ser editada. */
  const agreedCount = isAgreed && Number.isInteger(countN) && countN >= 1 && countN <= 360 ? countN : 0;
  const firstDueISO = brDateToISO(firstDue) ?? (releaseISO ? dueDateFor(releaseISO, method, 1) : null);
  const agreedDates = useMemo(() => {
    if (!agreedCount || !firstDueISO) return [] as { br: string; iso: string | null }[];
    return agreedDueDates(firstDueISO, method, agreedCount).map((iso, k) => {
      const br = k === 0 && firstDue ? firstDue : (dueEdits[k] ?? isoToBR(iso));
      return { br, iso: brDateToISO(br) };
    });
  }, [agreedCount, firstDueISO, firstDue, method, dueEdits]);
  const agreedCalc = useMemo(() => {
    if (!isAgreed || !principal || principal <= 0 || !agreedCount || !agreedValue || agreedValue <= 0) return null;
    const total = agreedValue * agreedCount;
    return { totalCents: total, profitCents: total - principal, marginPercent: Math.round(((total - principal) / principal) * 10000) / 100 };
  }, [isAgreed, principal, agreedCount, agreedValue]);

  const body = useMemo<Omit<CreateLoanBody, 'clientId'>>(
    () => ({
      type: isFlat || isAgreed ? 'FIXED_INSTALLMENT' : type,
      method,
      principalCents: principal ?? 0,
      ratePercent: isAgreed || (isFlat && flatBy === 'VALUE') ? 0 : (rateN ?? 0),
      multaDiaPercent: allowFee ? (fineN ?? 0) : 0,
      allowLateFee: allowFee,
      allowAmortization: isFlat || isAgreed ? false : allowAmort,
      ...('value' in longLateParsed ? longLateParsed.value : {}),
      releaseDate: releaseISO ?? '',
      ...(type !== 'INTEREST_ONLY' ? { installmentsCount: countN } : {}),
      ...(isFlat
        ? { schedule: 'FLAT' as const, skipSundays, skipHolidays, flatFullPayoff: fullPayoff, ...(flatBy === 'VALUE' ? { installmentCents: flatValue ?? 0 } : {}) }
        : {}),
      ...(isAgreed
        ? { schedule: 'AGREED' as const, installmentCents: agreedValue ?? 0, dueDates: agreedDates.map((x) => x.iso ?? ''), skipSundays: false, skipHolidays: false, flatFullPayoff: fullPayoff }
        : {}),
      ...(lenderId && lenderId !== user?.id ? { lenderUserId: lenderId } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    }),
    [type, isFlat, isAgreed, agreedValue, agreedDates, flatBy, flatValue, skipSundays, skipHolidays, fullPayoff, method, principal, rateN, fineN, allowFee, allowAmort, longLateParsed, releaseISO, countN, lenderId, user?.id, notes],
  );

  /** Diária: total, lucro e margem calculados na hora (mesmo motor do servidor). */
  const flatCalc = useMemo(() => {
    if (!isFlat || !principal || principal <= 0 || countN < 1 || countN > 360) return null;
    if (flatBy === 'VALUE' ? !flatValue || flatValue <= 0 : rateN == null || rateN < 0) return null;
    const f = flatSchedule(principal, countN, flatBy === 'VALUE' ? { installmentCents: flatValue! } : { marginPercent: rateN! });
    return { ...f, per: f.rows[0].principal + f.rows[0].interest, profitPer: f.rows[0].interest };
  }, [isFlat, principal, countN, flatBy, flatValue, rateN]);
  /** Diária: valor que o cliente pega + quantidade de dias (com o período do 1º ao último vencimento). */
  const isDaily = isFlat && method === 'DAILY';
  const dailyPeriod = useMemo(() => {
    if (!isFlat || !releaseISO || countN < 1 || countN > 360) return null;
    return chargePeriod(scheduleDueDates(releaseISO, method, countN, { skipSundays, skipHolidays }));
  }, [isFlat, releaseISO, countN, method, skipSundays, skipHolidays]);
  const periodText = dailyPeriod ? describeChargePeriod(dailyPeriod) : '';
  const flatLabel = flatCalc ? `Margem ${decimalText(flatCalc.marginPercent)}% · ${countN}× ${brl(flatCalc.per)} (${METHOD_LABEL[method].toLowerCase()})` : '';

  const termsError = (): string | null => {
    if (!principal || principal <= 0) return 'Informe o valor principal';
    if (isAgreed) {
      if (!agreedValue || agreedValue <= 0) return 'Informe o valor de cada parcela';
      if (!agreedCount) return 'Número de parcelas entre 1 e 360';
      if (agreedValue * agreedCount < principal) return 'As parcelas somadas não cobrem o valor emprestado';
      if (!releaseISO) return 'Data de liberação inválida (dd/mm/aaaa)';
      for (let k = 0; k < agreedDates.length; k++) {
        const x = agreedDates[k];
        if (!x.iso) return `Data da parcela ${k + 1} inválida (dd/mm/aaaa)`;
        if (x.iso <= releaseISO) return `A parcela ${k + 1} deve vencer depois do dia do empréstimo`;
        if (k > 0 && agreedDates[k - 1].iso && x.iso <= agreedDates[k - 1].iso!) return `A parcela ${k + 1} deve vencer depois da parcela ${k}`;
      }
    } else if (isFlat && flatBy === 'VALUE') {
      if (!flatValue || flatValue <= 0) return 'Informe o valor de cada parcela';
      if (flatValue * countN < principal) return 'As parcelas somadas não cobrem o valor emprestado';
    } else if (rateN == null || rateN < 0) return isFlat ? 'Informe a margem %' : 'Informe a taxa %';
    if (allowFee && (fineN == null || fineN < 0)) return 'Informe a multa diária %';
    if ('error' in longLateParsed) return longLateParsed.error;
    if (!releaseISO) return 'Data de liberação inválida (dd/mm/aaaa)';
    if (type !== 'INTEREST_ONLY' && (!Number.isInteger(countN) || countN < 1 || countN > 360)) return 'Número de parcelas entre 1 e 360';
    return null;
  };

  const goReview = async () => {
    const te = termsError();
    if (te) return setErr(te);
    setErr(null);
    setStep(3);
    setPreviewing(true);
    setPreviewErr(null);
    setPreviewLocal(false);
    try {
      setPreview(await api.loans.preview(body));
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        // sem internet: calcula no aparelho com o mesmo motor do servidor
        try {
          const c = createLoanWithProjection(body as CreateLoanInput);
          setPreview({
            dueDate: c.dueDate,
            installments: c.installments.map((i) => viewInstallment(i, c.loan, body.releaseDate)),
            totalInterestCents: c.installments.reduce((sum, i) => sum + i.interestCents, 0),
          } as LoanPreview);
          setPreviewLocal(true);
        } catch (le) {
          setPreviewErr(errorMessage(le));
        }
      } else setPreviewErr(errorMessage(e));
    } finally {
      setPreviewing(false);
    }
  };

  const doCreate = async (riskAcknowledged: boolean) => {
    if (!client) return;
    setCreating(true);
    setErr(null);
    try {
      const r = await submitOrQueue<{ id: string; code: number }>({
        kind: 'loan',
        label: `Novo empréstimo de ${brl(body.principalCents)} para ${client.fullName}`,
        path: '/loans',
        body: { ...body, clientId: client.id, ...(riskAcknowledged ? { riskAcknowledged: true } : {}) },
        meta: { clientId: client.id },
      });
      if (r.queued) {
        toast(QUEUED_MESSAGE, 'info');
        router.replace(`/clients/${client.id}`);
        return;
      }
      toast(`Empréstimo #${r.data.code} criado`);
      router.replace(`/loans/${r.data.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'RISK_NOT_ACKNOWLEDGED') {
        setModal({ level: 'WARNING', title: '⚠️ Cliente de risco', message: e.message });
      } else if (e instanceof ApiError && e.code === 'CREDIT_BLOCKED') {
        setModal({ level: 'BLOCKED', title: '🚫 Cliente bloqueado', message: e.message });
      } else setErr(errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const create = async () => {
    if (!client) return;
    setCreating(true);
    let check: CreditLock;
    try {
      check = await api.loans.creditCheck(client.id);
      setLock(check);
    } catch (e) {
      setCreating(false);
      // sem internet: a análise de crédito é feita pelo servidor quando o envio subir
      if (e instanceof ApiError && e.status === 0) return doCreate(false);
      return setErr(errorMessage(e));
    }
    setCreating(false);
    if (check.level === 'OK') return doCreate(false);
    setModal(check);
  };

  const blocked = lock?.level === 'BLOCKED' || client?.isBlocked;
  const quit = preview?.installments.find((i) => !i.isProjection) ?? null;
  const projections = preview?.installments.filter((i) => i.isProjection) ?? [];
  const totalInterest = preview ? preview.totalInterestCents ?? preview.installments.reduce((s, i) => s + i.interestCents, 0) : 0;

  const StepHead = () => (
    <View style={styles.steps}>
      {['Cliente', 'Condições', 'Revisão'].map((s, i) => {
        const n = i + 1;
        const on = n === step;
        const done = n < step;
        return (
          <View key={s} style={[styles.step, on && { borderColor: colors.primary, backgroundColor: 'rgba(59,130,246,0.15)' }, done && { borderColor: colors.success }]}>
            <Text style={[styles.stepN, { backgroundColor: done ? colors.success : on ? colors.primary : colors.surface2 }]}>{done ? '✓' : n}</Text>
            <Text style={styles.stepLabel}>{s}</Text>
          </View>
        );
      })}
    </View>
  );

  return (
    <Screen title="Novo Empréstimo" subtitle={`Passo ${step} de 3`} maxWidth={1100}>
      <StepHead />
      <InlineError message={err} />

      {step === 1 && (
        <Card title="1. Cliente">
          {client ? (
            <View style={styles.selected}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.text, fontWeight: '900', fontSize: 18 }}>{client.fullName}</Text>
                <Text style={{ color: colors.textMuted, fontWeight: '600' }}>{client.cpfMasked} · em aberto {brl(client.emAbertoCents)} · {client.activeLoans} ativo(s)</Text>
              </View>
              <ScoreBadge cls={client.classificacao} score={client.score} size="lg" />
            </View>
          ) : null}
          {lock && lock.level !== 'OK' ? <Notice tone={lock.level === 'BLOCKED' ? 'danger' : 'warning'} text={`${lock.title}${lock.message ? ` - ${lock.message}` : ''}`} /> : null}
          <ClientPicker selectedId={client?.id} onSelect={pickClient} />
          {hasRole('ADMIN', 'SUPER_ADMIN') ? (
            <Select
              testID="lender"
              label="Funcionário que empresta"
              value={lenderId ?? user?.id ?? null}
              onChange={setLenderId}
              options={lenderOptions.map((u) => ({ value: u.id, label: `${u.name} · disponível ${brl(u.wallet?.capitalDisponivelCents)}` }))}
              style={{ marginTop: 12 }}
            />
          ) : null}
          {lender?.wallet ? <Text style={styles.wallet}>💼 Capital disponível de {lender.name}: {brl(lender.wallet.capitalDisponivelCents)}</Text> : null}
          <View style={styles.nav}>
            <Button title="Cancelar" variant="secondary" onPress={() => router.back()} />
            <Button testID="step1-next" title="Próximo →" disabled={!client || !!blocked} onPress={() => setStep(2)} />
          </View>
          {blocked ? <Text style={{ color: '#FCA5A5', fontWeight: '700', textAlign: 'right' }}>Cliente bloqueado - não é possível emprestar.</Text> : null}
        </Card>
      )}

      {step === 2 && (
        <Card title="2. Condições">
          <Stack row={isDesktop} style={styles.row}>
            <MoneyInput testID="principal" label={isDaily ? 'Valor que o cliente vai pegar' : 'Valor principal'} required big value={principal} onChange={setPrincipal} style={{ flex: 1 }} />
            {isAgreed ? (
              <MoneyInput testID="agreed-value" label="Valor de cada parcela" required value={agreedValue} onChange={setAgreedValue} style={{ flex: 1 }} hint={agreedCalc ? `total ${brl(agreedCalc.totalCents)} · lucro ${brl(agreedCalc.profitCents)}` : 'valor combinado com o cliente'} />
            ) : !isFlat ? (
              <Input testID="rate" label="Taxa % por período" required mask="decimal" value={rate} onChangeText={setRate} placeholder="10" style={{ flex: 1 }} hint={`${rate || '0'}% ${METHOD_LABEL[method].toLowerCase()}`} />
            ) : flatBy === 'MARGIN' ? (
              <Input testID="rate" label="Margem % (lucro total)" required mask="decimal" value={rate} onChangeText={setRate} placeholder="30" style={{ flex: 1 }} hint={flatCalc ? `lucro ${brl(flatCalc.profitCents)} · total ${brl(flatCalc.totalCents)}` : 'sobre o valor emprestado'} />
            ) : (
              <MoneyInput testID="flat-value" label="Valor de cada parcela" required value={flatValue} onChange={setFlatValue} style={{ flex: 1 }} hint={flatCalc ? `margem ${decimalText(flatCalc.marginPercent)}% · lucro ${brl(flatCalc.profitCents)}` : undefined} />
            )}
            {allowFee ? (
              <Input testID="fine" label="Multa diária %" required mask="decimal" value={fine} onChangeText={setFine} placeholder="1" style={{ flex: 1 }} hint="ValorAtual = Parcela × (1 + %multa × dias)" />
            ) : null}
          </Stack>
          <View testID="loan-options" style={styles.options}>
            <Checkbox testID="opt-late-fee" checked={allowFee} onChange={setAllowFee} label="Cobrar multa diária por atraso (além dos juros do período)" />
            {!isFlat && !isAgreed ? <Checkbox testID="opt-amortization" checked={allowAmort} onChange={setAllowAmort} label="Aceitar amortização (abater parte do principal)" /> : null}
            <LongLateEditor prefix="opt-ll" value={longLate} onChange={setLongLate} />
          </View>
          <Segmented testIDPrefix="type" label="Tipo" required value={type} onChange={setType} options={TYPES} />
          <Segmented testIDPrefix="method" label={isAgreed ? 'Intervalo sugerido entre as datas' : 'Método'} required value={method} onChange={(m) => { setMethod(m); setDueEdits({}); }} options={METHODS} />
          {isFlat ? (
            <View testID="flat-options" style={styles.options}>
              <Segmented testIDPrefix="flat-by" label="Calcular" value={flatBy} onChange={setFlatBy} options={FLAT_BY} />
              <Checkbox testID="flat-skip-sundays" checked={skipSundays} onChange={setSkipSundays} label="Não cobrar aos domingos (pula para segunda)" />
              <Checkbox testID="flat-skip-holidays" checked={skipHolidays} onChange={setSkipHolidays} label="Não cobrar em feriados nacionais" />
              <Checkbox testID="flat-full-payoff" checked={fullPayoff} onChange={setFullPayoff} label="Quitação antecipada cobra todas as parcelas restantes (margem inteira)" />
            </View>
          ) : null}
          <Stack row={isDesktop} style={styles.row}>
            {type !== 'INTEREST_ONLY' ? <Input testID="count" label={isDaily ? 'Quantidade de dias' : 'Nº de parcelas'} required mask="digits" value={count} onChangeText={setCount} style={{ flex: 1 }} hint={isFlat && periodText ? periodText : undefined} /> : null}
            <Input testID="release" label="Data de liberação" required mask="date" value={release} onChangeText={setRelease} placeholder="dd/mm/aaaa" style={{ flex: 1 }} error={release.length === 10 && !releaseISO ? 'Data inválida' : null} />
            <Input label="Observações" value={notes} onChangeText={setNotes} placeholder="Opcional" style={{ flex: 2 }} />
          </Stack>
          {isAgreed ? (
            <View testID="agreed-dates" style={styles.options}>
              <Input
                testID="agreed-first"
                label="1º vencimento"
                mask="date"
                value={firstDue}
                onChangeText={setFirstDue}
                placeholder={firstDueISO ? isoToBR(firstDueISO) : 'dd/mm/aaaa'}
                hint="as outras datas são sugeridas pelo intervalo; ajuste qualquer uma abaixo"
                error={firstDue.length === 10 && !brDateToISO(firstDue) ? 'Data inválida' : null}
                style={{ maxWidth: 320 }}
              />
              <Text style={styles.datesTitle}>DATAS COMBINADAS</Text>
              <View style={styles.datesGrid}>
                {agreedDates.map((x, k) => (
                  <Input
                    key={k}
                    testID={`agreed-date-${k + 1}`}
                    label={`Parcela ${k + 1}${agreedValue ? ` · ${brl(agreedValue)}` : ''}`}
                    mask="date"
                    value={x.br}
                    onChangeText={(v) => (k === 0 ? setFirstDueRaw(v) : setDueEdits((e) => ({ ...e, [k]: v })))}
                    error={x.br.length === 10 && !x.iso ? 'Data inválida' : null}
                    style={styles.dateCell}
                  />
                ))}
              </View>
              <Checkbox testID="flat-full-payoff" checked={fullPayoff} onChange={setFullPayoff} label="Quitação antecipada cobra todas as parcelas restantes (lucro inteiro)" />
              <Notice
                testID="agreed-notice"
                tone="info"
                text={`${agreedCalc ? `${agreedCount}× ${brl(agreedValue)} = ${brl(agreedCalc.totalCents)} a receber. Lucro de ${brl(agreedCalc.profitCents)} (${decimalText(agreedCalc.marginPercent)}% sobre ${brl(principal)}). ` : ''}Sem taxa de juros: o valor e as datas são os combinados com o cliente. Atraso, multa, cobrança e negociação funcionam como nas outras parcelas. Não aceita amortização.`}
              />
            </View>
          ) : null}
          {isAgreed ? null : type === 'INTEREST_ONLY' ? (
            <Notice tone="info" text="Projeção automática: a parcela 1 vence com principal + juros (quitação prevista) e o sistema cria 3 parcelas futuras só de juros. Se o cliente pagar só os juros, uma nova projeção é criada no final, sempre mantendo 3 à frente." />
          ) : isFlat ? (
            <Notice
              testID="flat-notice"
              tone="info"
              text={`${isDaily && principal ? `Cliente pega ${brl(principal)}${periodText ? ` e paga em ${periodText}` : ''}. ` : ''}${flatCalc ? `${flatLabel}. Lucro de ${brl(flatCalc.profitPer)} em cada parcela. ` : ''}A margem é fixa: o lucro é dividido igualmente nas parcelas, que começam no dia seguinte ao empréstimo (diária) ou no próximo período. Não aceita amortização.`}
            />
          ) : (
            <Notice tone="info" text="Tabela Price: parcelas fixas com juros sobre o saldo devedor." />
          )}
          <View style={styles.nav}>
            <Button title="← Voltar" variant="secondary" onPress={() => setStep(1)} />
            <Button testID="step2-next" title="Revisar →" onPress={() => void goReview()} />
          </View>
        </Card>
      )}

      {step === 3 && (
        <>
          <Card title="3. Revisão" style={{ marginBottom: 12 }}>
            <View style={styles.kvRow}>
              <KV k="Cliente" v={client?.fullName ?? '—'} />
              <KV k="Funcionário" v={lender?.name ?? '—'} />
              <KV k={isDaily ? 'Valor que pegou' : 'Principal'} v={brl(principal)} />
              {isAgreed ? <KV k="Parcela acordada" v={agreedCalc ? `${count}× ${brl(agreedValue)} · lucro ${brl(agreedCalc.profitCents)} (${decimalText(agreedCalc.marginPercent)}%)` : '—'} /> : isFlat ? <KV k="Margem" v={flatCalc ? `${decimalText(flatCalc.marginPercent)}% (lucro ${brl(flatCalc.profitCents)})` : '—'} /> : <KV k="Taxa" v={`${rate}% ${METHOD_LABEL[method]}`} />}
              <KV k="Multa diária" v={allowFee ? `${fine}% ao dia` : 'Não cobra'} />
              <KV k="Amortização" v={allowAmort && !isFlat && !isAgreed ? 'Aceita' : 'Não aceita'} />
              {isFlat ? <KV k="Domingos / feriados" v={`${skipSundays ? 'pula domingos' : 'cobra domingos'} · ${skipHolidays ? 'pula feriados' : 'cobra feriados'}`} /> : null}
              {isFlat || isAgreed ? <KV k="Quitação antecipada" v={fullPayoff ? 'Todas as parcelas restantes' : 'Só o capital restante'} /> : null}
              <KV k="Atraso longo" v={'value' in longLateParsed ? describeLongLate(longLateParsed.value) : '—'} />
              <KV k="Tipo" v={TYPES.find((t) => t.value === type)!.label} />
              {type !== 'INTEREST_ONLY' ? <KV k={isDaily ? 'Quantidade de dias' : 'Parcelas'} v={isFlat && periodText ? periodText : count} /> : null}
              <KV k="Liberação" v={release} />
              {preview ? <KV k="Vencimento final" v={dateBR(preview.dueDate)} /> : null}
              {preview ? <KV k={isFlat || isAgreed ? 'Lucro previsto' : 'Juros previstos'} v={brl(totalInterest)} /> : null}
            </View>
            {lock && lock.level !== 'OK' ? <Notice tone={lock.level === 'BLOCKED' ? 'danger' : 'warning'} text={`${lock.title}${lock.message ? ` - ${lock.message}` : ''}`} /> : null}
            {net.offline || previewLocal ? (
              <Notice
                testID="loan-offline-notice"
                tone="warning"
                text="Sem internet: as parcelas foram calculadas no aparelho e o empréstimo fica salvo para enviar quando a conexão voltar. A análise de crédito é feita nessa hora: se o cliente estiver bloqueado ou em risco, o envio aparece com erro em Envios pendentes."
              />
            ) : null}
          </Card>
          {previewing ? <Loading text="Calculando parcelas..." /> : null}
          <InlineError message={previewErr} />
          {preview ? (
            <Stack row={isDesktop} style={styles.row}>
              <Card title="Resumo" style={{ flex: 1 }}>
                {type === 'INTEREST_ONLY' && quit ? (
                  <>
                    <View style={styles.quit}>
                      <Text style={styles.quitLabel}>PARCELA DE QUITAÇÃO</Text>
                      <Text style={styles.quitVal}>{brl(quit.originalCents)}</Text>
                      <Text style={{ color: '#BFDBFE', fontWeight: '700' }}>vence {dateBR(quit.dueDate)} · {brl(quit.principalCents)} principal + {brl(quit.interestCents)} juros</Text>
                    </View>
                    <Text style={[styles.quitLabel, { marginTop: 12 }]}>3 PROJEÇÕES AUTOMÁTICAS (SÓ JUROS)</Text>
                    {projections.map((p) => (
                      <View key={p.number} style={styles.proj}>
                        <Text style={{ color: colors.text, fontWeight: '800' }}>Parcela {p.number}</Text>
                        <Text style={{ color: colors.textMuted, fontWeight: '700' }}>{dateBR(p.dueDate)}</Text>
                        <Text style={{ color: colors.text, fontWeight: '800' }}>{brl(p.originalCents)}</Text>
                        <Badge size="sm" text="🔄 Projeção Automática" bg="#334155" color="#E2E8F0" />
                      </View>
                    ))}
                  </>
                ) : (
                  <>
                    <View style={styles.quit}>
                      <Text style={styles.quitLabel}>{preview.installments.length} PARCELAS FIXAS DE</Text>
                      <Text style={styles.quitVal}>{brl(preview.installments[0]?.originalCents ?? 0)}</Text>
                      <Text style={{ color: '#BFDBFE', fontWeight: '700' }}>total {brl(preview.installments.reduce((s, i) => s + i.originalCents, 0))} · {isFlat || isAgreed ? 'lucro' : 'juros'} {brl(totalInterest)}</Text>
                      {isAgreed ? <Text testID="agreed-summary" style={{ color: '#BFDBFE', fontWeight: '700', marginTop: 4 }}>{`Parcela fixa acordada · você empresta ${brl(principal)} e recebe ${brl(preview.installments.reduce((s, i) => s + i.originalCents, 0))}`}</Text> : null}
                      {isFlat ? <Text testID="flat-summary" style={{ color: '#BFDBFE', fontWeight: '700', marginTop: 4 }}>{flatLabel} · 1ª em {dateBR(preview.installments[0]?.dueDate)}</Text> : null}
                    </View>
                  </>
                )}
              </Card>
              <Card title="Parcelas" style={{ flex: 1.3 }}>
                <InstallmentTimeline items={preview.installments} />
              </Card>
            </Stack>
          ) : null}
          <View style={styles.nav}>
            <Button title="← Voltar" variant="secondary" onPress={() => setStep(2)} />
            <Button testID="create-loan" title={blocked ? '🚫 Cliente bloqueado' : 'Criar Empréstimo'} variant={blocked ? 'dark' : 'success'} size="lg" disabled={!!blocked || !preview} loading={creating} onPress={() => void create()} />
          </View>
        </>
      )}

      <Modal
        testID="credit-modal"
        visible={!!modal}
        tone={modal?.level === 'BLOCKED' ? 'danger' : 'warning'}
        title={modal?.title ?? ''}
        onClose={() => setModal(null)}
        width={560}
        footer={
          modal?.level === 'BLOCKED' ? (
            <>
              <Button title="Fechar" variant="secondary" onPress={() => setModal(null)} />
              <Button title="🚫 Emprestar bloqueado" variant="dark" disabled />
            </>
          ) : (
            <>
              <Button title="Cancelar" variant="secondary" onPress={() => setModal(null)} />
              <Button testID="risk-confirm" title="Sim, emprestar mesmo assim" variant="warning" loading={creating} onPress={() => { setModal(null); void doCreate(true); }} />
            </>
          )
        }
      >
        <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700' }}>{modal?.message}</Text>
        {modal?.level === 'BLOCKED' ? <Text style={{ color: '#FCA5A5', marginTop: 10, fontWeight: '700' }}>Só o Super Admin pode desbloquear o cliente (com senha e motivo) na ficha do cliente.</Text> : null}
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  options: { gap: 10, marginTop: 4, marginBottom: 12 },
  datesTitle: { color: colors.label, fontWeight: '900', fontSize: 12, letterSpacing: 1, marginTop: 4 },
  datesGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  dateCell: { minWidth: 150, flexBasis: 150, flexGrow: 1, maxWidth: 220 },
  steps: { flexDirection: 'row', gap: 8, marginBottom: 14, flexWrap: 'wrap' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12 },
  stepN: { color: '#FFF', width: 24, height: 24, borderRadius: 12, textAlign: 'center', lineHeight: 24, fontWeight: '900', overflow: 'hidden' },
  stepLabel: { color: colors.text, fontWeight: '700' },
  selected: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.bg, borderRadius: 10, padding: 12, marginBottom: 12, borderWidth: 2, borderColor: colors.primary, flexWrap: 'wrap' },
  wallet: { color: colors.textMuted, fontWeight: '700', marginTop: 4 },
  nav: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 16, gap: 8 },
  row: { flexDirection: 'row', gap: 14 },
  kvRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 28 },
  quit: { backgroundColor: '#1E3A8A', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: colors.primary },
  quitLabel: { color: colors.label, fontWeight: '900', fontSize: 12, letterSpacing: 1 },
  quitVal: { color: '#FFFFFF', fontWeight: '900', fontSize: 30, marginVertical: 4 },
  proj: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 10, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#475569', marginTop: 8, flexWrap: 'wrap' },
});
