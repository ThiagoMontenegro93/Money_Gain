import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { QUICK_TEMPLATES_MAX, TEMPLATE_VARS } from '@lendcontrol/core';
import { api } from '../api';
import { errorMessage } from '../api/http';
import type { QuickTemplate } from '../api/types';
import { useAsync } from '../hooks/useAsync';
import { colors } from '../theme';
import { useToast } from './Toast';
import { Button, Card, ErrorState, InlineError, Input, Loading, Notice } from './ui';

const VARS = TEMPLATE_VARS.filter((v) => v !== 'fiador_nome');

/** Configurações > Templates: modelos do botão "Cobrar no WhatsApp com um toque". */
export function QuickTemplatesEditor({ editable }: { editable: boolean }) {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.messaging.quickTemplates(), []);
  const [list, setList] = useState<QuickTemplate[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);

  useEffect(() => {
    if (data) setList(data.templates.map((t) => ({ ...t })));
  }, [data]);

  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;

  const edit = (i: number, p: Partial<QuickTemplate>) => setList((l) => l.map((t, j) => (j === i ? { ...t, ...p } : t)));
  const save = async (next: QuickTemplate[] | null) => {
    const bad = next?.find((t) => !t.label.trim() || t.text.trim().length < 5);
    if (bad) return setErr('Cada modelo precisa de um nome e de uma mensagem');
    setErr(null);
    setBusy(next ? 'save' : 'reset');
    try {
      await api.messaging.saveQuickTemplates(next);
      toast(next ? 'Modelos de cobrança salvos' : 'Modelos prontos restaurados');
      reload();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title="⚡ Cobrança com um toque (modelos)" style={{ marginBottom: 16 }} testID="quick-templates">
      <Text style={styles.dim}>
        Estes modelos aparecem como botões na ficha do cliente e no empréstimo. Um toque abre o WhatsApp do cliente com a mensagem já preenchida.
        {editable ? ' Toque numa variável para inseri-la no fim do texto.' : ' Somente o dono edita os modelos.'}
      </Text>
      {data?.isDefault ? <Notice tone="info" text="Usando os modelos prontos do sistema." /> : null}
      {list.map((t, i) => (
        <View key={`${t.id}-${i}`} style={styles.item} testID={`qt-item-${i}`}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Input testID={`qt-label-${i}`} label="Nome do botão" value={t.label} onChangeText={(label) => edit(i, { label })} editable={editable} style={{ flexGrow: 1, flexBasis: 200, maxWidth: 320 }} />
            {editable ? <Button testID={`qt-remove-${i}`} size="sm" variant="ghost" title="Remover" icon="🗑️" onPress={() => setList((l) => l.filter((_, j) => j !== i))} style={{ marginBottom: 14 }} /> : null}
          </View>
          <Input testID={`qt-text-${i}`} label="Mensagem" value={t.text} onChangeText={(text) => edit(i, { text })} editable={editable} multiline rows={3} />
          {editable ? (
            <View style={styles.vars}>
              {VARS.map((v) => (
                <Pressable key={v} onPress={() => edit(i, { text: `${t.text}${t.text.endsWith(' ') || !t.text ? '' : ' '}{${v}}` })}>
                  <Text style={styles.var}>{`{${v}}`}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ))}
      <InlineError message={err} />
      {editable ? (
        <View style={styles.btns}>
          <Button testID="qt-add" title="Novo modelo" icon="➕" variant="secondary" disabled={list.length >= QUICK_TEMPLATES_MAX} onPress={() => setList((l) => [...l, { id: `modelo-${Date.now().toString(36)}`, label: '', text: 'Olá {nome}, ' }])} />
          <Button testID="qt-save" title="Salvar modelos" icon="💾" loading={busy === 'save'} onPress={() => void save(list)} />
          <Button testID="qt-reset" title="Restaurar modelos prontos" variant="ghost" loading={busy === 'reset'} onPress={() => void save(null)} />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  dim: { color: colors.textMuted, fontSize: 13, marginBottom: 8 },
  item: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, marginTop: 8 },
  vars: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: -4, marginBottom: 6 },
  var: { color: '#BFDBFE', backgroundColor: '#1E3A8A', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, fontSize: 12, fontWeight: '700', overflow: 'hidden' },
  btns: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
});
