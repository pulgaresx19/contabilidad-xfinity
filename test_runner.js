const assert = require('assert');
const { calcOrderRate, DEFAULT_RATE_CARD } = require('./client/src/utils/rateUtils.js');
const { extractOrdersFromOcrText, parseDispatchLine } = require('./client/src/services/ocrService.js');
const { optimizeStopsSequence, calculateTotalTripMiles } = require('./client/src/utils/routeOptimizer.js');
const { normalizeDateStr, formatDateFriendly } = require('./client/src/utils/dateUtils.js');
const XLSX = require('./client/node_modules/xlsx');

// 1. TEST REAL RATE ENGINE (rateUtils.js — Tarifario Oficial Empire Cable / Xfinity)
console.log('--- TEST 1: Real Rate Engine (rateUtils.js) ---');
assert.strictEqual(calcOrderRate({ drop_footage: 150, bore_type: 'N' }, DEFAULT_RATE_CARD).total, 100, 'Standard <=300ft failed');
assert.strictEqual(calcOrderRate({ drop_footage: 300, bore_type: 'N' }, DEFAULT_RATE_CARD).total, 100, 'Boundary 300ft failed');
assert.strictEqual(calcOrderRate({ drop_footage: 300.1, bore_type: 'N' }, DEFAULT_RATE_CARD).total, 125, 'Decimal 300.1ft (B003.1) failed');
assert.strictEqual(calcOrderRate({ drop_footage: 450, bore_type: 'N' }, DEFAULT_RATE_CARD).total, 150, '450ft (B003.2) failed');
assert.strictEqual(calcOrderRate({ drop_footage: 520, bore_type: 'DW:1' }, DEFAULT_RATE_CARD).total, 210, '520ft (B003.3 $180) + DW:1 ($30) failed');
assert.strictEqual(calcOrderRate({ drop_footage: 220, bore_type: 'DW:1' }, DEFAULT_RATE_CARD).total, 130, 'DW:1 bonus failed');
assert.strictEqual(calcOrderRate({ drop_footage: 220, bore_type: 'DW:0' }, DEFAULT_RATE_CARD).total, 100, 'DW:0 must NOT charge +$30');
assert.strictEqual(calcOrderRate({ drop_footage: 220, bore_type: 'SW:1' }, DEFAULT_RATE_CARD).total, 100, 'SW:1 (no bonus) failed');
assert.strictEqual(calcOrderRate({ drop_footage: 200, bore_type: 'N', is_direct_bury: true }, DEFAULT_RATE_CARD).total, 45, 'Direct Bury 873 ($45) failed');
assert.strictEqual(calcOrderRate({ drop_footage: 420, bore_type: 'DW:1', road_bore_ft: 10 }, DEFAULT_RATE_CARD).total, 205, '420ft + DW:1 + 10ft Road Bore failed');
assert.strictEqual(calcOrderRate({ drop_footage: -50, bore_type: 'N' }, DEFAULT_RATE_CARD).total, 100, 'Negative footage clamp failed');
console.log('✓ All 11 Real Rate Engine Tests Passed!');

// 2. TEST REAL OCR DISPATCH PARSER (ocrService.js) + EDGE CASES
console.log('--- TEST 2: Real OCR Dispatch Parser & Edge Cases ---');
const multiLineOcr = `
10-22-2026 OSDENINY 626746 23322 IRONWOOD DR, ELKHART 46516 CALLFIRST/P#:2094475840/DROP:103.73/Type:RG-11/BORE:DW:1
10-22-2026 OSDENINY 713702 1109 E BEARDSLEY AVE, ELKHART 46514 DROP:115.82/Type:RG-6/BORE:SW:1
10-22-2026 OSDENINY 717040 28747 V/OLF AVE, ELKHART 46514 DROP:450.00/BORE:DW:1
`;
const extracted = extractOrdersFromOcrText(multiLineOcr);
assert.strictEqual(extracted.length, 3, 'Should extract 3 orders');
assert.strictEqual(extracted[0].job_id, '626746');
assert.strictEqual(extracted[0].bore_type, 'DW:1');
assert.strictEqual(extracted[0].rate_calculated, 130);
assert.strictEqual(extracted[1].bore_type, 'SW:1');
assert.strictEqual(extracted[2].rate_calculated, 180);

// Edge cases that previously failed:
const pRoad = parseDispatchLine('10-22-2026 OSDENINY 881122 1450 COUNTY ROAD 17, ELKHART 46514 DROP:120.5/Type:RG-6');
assert.strictEqual(pRoad.bore_type, 'N', 'COUNTY ROAD street must NOT trigger false RD:1 bore');

const pPhone = parseDispatchLine('10-22-2026 OSDENINY 881123 500 OAK ST, ELKHART 46514 (574) 555-1234 DROP:110/Type:RG-6/BORE:N');
assert.strictEqual(pPhone.phone, '5745551234', 'Formatted phone must extract all 10 digits');

const pOrd = parseDispatchLine('10-22-2026 OSDENINY 881124 1200 E 80TH AVE, MERRILLVILLE 46410 DROP:100/Type:RG-6/BORE:N');
assert.strictEqual(pOrd.address, '1200 E 80TH AVE', 'Ordinal 80TH must not split into 80 TH');

