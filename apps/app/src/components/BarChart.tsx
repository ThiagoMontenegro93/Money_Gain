import React, { useState } from 'react';
import { LayoutChangeEvent, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg';
import { colors } from '../theme';

export interface BarSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

/** Retângulo com cantos de 4px só no topo (a base fica presa no eixo). */
function topRounded(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M ${x} ${y + h} L ${x} ${y + rr} Q ${x} ${y} ${x + rr} ${y} L ${x + w - rr} ${y} Q ${x + w} ${y} ${x + w} ${y + rr} L ${x + w} ${y + h} Z`;
}

/** Topo do eixo "redondo" (a metade também fica redonda: 1,5 mil, 2 mil, 2,5 mil...). */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = [1, 2, 3, 4, 5, 6, 8, 10].find((x) => n <= x) ?? 10;
  return step * p;
}

const FONT = Platform.OS === 'web' ? 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' : undefined;

/**
 * Barras (empilhadas ou de uma série) em SVG. Toque/passe o mouse numa coluna para ver os valores.
 * Valores em centavos; `fmt` formata para o rótulo e a dica, `fmtAxis` para o eixo.
 */
export function BarChart({
  labels,
  series,
  fmt,
  fmtAxis,
  height = 220,
  highlightLast,
  testID,
}: {
  labels: string[];
  series: BarSeries[];
  fmt: (v: number) => string;
  fmtAxis?: (v: number) => string;
  height?: number;
  /** Marca a última coluna como parcial (mês corrente). */
  highlightLast?: string;
  testID?: string;
}) {
  const [w, setW] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const onLayout = (e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width);
  const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((s, se) => s + Math.max(0, se.values[i] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const padL = 56, padB = 22, padT = 8;
  const plotW = Math.max(0, w - padL - 4);
  const plotH = height - padB - padT;
  const colW = n ? plotW / n : 0;
  const barW = Math.max(6, Math.min(36, colW * 0.6));
  const y = (v: number) => padT + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  // rótulos do eixo contados a partir do último mês, para nunca encavalar
  const every = colW < 44 ? Math.ceil(44 / Math.max(colW, 1)) : 1;
  const axis = fmtAxis ?? fmt;

  return (
    <View testID={testID}>
      {series.length > 1 ? (
        <View style={styles.legend}>
          {series.map((s) => (
            <View key={s.key} style={styles.legendItem}>
              <View style={[styles.swatch, { backgroundColor: s.color }]} />
              <Text style={styles.legendText}>{s.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View onLayout={onLayout} style={{ height }}>
        {w > 0 ? (
          <Svg width={w} height={height}>
            {ticks.map((t) => (
              <React.Fragment key={t}>
                <Line x1={padL} x2={w - 4} y1={y(t)} y2={y(t)} stroke={colors.border} strokeWidth={1} strokeDasharray={t === 0 ? undefined : '3 4'} />
                <SvgText x={padL - 6} y={y(t) + 4} fill={colors.textDim} fontSize={10} fontFamily={FONT} textAnchor="end">
                  {axis(t)}
                </SvgText>
              </React.Fragment>
            ))}
            {labels.map((lab, i) => {
              const cx = padL + colW * i + colW / 2;
              let base = 0;
              const segs = series.map((s) => {
                const v = Math.max(0, s.values[i] ?? 0);
                const y0 = y(base);
                base += v;
                const y1 = y(base);
                return { key: s.key, color: s.color, y1, h: y0 - y1 };
              });
              const lastIdx = segs.map((s) => s.h > 0).lastIndexOf(true);
              const dim = sel !== null && sel !== i;
              return (
                <React.Fragment key={lab + i}>
                  {segs.map((s, k) =>
                    s.h > 0 ? (
                      <Path
                        key={s.key}
                        // 2px de respiro entre segmentos empilhados; só o topo da pilha é arredondado
                        d={(() => {
                          const h = Math.max(0, s.h - (k > 0 ? 2 : 0));
                          const x = cx - barW / 2;
                          return k === lastIdx ? topRounded(x, s.y1, barW, h, 4) : `M ${x} ${s.y1} h ${barW} v ${h} h ${-barW} Z`;
                        })()}
                        fill={s.color}
                        opacity={dim ? 0.45 : highlightLast && i === n - 1 ? 0.75 : 1}
                      />
                    ) : null,
                  )}
                  {(n - 1 - i) % every === 0 ? (
                    <SvgText x={cx} y={height - 6} fill={sel === i ? colors.text : colors.textMuted} fontSize={10} fontFamily={FONT} textAnchor="middle">
                      {lab}
                    </SvgText>
                  ) : null}
                </React.Fragment>
              );
            })}
          </Svg>
        ) : null}
        {/* áreas de toque maiores que a barra */}
        {w > 0
          ? labels.map((lab, i) => (
              <Pressable
                key={'hit' + i}
                testID={testID ? `${testID}-col-${i}` : undefined}
                onPress={() => setSel(sel === i ? null : i)}
                onHoverIn={() => setSel(i)}
                onHoverOut={() => setSel((s) => (s === i ? null : s))}
                style={{ position: 'absolute', left: padL + colW * i, top: 0, width: colW, height }}
              />
            ))
          : null}
      </View>
      <View style={styles.tip}>
        {sel === null ? (
          <Text style={styles.tipHint}>Toque ou passe o mouse numa barra para ver os valores.</Text>
        ) : (
          <>
            <Text style={styles.tipTitle}>
              {labels[sel]}
              {highlightLast && sel === n - 1 ? ` · ${highlightLast}` : ''}
            </Text>
            {series.map((s) => (
              <View key={s.key} style={styles.tipRow}>
                <View style={[styles.swatch, { backgroundColor: s.color }]} />
                <Text style={styles.tipLabel}>{s.label}</Text>
                <Text style={styles.tipValue}>{fmt(s.values[sel] ?? 0)}</Text>
              </View>
            ))}
            {series.length > 1 ? (
              <View style={styles.tipRow}>
                <View style={[styles.swatch, { backgroundColor: 'transparent' }]} />
                <Text style={[styles.tipLabel, { fontWeight: '800' }]}>Total</Text>
                <Text style={styles.tipValue}>{fmt(totals[sel])}</Text>
              </View>
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

/** Barra horizontal com rótulo e valor (rankings e faixas). */
export function HBar({ label, value, max, color, right, sub, onPress, testID }: { label: string; value: number; max: number; color: string; right: string; sub?: string; onPress?: () => void; testID?: string }) {
  const p = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <Pressable testID={testID} onPress={onPress} disabled={!onPress} style={({ hovered }: { hovered?: boolean; pressed: boolean }) => [styles.hRow, hovered && onPress ? { backgroundColor: colors.surface2 } : null]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text style={styles.hLabel} numberOfLines={1}>{label}</Text>
        <Text style={styles.hValue}>{right}</Text>
      </View>
      <View style={styles.hTrack}>
        <View style={{ width: `${p}%`, height: '100%', backgroundColor: color, borderRadius: 4 }} />
      </View>
      {sub ? <Text style={styles.hSub} numberOfLines={2}>{sub}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginBottom: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  legendText: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  tip: { marginTop: 8, padding: 10, borderRadius: 8, backgroundColor: colors.surface2, minHeight: 40 },
  tipHint: { color: colors.textDim, fontSize: 12 },
  tipTitle: { color: colors.text, fontWeight: '800', marginBottom: 4 },
  tipRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 1 },
  tipLabel: { color: colors.textMuted, flex: 1, fontSize: 13 },
  tipValue: { color: colors.text, fontWeight: '800', fontSize: 13 },
  hRow: { paddingVertical: 8, paddingHorizontal: 6, borderRadius: 8 },
  hLabel: { color: colors.text, fontWeight: '700', flexShrink: 1 },
  hValue: { color: colors.text, fontWeight: '800' },
  hTrack: { height: 8, backgroundColor: '#0B1220', borderRadius: 4, overflow: 'hidden', marginTop: 6 },
  hSub: { color: colors.textMuted, fontSize: 12, marginTop: 4 },
});
