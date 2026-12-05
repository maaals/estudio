import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esFecha, hoyLocal, sumarDias, diasEntre, diaSemana, rango, formatear } from '../js/fechas.js';

// Referencia independiente basada en Date en UTC
const aDia = (f) => {
  const [a, m, d] = f.split('-').map(Number);
  return Date.UTC(a, m - 1, d) / 86400000;
};
const deDia = (n) => new Date(n * 86400000).toISOString().slice(0, 10);

test('esFecha acepta solo fechas reales con formato YYYY-MM-DD', () => {
  for (const f of ['2026-12-01', '2027-01-24', '2024-02-29', '2000-02-29', '1999-12-31']) {
    assert.equal(esFecha(f), true, f);
  }
  for (const f of ['2026-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-12-00',
    '2026-12-32', '2026-1-01', '26-12-01', '2026/12/01', '2026-12-01T00:00', ' 2026-12-01', '',
    null, undefined, 20261201, {}, new Date()]) {
    assert.equal(esFecha(f), false, String(f));
  }
});

test('hoyLocal usa la hora local, no UTC', () => {
  assert.equal(hoyLocal(new Date(2026, 11, 1, 0, 5)), '2026-12-01');
  assert.equal(hoyLocal(new Date(2026, 11, 1, 23, 55)), '2026-12-01');
  assert.equal(hoyLocal(new Date(2027, 0, 9, 12, 0)), '2027-01-09');
  assert.match(hoyLocal(), /^\d{4}-\d{2}-\d{2}$/);
});

test('sumarDias cruza meses, años y bisiestos', () => {
  assert.equal(sumarDias('2026-12-01', 0), '2026-12-01');
  assert.equal(sumarDias('2026-12-31', 1), '2027-01-01');
  assert.equal(sumarDias('2027-01-01', -1), '2026-12-31');
  assert.equal(sumarDias('2024-02-28', 1), '2024-02-29');
  assert.equal(sumarDias('2024-02-28', 2), '2024-03-01');
  assert.equal(sumarDias('2026-02-28', 1), '2026-03-01');
  assert.equal(sumarDias('2026-12-01', 54), '2027-01-24');
  // cambio de hora de primavera y otoño: no debe saltarse ni repetir días
  assert.equal(sumarDias('2027-03-27', 1), '2027-03-28');
  assert.equal(sumarDias('2027-03-28', 1), '2027-03-29');
  assert.equal(sumarDias('2026-10-24', 1), '2026-10-25');
  assert.equal(sumarDias('2026-10-25', 1), '2026-10-26');
});

test('sumarDias, diasEntre y diaSemana coinciden con una referencia en UTC', () => {
  const base = aDia('1995-01-01');
  for (let k = 0; k < 4000; k++) {
    const n = base + k * 7 + (k % 5);
    const f = deDia(n);
    assert.equal(esFecha(f), true);
    assert.equal(sumarDias('1995-01-01', n - base), f);
    assert.equal(diasEntre('1995-01-01', f), n - base);
    assert.equal(diasEntre(f, '1995-01-01'), base - n);
    assert.equal(diaSemana(f), new Date(n * 86400000).getUTCDay());
    assert.equal(sumarDias(f, -(n - base)), '1995-01-01');
  }
});

test('diasEntre y diaSemana: casos conocidos', () => {
  assert.equal(diasEntre('2026-12-01', '2027-01-24'), 54);
  assert.equal(diasEntre('2027-01-24', '2026-12-01'), -54);
  assert.equal(diasEntre('2026-12-01', '2026-12-01'), 0);
  assert.equal(diaSemana('2026-12-01'), 2); // martes
  assert.equal(diaSemana('2027-01-24'), 0); // domingo
  assert.equal(diaSemana('2027-01-30'), 6); // sábado
  assert.equal(diaSemana('1970-01-01'), 4);
  assert.equal(diaSemana('1969-12-31'), 3);
});

