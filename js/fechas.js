// Fechas locales como cadenas 'YYYY-MM-DD'. Modulo puro: aritmetica propia, sin zonas horarias.

const DIAS_CORTO = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DIAS_LARGO = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];

const FORMATO = /^(\d{4})-(\d{2})-(\d{2})$/;

function esBisiesto(a) {
  return (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;
}

function diasDelMes(a, m) {
  if (m === 2) return esBisiesto(a) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

// → [anio, mes, dia] o null si no es una fecha real
function partes(s) {
  if (typeof s !== 'string') return null;
  const r = FORMATO.exec(s);
  if (!r) return null;
  const a = Number(r[1]);
  const m = Number(r[2]);
  const d = Number(r[3]);
  if (m < 1 || m > 12 || d < 1 || d > diasDelMes(a, m)) return null;
  return [a, m, d];
}

function partesObligatorias(s) {
  const p = partes(s);
  if (!p) throw new RangeError(`Fecha no válida: ${String(s)}`);
  return p;
}

// Dias transcurridos desde 1970-01-01 (calendario gregoriano proleptico)
function aNumero([a, m, d]) {
  const y = m <= 2 ? a - 1 : a;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function deNumero(n) {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const a = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return componer(a, m, d);
}

function dos(n) {
  return n < 10 ? `0${n}` : String(n);
}

// Solo años 0000–9999: fuera de ese rango no hay cadena 'YYYY-MM-DD' que lo represente.
function componer(a, m, d) {
  if (!Number.isInteger(a) || a < 0 || a > 9999 || !Number.isInteger(m) || !Number.isInteger(d)) {
    throw new RangeError('Fecha fuera del rango admitido (años 0000 a 9999)');
  }
  return `${String(a).padStart(4, '0')}-${dos(m)}-${dos(d)}`;
}

/** 'YYYY-MM-DD' válida (fecha real). */
export function esFecha(s) {
  return partes(s) !== null;
}

/** Fecha local de `date` como 'YYYY-MM-DD'. */
export function hoyLocal(date = new Date()) {
  if (typeof date?.getTime !== 'function' || Number.isNaN(date.getTime())) throw new RangeError('Fecha no válida');
  return componer(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Suma `n` días (puede ser negativo). */
export function sumarDias(fecha, n) {
  if (!Number.isInteger(n)) throw new RangeError(`Número de días no válido: ${String(n)}`);
  return deNumero(aNumero(partesObligatorias(fecha)) + n);
}

/** b − a en días. */
export function diasEntre(a, b) {
  return aNumero(partesObligatorias(b)) - aNumero(partesObligatorias(a));
}

/** 0 = domingo … 6 = sábado. */
export function diaSemana(fecha) {
  const n = aNumero(partesObligatorias(fecha));
  return (((n + 4) % 7) + 7) % 7; // 1970-01-01 fue jueves
}

/** Fechas de `desde` a `hasta`, ambas incluidas ([] si hasta < desde). */
export function rango(desde, hasta) {
  const ini = aNumero(partesObligatorias(desde));
  const fin = aNumero(partesObligatorias(hasta));
  const res = [];
  for (let n = ini; n <= fin; n++) res.push(deNumero(n));
  return res;
}

/**
 * 'corto' → 'mar 1 dic', 'largo' → 'martes, 1 de diciembre', 'num' → '1/12'.
 * Si la fecha no es válida devuelve la cadena vacía (no lanza: se usa para pintar).
 */
export function formatear(fecha, estilo = 'corto') {
  const p = partes(fecha);
  if (!p) return '';
  const [, m, d] = p;
  if (estilo === 'num') return `${d}/${m}`;
  const ds = diaSemana(fecha);
  if (estilo === 'largo') return `${DIAS_LARGO[ds]}, ${d} de ${MESES_LARGO[m - 1]}`;
  return `${DIAS_CORTO[ds]} ${d} ${MESES_CORTO[m - 1]}`;
}
