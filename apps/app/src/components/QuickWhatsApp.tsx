import React, { useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatBRL, isoToBR, pickMessageInstallment, renderTemplate, waLink, type QuickTemplate } from '@lendcontrol/core';
import { api } from '../api';
import { ApiError, errorMessage, request } from '../api/http';
import type { LoanDetail } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { submitOrQueue } from '../offline/outbox';
import { colors } from '../theme';
import { useToast } from './Toast';
import { Button, Input, Modal } from './ui';

type Inst = LoanDetail['installments'][number];

/**
 * Cobrança com um toque: cada botão é um modelo pronto. Tocou, o WhatsApp do cliente abre com a mensagem
 * preenchida (nome, valor, vencimento, atraso, PIX). Sem internet a mensagem é montada no aparelho com os
 * dados guardados e o registro da cobrança sobe depois.
 */
export function QuickWhatsApp({
  clientId,
  clientName,
  whatsapp,
  loanIds,
  loanId,
  installments,
  onSent,
}: {
  clientId: string;
  clientName: string;
  whatsapp: string | null;
  /** Empréstimos em aberto do cliente (para montar a mensagem sem internet na ficha do cliente). */
  loanIds?: string[];
  /** Na tela do empréstimo: a mensagem usa a parcela deste empréstimo. */
  loanId?: string;
  installments?: Inst[];
  onSent?: () => void;
}) {
  const toast = useToast();
  const { data } = useAsync(() => api.messaging.quickTemplates(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [fallback, setFallback] = useState<{ url: string; text: string } | null>(null);

  /** Mensagem montada no aparelho (sem internet). */
  const offlineMessage = async (tpl: QuickTemplate) => {
    let list: Inst[] = installments ?? [];
    let total = 0;
    const ids = loanId ? [loanId] : (loanIds ?? []);
    for (const id of ids) {
      try {
        const d = await request<LoanDetail>('GET', `/loans/${encodeURIComponent(id)}`);
        if (!installments) list = list.concat(d.installments);
        total += d.quote?.payoff?.amountCents ?? 0;
      } catch {
        /* sem cache deste empréstimo */
      }
    }
    const inst = pickMessageInstallment(list);
    const text = renderTemplate(tpl.text, {
      nome: clientName.trim().split(/\s+/)[0],
      valor: inst ? formatBRL(inst.originalCents) : '',
      vencimento: inst ? isoToBR(inst.dueDate) : '',
      valor_atualizado: formatBRL(inst ? inst.updatedCents : total),
      dias_atraso: String(inst?.diasAtraso ?? 0),
      pix_chave: data?.pixKey ?? '',
      total_aberto: formatBRL(total),
    });
    void submitOrQueue({
      kind: 'attempt',
      label: `WhatsApp com um toque (${tpl.label}) · ${clientName}`,
      path: `/clients/${encodeURIComponent(clientId)}/collection-attempts`,
      body: { type: 'WHATSAPP', result: `WhatsApp com um toque: ${tpl.label}` },
      meta: { clientId },
    }).catch(() => undefined);
    return { text, waLink: waLink(whatsapp!, text) };
  };

  const send = async (tpl: QuickTemplate) => {
    if (!whatsapp) return toast('Cliente sem WhatsApp cadastrado', 'error');
    // no navegador a aba precisa ser aberta já no toque (senão o bloqueador de pop-up impede)
    const win = Platform.OS === 'web' && typeof window !== 'undefined' ? window.open('', '_blank') : null;
    setBusy(tpl.id);
    try {
      let r: { text: string; waLink: string | null };
      try {
        r = await api.clients.quickMessage(clientId, { templateId: tpl.id, ...(loanId ? { loanId } : {}) });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 0)) throw e;
        r = await offlineMessage(tpl);
      }
      const url = r.waLink ?? '';
      if (win) {
        win.location.href = url;
      } else if (Platform.OS === 'web') {
        setFallback({ url, text: r.text });
      } else {
        await Linking.openURL(url).catch(() => setFallback({ url, text: r.text }));
      }
      toast(`WhatsApp aberto: ${tpl.label}`);
      onSent?.();
    } catch (e) {
      win?.close();
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const list = data?.templates ?? [];
  return (
    <View testID="quick-wa" style={{ gap: 8 }}>
      <Text style={styles.title}>💬 Cobrar no WhatsApp com um toque</Text>
      {!whatsapp ? <Text style={styles.dim}>Cadastre o WhatsApp do cliente para usar os modelos.</Text> : null}
      <View style={styles.row}>
        {list.map((t) => (
          <Pressable
            key={t.id}
            testID={`quick-wa-${t.id}`}
            accessibilityRole="button"
            disabled={!whatsapp || !!busy}
            onPress={() => void send(t)}
            style={({ pressed }) => [styles.chip, (!whatsapp || (busy && busy !== t.id)) && { opacity: 0.5 }, pressed && { backgroundColor: '#14532D' }]}
          >
            <Text style={styles.chipText}>{busy === t.id ? '⏳ Abrindo...' : t.label}</Text>
          </Pressable>
        ))}
      </View>
      <Modal
        testID="quick-wa-modal"
        visible={!!fallback}
        title="Mensagem pronta"
        onClose={() => setFallback(null)}
        width={560}
        footer={
          <>
            <Button title="Fechar" variant="secondary" onPress={() => setFallback(null)} />
            <Button title="Abrir no WhatsApp" icon="💬" variant="success" onPress={() => fallback && Linking.openURL(fallback.url)} />
          </>
        }
      >
        <Input label="Mensagem" value={fallback?.text ?? ''} editable={false} multiline rows={5} />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.text, fontWeight: '800', fontSize: 14 },
  dim: { color: colors.textMuted, fontSize: 13 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.success, backgroundColor: 'rgba(34,197,94,0.12)', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 10, minHeight: 44, justifyContent: 'center' },
  chipText: { color: '#BBF7D0', fontWeight: '800', fontSize: 14 },
});
