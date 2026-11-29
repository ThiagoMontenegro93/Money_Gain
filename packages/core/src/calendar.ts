/**
 * Dias de cobrança: domingos e feriados nacionais podem ficar fora do cronograma (opção do empréstimo).
 * Feriados: fixos nacionais + Carnaval (seg e ter), Sexta-feira Santa e Corpus Christi (calculados pela Páscoa).
 */
import { addDays, ISODate, parseISO, toISO } from './dates';

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function easter(year: number): ISODate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toISO(year, month, day);
}

const FIXED = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];
const cache = new Map<number, Set<ISODate>>();

export function holidays(year: number): Set<ISODate> {
  let s = cache.get(year);
  if (s) return s;
  const e = easter(year);
  s = new Set<ISODate>([...FIXED.map((md) => `${year}-${md}`), addDays(e, -48), addDays(e, -47), addDays(e, -2), addDays(e, 60)]);
  cache.set(year, s);
  return s;
}

export const isHoliday = (d: ISODate) => holidays(parseISO(d).y).has(d);
/** 0 = domingo ... 6 = sábado */
export const weekday = (d: ISODate) => {
  const { y, m, day } = parseISO(d);
  return new Date(Date.UTC(y, m - 1, day)).getUTCDay();
};

export interface SkipDays {
  skipSundays?: boolean;
  skipHolidays?: boolean;
}
export const isChargeDay = (d: ISODate, o: SkipDays) => !(o.skipSundays && weekday(d) === 0) && !(o.skipHolidays && isHoliday(d));

/** Próximo dia de cobrança a partir de `d` (inclusive). */
export function nextChargeDay(d: ISODate, o: SkipDays): ISODate {
  let x = d;
  for (let i = 0; i < 30 && !isChargeDay(x, o); i++) x = addDays(x, 1);
  return x;
}