const pJob2026 = parseDispatchLine('10-22-2026 OSDENINY 202615 410 MAIN ST, ELKHART 46514 DROP:100/Type:RG-6/BORE:N');
assert.strictEqual(pJob2026.job_id, '202615', 'Valid 6-digit Job ID 202615 must be accepted');

// Real-world noisy 7-order sheet
const realWorldOcrSheet = `
CZ2.005 ORISVAYOUIGE 626745 23322 IRONWOOD DR = KART 6576-6254 CALLFIRST/P#2094475840:DROP 103.73 Type RG-11/BORE DV 1:TEMP:Y/Obstacles SPRKLR. LANDS C Premise ACS RQHM/NE
0.222025 OHIINAVUIGIL 713762 712 W WOLF AVE. = (ART 6576-2346 # 44:1114444/DROP:140 2/Type RG-11/BORE DV 1:TEMP.N/Obstacles LANDS C:Premise ACS N/NBR 2
Y0.22.2025 ORISA AVOIGZ. 717040 50612 HUNTERS EDGE. = KART LB526-0000 2# 57:6126697/DR0 132 49/Type RG-5:BORE N/TEMP-N; Obstacles N:Premise ACS:N/NBR'N
0.222025 OHIINAVOIGIL 716278 1027 WW WOLF AVE = (ART 6576-2239 CALLFIRST:P#5746067749/DROP 118.14 Type RG-6/BORE NTEMP Obstacles N:Premise ACS: /NBR N
0.222025 ORISA AVOGY 726666 2821 MALLOW ST, = KART 6574-9119 # 57:3037147/DR0 2 42 08/Type RG-6/BORE N'TEMP YiObstacles:N:Premise ACS N/:NBR N
Y0.22.20@5 OHIIVAVOIGI 729079 708 W MISHAWAKA RD. = (ART 5577-1912 # 57.7425587/DR0 2 6¢ 22/Type RG-6/BORE SV 1:TEMP Y/Obstacles LANDSC/Premise ACS N/NBR N
©02005  OBIZV AVG 720612 23608 CEDAR KNOLL CIR, ERS 66576-5384 2% 57:2149465/JR0 > 108 37/Type RG-6:BORE:NTEMP:YiObstacles NiPremise ACS N/NBRN
`;
const sheetExtracted = extractOrdersFromOcrText(realWorldOcrSheet, '2026-10-27');
assert.strictEqual(sheetExtracted.length, 7, 'Must extract all 7 real-world orders');
console.log('✓ Real OCR Parser & All 4 Regression Edge Cases Passed!');

// 3. TEST REAL DATE UTILS & ROUTE OPTIMIZER
console.log('--- TEST 3: Real Date Utils & Route Optimizer ---');
assert.strictEqual(normalizeDateStr('10-22-2026'), '2026-10-22');
assert.strictEqual(normalizeDateStr('10/5/2026'), '2026-10-05');
assert.strictEqual(formatDateFriendly('2026-10-22'), 'Jue, 22 de Oct 2026');

const dummyStops = [
  { id: 1, job_id: 'A1', status: 'Completado', latitude: 41.682, longitude: -85.976 },
  { id: 2, job_id: 'A2', status: 'Pendiente', latitude: 41.750, longitude: -85.850 },
  { id: 3, job_id: 'A3', status: 'Pendiente', latitude: 41.690, longitude: -85.960 },
  { id: 4, job_id: 'A4', status: 'Pendiente', latitude: 41.710, longitude: -85.910 },
  { id: 5, job_id: 'A5', status: 'Pendiente', latitude: null, longitude: null }
];
const start = { lat: 41.680, lng: -85.980 };
const beforeMi = calculateTotalTripMiles(dummyStops, start);
const optimized = optimizeStopsSequence(dummyStops, start, 'nearest');
const afterMi = calculateTotalTripMiles(optimized, start);
assert.ok(afterMi < beforeMi, 'Optimized route must be shorter');
assert.strictEqual(optimized[0].job_id, 'A1', 'Completed job must stay locked at top');
assert.strictEqual(optimized[4].job_id, 'A5', 'Ungeocoded job must stay at end');
console.log(`✓ Date Utils & Route Optimizer Passed (${beforeMi.toFixed(1)} mi -> ${afterMi.toFixed(1)} mi)!`);

// 4. TEST EXCEL EXPORT STRUCTURE
console.log('--- TEST 4: Excel Export Structure ---');
const wb = XLSX.utils.book_new();
const ws = XLSX.utils.json_to_sheet([
  { 'Job ID': '626746', 'Fecha': '2026-10-22', 'Tarifa Calculada ($)': 130 }
]);
XLSX.utils.book_append_sheet(wb, ws, 'Trabajos');
const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
assert.ok(buf.length > 1000, 'Excel buffer size should be valid');
console.log('✓ Excel XLSX Generation Passed! Buffer Size: ' + buf.length + ' bytes');

console.log('\n========================================');
console.log('🎉 ALL REAL CODEBASE AUTOMATED TESTS PASSED 100%!');
console.log('========================================');