test('rango incluye ambos extremos y es vacío si hasta < desde', () => {
  assert.deepEqual(rango('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(rango('2026-12-01', '2026-12-01'), ['2026-12-01']);
  assert.deepEqual(rango('2026-12-02', '2026-12-01'), []);
  assert.equal(rango('2026-12-01', '2027-01-30').length, 61);
});

test('formatear en los tres estilos', () => {
  assert.equal(formatear('2026-12-01', 'corto'), 'mar 1 dic');
  assert.equal(formatear('2026-12-01', 'largo'), 'martes, 1 de diciembre');
  assert.equal(formatear('2026-12-01', 'num'), '1/12');
  assert.equal(formatear('2027-01-30', 'corto'), 'sáb 30 ene');
  assert.equal(formatear('2027-01-27', 'largo'), 'miércoles, 27 de enero');
  assert.equal(formatear('2027-01-24', 'corto'), 'dom 24 ene');
  assert.equal(formatear('2027-09-05', 'num'), '5/9');
  assert.equal(formatear('2026-12-01'), 'mar 1 dic'); // estilo por defecto
  assert.equal(formatear('no-es-fecha', 'corto'), '');
  assert.equal(formatear(undefined, 'largo'), '');
});

test('regresión: fuera de los años 0000-9999 se lanza un error en vez de devolver algo que no es una fecha', () => {
  // dentro del rango, hasta el borde
  assert.equal(sumarDias('9999-12-30', 1), '9999-12-31');
  assert.equal(sumarDias('0000-01-02', -1), '0000-01-01');
  assert.equal(sumarDias('0000-12-31', 1), '0001-01-01');
  assert.equal(esFecha('0000-02-29'), true); // el año 0 es bisiesto en el calendario proléptico
  assert.equal(diasEntre('0000-01-01', '9999-12-31'), 3652424);
  assert.deepEqual(rango('9999-12-30', '9999-12-31'), ['9999-12-30', '9999-12-31']);
  // fuera del rango (antes devolvía '10000-01-01', '00-1-12-31' o '-711-01-03')
  assert.throws(() => sumarDias('9999-12-31', 1), RangeError);
  assert.throws(() => sumarDias('0000-01-01', -1), RangeError);
  assert.throws(() => sumarDias('2026-12-01', -1000000), RangeError);
  assert.throws(() => sumarDias('2026-12-01', 1e9), RangeError);
  assert.throws(() => sumarDias('2026-12-01', Infinity), RangeError);
  assert.throws(() => sumarDias('2026-12-01', NaN), RangeError);
  // todo lo que devuelve sumarDias es una fecha
  assert.equal(sumarDias('9999-12-31', -3652424), '0000-01-01');
  assert.equal(sumarDias('0000-01-01', 3652424), '9999-12-31');
  for (const n of [2912108, 1000000, -1, -365, -739000]) {
    assert.equal(esFecha(sumarDias('2026-12-01', n)), true, `2026-12-01 + ${n}`);
  }
});

test('regresión: hoyLocal rechaza lo que no es un Date válido', () => {
  // antes devolvía '0NaN-NaN-NaN'
  assert.throws(() => hoyLocal(new Date(NaN)), RangeError);
  assert.throws(() => hoyLocal(new Date('no es una fecha')), RangeError);
  assert.throws(() => hoyLocal('2026-12-01'), RangeError);
  assert.throws(() => hoyLocal(null), RangeError);
  assert.throws(() => hoyLocal(1764547200000), RangeError);
  // medianoche local y último milisegundo del día
  assert.equal(hoyLocal(new Date(2027, 0, 24, 0, 0, 0, 0)), '2027-01-24');
  assert.equal(hoyLocal(new Date(2027, 0, 24, 23, 59, 59, 999)), '2027-01-24');
  assert.equal(hoyLocal(new Date(2026, 11, 31, 23, 59, 59, 999)), '2026-12-31');
});

test('las funciones aritméticas rechazan fechas no válidas', () => {
  assert.throws(() => sumarDias('2026-02-30', 1), RangeError);
  assert.throws(() => sumarDias('2026-12-01', 1.5), RangeError);
  assert.throws(() => diasEntre('2026-12-01', 'x'), RangeError);
  assert.throws(() => diaSemana(null), RangeError);
  assert.throws(() => rango('2026-12-01', ''), RangeError);
});
