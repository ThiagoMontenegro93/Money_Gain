import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { api } from '@/api';
import type { MetricsClientRow, MetricsMonthRow } from '@/api/types';
import { BarChart, HBar } from '@/components/BarChart';
import { Screen } from '@/components/Screen';
import { Button, Card, Empty, ErrorState, Grid, Loading, Segmented, StatCard, Stack, Table } from '@/components/ui';
import { useAsync } from '@/hooks/useAsync';
import { useLayout } from '@/hooks/useLayout';
import { colors } from '@/theme';
import { brl } from '@/utils/format';

/** Cores das séries (validadas para o fundo escuro, inclusive para daltonismo). */
const SERIES = { capital: '#338ced', lucro: '#00a888', atraso: '#e76624', perda: '#eb6263' };
// comissão no gráfico mensal usa o laranja (3ª série), validado junto com azul e verde-água

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mesLabel = (ym: string) => `${MESES[Number(ym.slice(5, 7)) - 1]}/${ym.slice(2, 4)}`;
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
/** Eixo curto: R$ 12 mil, R$ 1,5 mi */
function brlShort(cents: number) {
  const r = cents / 100;
  if (r >= 1_000_000) return `R$ ${(r / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
  if (r >= 1_000) return `R$ ${(r / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return `R$ ${Math.round(r)}`;
}

type Period = '3' | '6' | '12' | '24';

function ClientList({ rows, color, value, sub, empty, onOpen, testID }: { rows: MetricsClientRow[]; color: string; value: (r: MetricsClientRow) => number; sub: (r: MetricsClientRow) => string; empty: string; onOpen: (id: string) => void; testID: string }) {
  if (rows.length === 0) return <Empty text={empty} icon="✅" />;
  const max = Math.max(...rows.map((r) => Math.abs(value(r))));
  return (
    <View testID={testID}>
      {rows.map((r, i) => (
        <HBar key={r.clientId} label={`${i + 1}. ${r.name}`} value={Math.abs(value(r))} max={max} color={color} right={brl(value(r))} sub={sub(r)} onPress={() => onOpen(r.clientId)} />
      ))}
    </View>
  );
}

export default function Metrics() {
  const router = useRouter();
  const { isDesktop, isWide, isPhone } = useLayout();
  const [period, setPeriod] = useState<Period>('12');
  const [showTable, setShowTable] = useState(false);
  const { data: m, error, loading, reload } = useAsync(() => api.metrics(Number(period)), [period]);
  const cols = isWide ? 4 : isDesktop ? 4 : 2;
  const openClient = (id: string) => router.push(`/clients/${id}`);

  return (
    <Screen
      title="Métricas do negócio"
      subtitle={m ? (m.scope === 'MINHA_CARTEIRA' ? 'Números da sua carteira' : 'Todos os empréstimos da empresa') : undefined}
      onRefresh={reload}
      refreshing={loading && !!m}
      actions={<Segmented<Period> value={period} onChange={setPeriod} testIDPrefix="period" options={[{ value: '3', label: isPhone ? '3m' : '3 meses' }, { value: '6', label: isPhone ? '6m' : '6 meses' }, { value: '12', label: isPhone ? '1 ano' : '12 meses' }, { value: '24', label: isPhone ? '2 anos' : '24 meses' }]} />}
    >
      {loading && !m ? <Loading /> : null}
      {error && !m ? <ErrorState message={error} onRetry={reload} /> : null}
      {m ? (
        <>
          <Text style={styles.section}>Onde está o dinheiro</Text>
          <Grid cols={cols}>
            <StatCard testID="m-na-rua" label="Dinheiro na rua" value={brl(m.resumo.capitalNaRuaCents)} icon="💰" color={SERIES.capital} sub={`Capital que ainda não voltou · ${m.indicadores.emprestimosAtivos} empréstimo(s) ativo(s)`} onPress={() => router.push('/loans')} />
            <StatCard testID="m-vai-voltar" label="Quanto vai voltar" value={brl(m.resumo.previstoReceberCents)} icon="📥" color={colors.info} sub={`Parcelas em aberto · lucro a realizar ${brl(m.resumo.lucroAReceberCents)}`} />
            <StatCard testID="m-30-dias" label="A receber em 30 dias" value={brl(m.resumo.previsto30DiasCents)} icon="📅" color="#A78BFA" sub="Vencendo em 30 dias + atrasados" />
            <StatCard testID="m-atraso" label="Capital em atraso" value={brl(m.atraso.capitalExpostoCents)} icon="⏰" color={SERIES.atraso} sub={`Parcelas vencidas ${brl(m.atraso.valorAtrasadoCents)} · ${m.atraso.clientes} cliente(s) · ${pct(m.atraso.inadimplenciaPercent)} da rua`} onPress={() => router.push('/clients?f=OVERDUE')} />
          </Grid>

          <Text style={styles.section}>Quanto o negócio rende</Text>
          <Grid cols={cols}>
            <StatCard testID="m-lucro" label="Lucro já recebido" value={brl(m.resumo.lucroRealizadoCents)} icon="📈" color={SERIES.lucro} sub={`Juros e multas ${brl(m.resumo.lucroBrutoCents)} − comissões ${brl(m.resumo.comissaoCents)}`} />
            <StatCard testID="m-mes" label="Recebendo por mês" value={brl(m.resumo.mediaRecebidoMesCents)} icon="🗓️" color={colors.success} sub={`Média dos 3 últimos meses · lucro ${brl(m.resumo.mediaLucroMesCents)}/mês · este mês ${brl(m.resumo.recebidoMesCents)}`} />
            <StatCard testID="m-perdas" label="Perdas" value={brl(m.resumo.perdasCents)} icon="💀" color={SERIES.perda} sub={`Marcados como perda ${brl(m.resumo.perdasEmprestimosPerdaCents)} · renegociações ${brl(m.resumo.perdasRenegociacaoCents)}`} onPress={() => router.push('/loans?status=PERDA')} />
            <StatCard testID="m-resultado" label="Resultado" value={brl(m.resumo.resultadoCents)} icon={m.resumo.resultadoCents >= 0 ? '✅' : '⚠️'} color={m.resumo.resultadoCents >= 0 ? colors.success : colors.danger} sub="Lucro recebido − perdas (desde o início)" />
          </Grid>

          <Grid cols={cols}>
            <StatCard label="Rendimento mensal" value={pct(m.indicadores.rendimentoMensalPercent)} color={colors.text} sub="Lucro médio do mês ÷ dinheiro na rua" />
            <StatCard label="Retorno sobre o emprestado" value={pct(m.indicadores.retornoSobreEmprestadoPercent)} color={colors.text} sub={`Resultado ÷ ${brl(m.resumo.emprestadoTotalCents)} já emprestados`} />
            <StatCard label="Perda sobre o emprestado" value={pct(m.indicadores.perdaSobreEmprestadoPercent)} color={colors.text} sub="Quanto do que saiu não volta" />
            <StatCard label="Ticket médio" value={brl(m.indicadores.ticketMedioCents)} color={colors.text} sub={`${m.indicadores.emprestimosLiberados} empréstimo(s) liberado(s)`} />
          </Grid>

          <Card title={`💵 Recebido por mês (últimos ${m.months} meses)`} right={<Button size="sm" variant="ghost" title={showTable ? 'Ver gráfico' : 'Ver tabela'} onPress={() => setShowTable((v) => !v)} />}>
            <Text style={styles.cardSub}>
              No período: recebido {brl(m.resumo.periodoRecebidoCents)} · lucro {brl(m.resumo.periodoLucroCents)} · emprestado {brl(m.resumo.periodoEmprestadoCents)}
            </Text>
            {showTable ? (
              <Table<MetricsMonthRow>
                testID="m-tabela"
                minWidth={640}
                rows={[...m.mensal].reverse()}
                keyOf={(r) => r.month}
                columns={[
                  { key: 'm', title: 'Mês', flex: 1, render: (r) => mesLabel(r.month) },
                  { key: 'r', title: 'Recebido', flex: 1, align: 'right', render: (r) => brl(r.recebidoCents) },
                  { key: 'c', title: 'Capital devolvido', flex: 1, align: 'right', render: (r) => brl(r.principalCents) },
                  { key: 'l', title: 'Lucro', flex: 1, align: 'right', render: (r) => brl(r.lucroCents) },
                  { key: 'k', title: 'Comissão', flex: 1, align: 'right', render: (r) => brl(r.comissaoCents) },
                  { key: 'e', title: 'Emprestado', flex: 1, align: 'right', render: (r) => `${brl(r.emprestadoCents)} (${r.novosEmprestimos})` },
                  { key: 'p', title: 'Perdas', flex: 1, align: 'right', render: (r) => brl(r.perdaCents) },
                ]}
              />
            ) : (
              <BarChart
                testID="m-chart-mensal"
                labels={m.mensal.map((r) => mesLabel(r.month))}
                series={[
                  // capital = recebido − juros/multas (inclui qualquer sobra que não seja juros), assim a pilha soma o recebido
                  { key: 'capital', label: 'Capital devolvido', color: SERIES.capital, values: m.mensal.map((r) => Math.max(0, r.recebidoCents - r.lucroCents - r.comissaoCents)) },
                  { key: 'lucro', label: 'Lucro (já sem comissão)', color: SERIES.lucro, values: m.mensal.map((r) => r.lucroCents) },
                  { key: 'comissao', label: 'Comissão', color: SERIES.atraso, values: m.mensal.map((r) => r.comissaoCents) },
                ]}
                fmt={brl}
                fmtAxis={brlShort}
                highlightLast="mês em andamento"
              />
            )}
          </Card>

          <Stack row={isDesktop} style={styles.row}>
            <Card title="🚀 Dinheiro novo na rua por mês" style={styles.col}>
              <BarChart testID="m-chart-emprestado" labels={m.mensal.map((r) => mesLabel(r.month))} series={[{ key: 'e', label: 'Emprestado', color: SERIES.capital, values: m.mensal.map((r) => r.emprestadoCents) }]} fmt={brl} fmtAxis={brlShort} height={180} />
            </Card>
            <Card title="🔮 Previsão de entrada (6 meses)" style={styles.col}>
              <BarChart testID="m-chart-previsao" labels={m.previsao.map((r) => mesLabel(r.month))} series={[{ key: 'p', label: 'Parcelas a receber', color: SERIES.lucro, values: m.previsao.map((r) => r.valorCents) }]} fmt={brl} fmtAxis={brlShort} height={180} />
              <Text style={styles.note}>O mês atual inclui as parcelas atrasadas. Empréstimos só de juros entram pela quitação prevista.</Text>
            </Card>
          </Stack>

          <Stack row={isDesktop} style={styles.row}>
            <Card title="⏰ Atraso por faixa de dias" style={styles.col} accent={SERIES.atraso}>
              {m.atraso.valorAtrasadoCents === 0 ? (
                <Empty text="Nenhuma parcela atrasada 🎉" icon="✅" />
              ) : (
                m.atraso.aging.map((a) => (
                  <HBar key={a.key} testID={`m-aging-${a.key}`} label={a.label} value={a.valorCents} max={Math.max(...m.atraso.aging.map((x) => x.valorCents))} color={SERIES.atraso} right={brl(a.valorCents)} sub={`${a.parcelas} parcela(s)`} />
                ))
              )}
              <Text style={styles.note}>Capital parado em atraso (principal das parcelas vencidas): {brl(m.atraso.principalAtrasadoCents)}</Text>
            </Card>
            <Card title="🧩 Por modalidade" style={styles.col}>
              {m.modalidades.length === 0 ? <Empty text="Sem empréstimos ativos" /> : null}
              {m.modalidades.map((x) => (
                <HBar key={x.label} label={x.label} value={x.naRuaCents} max={Math.max(...m.modalidades.map((y) => y.naRuaCents), 1)} color={SERIES.capital} right={brl(x.naRuaCents)} sub={`Na rua · ${x.loans} ativo(s) · lucro já recebido ${brl(x.lucroCents)}`} />
              ))}
            </Card>
          </Stack>

          <Text style={styles.section}>Clientes ({m.clientes.total})</Text>
          <Stack row={isDesktop} style={styles.row}>
            <Card title="🏆 Mais dão lucro" style={styles.col} accent={SERIES.lucro}>
              <ClientList testID="m-top-lucro" rows={m.clientes.maisLucro} color={SERIES.lucro} value={(r) => r.resultadoCents} empty="Nenhum cliente com lucro ainda" onOpen={openClient} sub={(r) => `Emprestado ${brl(r.emprestadoCents)} · retorno ${pct(r.retornoPercent)}${r.atrasadoCents ? ` · ⏰ atrasado ${brl(r.atrasadoCents)}` : ''}`} />
            </Card>
            <Card title="📉 Dão prejuízo" style={styles.col} accent={SERIES.perda}>
              <ClientList testID="m-top-prejuizo" rows={m.clientes.prejuizo} color={SERIES.perda} value={(r) => r.resultadoCents} empty="Nenhum cliente no prejuízo 🎉" onOpen={openClient} sub={(r) => `Perdido ${brl(r.perdaCents)} · lucro recebido ${brl(r.lucroCents)}`} />
            </Card>
            <Card title="🚨 Maior risco agora" style={styles.col} accent={SERIES.atraso}>
              <ClientList testID="m-top-risco" rows={m.clientes.emRisco} color={SERIES.atraso} value={(r) => r.atrasadoCents} empty="Nenhum cliente em atraso 🎉" onOpen={openClient} sub={(r) => `Atrasado há até ${r.maxDiasAtraso} dia(s) · na rua ${brl(r.naRuaCents)}`} />
            </Card>
          </Stack>

          {m.funcionarios.length > 0 ? (
            <Card title="🧑‍💼 Por funcionário">
              <Table
                minWidth={640}
                rows={m.funcionarios}
                keyOf={(r) => r.userId}
                columns={[
                  { key: 'n', title: 'Quem emprestou', flex: 2, render: (r) => r.name },
                  { key: 'r', title: 'Na rua', flex: 1, align: 'right', render: (r) => brl(r.naRuaCents) },
                  { key: 'a', title: 'Ativos', width: 70, align: 'right', render: (r) => String(r.loansAtivos) },
                  { key: 'l', title: 'Lucro recebido', flex: 1, align: 'right', render: (r) => brl(r.lucroCents) },
                  { key: 't', title: 'Em atraso', flex: 1, align: 'right', render: (r) => brl(r.atrasadoCents) },
                ]}
              />
            </Card>
          ) : null}

          <Text style={styles.foot}>
            Lucro = juros + multas dos pagamentos aprovados, já sem a comissão. Perdas = capital perdido em negociações + saldo dos empréstimos marcados como perda. Pagamentos aguardando aprovação ainda não contam.
          </Text>
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { color: colors.textMuted, fontWeight: '800', fontSize: 13, letterSpacing: 1, textTransform: 'uppercase', marginTop: 8, marginBottom: 8 },
  row: { flexDirection: 'row', gap: 12, marginTop: 12, marginBottom: 12 },
  col: { flex: 1 },
  cardSub: { color: colors.textMuted, fontSize: 13, marginBottom: 10 },
  note: { color: colors.textDim, fontSize: 12, marginTop: 8 },
  foot: { color: colors.textDim, fontSize: 12, marginTop: 4, marginBottom: 24 },
});
