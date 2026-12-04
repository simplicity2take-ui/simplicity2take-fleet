const assert = require('node:assert/strict');
require('../smartdocs-reader.js');
const extract = globalThis.FleetDocumentReader.extract;
assert.equal(extract('Condições particulares. Emissão 01/01/2025. Validade até 31/12/2026', 'vehicle').expiryDate, '2026-12-31');
assert.equal(extract('Carta Verde. Validade de 01/01/2026 a 31/12/2026', 'vehicle').expiryDate, '2026-12-31');
assert.equal(extract('Carta Verde. Válida até 01/02/2025', 'vehicle').expiryDate, '2025-02-01');
assert.equal(extract('Próxima inspeção: 02/03/2027', 'vehicle').type, 'IPO');
assert.equal(extract('Validade 31/02/2027', 'vehicle').expiryDate, '');
assert.equal(extract('Nascimento: 10/10/1990 Emissão 01/02/2026', 'driver').expiryDate, '');
assert.equal(extract('Validade 01/01/2027. Termo 02/02/2027', 'vehicle').expiryDate, '');
assert.equal(extract('Carta de condução. Validade 01/01/2027', 'driver').type, 'Carta de Condução');
assert.equal(extract('RNAVT. Validade 01/01/2027', 'company').type, 'RNAVT');
console.log('PASS: document categories, expiry labels, ranges, past expiry, invalid/ambiguous dates, ignored birth/issue dates.');
assert.equal(extract('INTERNATIONAL MOTOR INSURANCE CARD. VÁLIDO DE A Dia Mês Ano Dia Mês Ano 23 09 2026 05 11 2026', 'vehicle').expiryDate, '2026-11-05');
assert.equal(extract('CARTA VERDE. VÁLIDO DE A 23 | 09 | 2026 | 05 | 11 | 2026', 'vehicle').expiryDate, '2026-11-05');
assert.equal(extract('CARTA VERDE. VÁLIDO DE A 23 09 2026 31 02 2027', 'vehicle').expiryDate, '');
assert.equal(extract('CARTA VERDE. VÁLIDO DE A 23 09 2026 05 11 2025', 'vehicle').expiryDate, '');
assert.equal(extract('CARTA VERDE. VÁLIDO DE A 23 09 2026 05 11 2026. Validade até 06/11/2026', 'vehicle').expiryDate, '');
console.log('PASS: Green Card six-cell validity table, end date rather than start, impossible/reversed/conflicting ranges.');
const assess = globalThis.FleetDocumentReader.assessExpiry;
const testToday = new Date("2026-11-09T12:00:00Z");
assert.equal(assess('2026-11-05', testToday), 'Fora de validade');
assert.equal(assess('2026-11-09', testToday), 'Válido até hoje');
assert.equal(assess('2026-11-10', testToday), 'Dentro da validade');
assert.equal(assess('', testToday), 'Por confirmar');
assert.equal(assess('2026-02-31', testToday), 'Por confirmar');
console.log('PASS: expiry status before, on and after expiry day; missing and invalid dates.');
for (const zone of ['America/Los_Angeles','Asia/Tokyo']) {
  process.env.TZ = zone;
  for (const [expiry, instant, status] of [
    ['2026-07-10','2026-07-10T22:59:59Z','Válido até hoje'],
    ['2026-07-10','2026-07-10T23:00:00Z','Fora de validade'],
    ['2026-12-02','2026-12-01T23:59:59Z','Dentro da validade'],
    ['2026-12-02','2026-12-02T00:00:00Z','Válido até hoje']
  ]) assert.equal(assess(expiry,new Date(instant)),status,zone+' '+instant);
}
for (const range of ['31/02/2026 a 01/03/2026','31/12/2026 a 01/01/2026','01/02/2026 a 31/02/2026']) {
  assert.equal(extract('Carta Verde. Validade de '+range,'vehicle').expiryDate,'',range);
}
assert.equal(extract('Vigência de 29/02/2028 a 29/02/2028','vehicle').expiryDate,'2028-02-29');
assert.equal(extract('Carta Verde. Válida de 01/01/2026 até 31/01/2026','vehicle').expiryDate,'2026-01-31');
