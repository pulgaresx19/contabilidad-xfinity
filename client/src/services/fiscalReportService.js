import { jsPDF } from 'jspdf';
import { isPersonalExpense } from '../components/MonthlyView';

const MONTH_NAMES_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

export function formatMonthLabelEs(monthKey) {
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return monthKey || 'Sin fecha';
  const [y, m] = monthKey.split('-');
  const idx = parseInt(m, 10) - 1;
  return `${MONTH_NAMES_ES[idx] || m} ${y}`;
}

export function formatCurrency(val) {
  const n = Number(val) || 0;
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function normalizeText(str) {
  return String(str || '').trim().toLowerCase();
}

function classifyBusinessExpense(exp) {
  const cat = normalizeText(exp?.category);
  if (cat.includes('combustible') || cat.includes('gasolina') || cat.includes('fuel') || cat.includes('diésel') || cat.includes('diesel')) {
    return 'fuel';
  }
  if (cat.includes('vehículo') || cat.includes('vehiculo') || cat.includes('taller') || cat.includes('mantenimiento') || cat.includes('mecánico') || cat.includes('mecanico') || cat.includes('llanta')) {
    return 'maintenance';
  }
  if (cat.includes('herramienta') || cat.includes('material') || cat.includes('insumo')) {
    return 'tools';
  }
  if (cat.includes('alojamiento') || cat.includes('hotel') || cat.includes('estancia') || cat.includes('hospedaje')) {
    return 'lodging';
  }
  if (cat.includes('seguro') || cat.includes('licencia')) {
    return 'insurance';
  }
  return 'other_business';
}

function parseExtraTrips(extraTripsField) {
  if (!extraTripsField) return [];
  try {
    const parsed = typeof extraTripsField === 'string' ? JSON.parse(extraTripsField) : extraTripsField;
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function matchesYear(dateStr, year) {
  if (!year || year === 'ALL') return true;
  return String(dateStr || '').startsWith(`${year}-`);
}

/**
 * Consolida los 3 bloques objetivos de cierre fiscal (sin estimaciones ni tarifas asumidas):
 * 1. Millas reportadas (rutas + regresos + logística extra)
 * 2. Gastos reales del vehículo (combustible + taller/mantenimiento con suma mensual)
 * 3. Gastos de operación de negocio deducibles (herramientas, hoteles, seguros/licencias, otros)
 * Excluyendo automáticamente al 100% los gastos personales.
 */
export function computeFiscalSummary({ year = 'ALL', orders = [], expenses = [], workdays = [] }) {
  // 1. Referencia de Ingresos 1099 (Órdenes Completadas del período)
  const filteredOrders = (Array.isArray(orders) ? orders : []).filter((o) =>
    matchesYear(o.work_date || o.created_at, year)
  );
  const completedOrders = filteredOrders.filter((o) => o.status === 'Completado');
  const grossIncome = completedOrders.reduce((sum, o) => sum + (parseFloat(o.rate_calculated) || 0), 0);

  // 2. Bitácora de Millas Reportadas
  const filteredWorkdays = (Array.isArray(workdays) ? workdays : [])
    .filter((w) => matchesYear(w.date, year))
    .map((w) => {
      const extraTrips = parseExtraTrips(w.extra_trips);
      const driveMiles = Number(w.drive_miles) || 0;
      const returnMiles = Number(w.return_miles) || 0;
      const extraMiles = Number(w.extra_miles) || extraTrips.reduce((s, t) => s + (Number(t.miles) || 0), 0);
      const rawTotal = Number(w.total_miles) || 0;
      const computedTotal = rawTotal > 0
        ? Math.max(rawTotal, extraMiles)
        : Number((driveMiles + returnMiles + extraMiles).toFixed(1));
      const routeMiles = Number(Math.max(0, computedTotal - extraMiles).toFixed(1));
      return {
        ...w,
        legs: Array.isArray(w.legs) ? w.legs : [],
        extraTrips,
        driveMiles,
        returnMiles,
        extraMiles: Number(extraMiles.toFixed(1)),
        routeMiles,
        totalMiles: Number(computedTotal.toFixed(1)),
        totalMinutes: Number(w.total_minutes) || 0
      };
    })
    .filter((w) => w.totalMiles > 0 || w.extraTrips.length > 0)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const totalMiles = Number(filteredWorkdays.reduce((sum, w) => sum + w.totalMiles, 0).toFixed(1));
  const routeMiles = Number(filteredWorkdays.reduce((sum, w) => sum + w.routeMiles, 0).toFixed(1));
  const extraMiles = Number(filteredWorkdays.reduce((sum, w) => sum + w.extraMiles, 0).toFixed(1));
  const extraTripsCount = filteredWorkdays.reduce((sum, w) => sum + w.extraTrips.length, 0);

  // 3. Gastos Mensuales clasificados (Vehículo vs Operación Deducible vs Personales Excluidos)
  const filteredExpenses = (Array.isArray(expenses) ? expenses : [])
    .filter((e) => matchesYear(e.expense_date || e.month_key, year))
    .sort((a, b) => String(b.expense_date || '').localeCompare(String(a.expense_date || '')));

  const vehicleAllItems = [];
  const operatingItems = [];
  const personalItems = [];

  let fuelTotal = 0;
  let fuelCount = 0;
  let maintenanceTotal = 0;
  let maintenanceCount = 0;
  let toolsTotal = 0;
  let toolsCount = 0;
  let lodgingTotal = 0;
  let lodgingCount = 0;
  let insuranceTotal = 0;
  let insuranceCount = 0;
  let otherBusinessTotal = 0;
  let otherBusinessCount = 0;
  let personalExcludedTotal = 0;

  const monthlyVehicleMap = new Map();

  filteredExpenses.forEach((exp) => {
    const amt = Number(exp.amount) || 0;
    if (amt <= 0) return;

    if (isPersonalExpense(exp)) {
      personalItems.push(exp);
      personalExcludedTotal += amt;
      return;
    }

    const bucket = classifyBusinessExpense(exp);
    const mKey = exp.month_key || String(exp.expense_date || '').substring(0, 7) || 'Sin mes';

    if (bucket === 'fuel' || bucket === 'maintenance') {
      vehicleAllItems.push({ ...exp, vehicleBucket: bucket });
      if (!monthlyVehicleMap.has(mKey)) {
        monthlyVehicleMap.set(mKey, {
          monthKey: mKey,
          label: formatMonthLabelEs(mKey),
          fuel: 0,
          fuelCount: 0,
          maintenance: 0,
          maintenanceCount: 0,
          total: 0,
          count: 0
        });
      }
      const mEntry = monthlyVehicleMap.get(mKey);
      if (bucket === 'fuel') {
        fuelTotal += amt;
        fuelCount += 1;
        mEntry.fuel += amt;
        mEntry.fuelCount += 1;
      } else {
        maintenanceTotal += amt;
        maintenanceCount += 1;
        mEntry.maintenance += amt;
        mEntry.maintenanceCount += 1;
      }
      mEntry.total += amt;
      mEntry.count += 1;
      return;
    }

    operatingItems.push({ ...exp, operatingBucket: bucket });
    if (bucket === 'tools') {
      toolsTotal += amt;
      toolsCount += 1;
    } else if (bucket === 'lodging') {
      lodgingTotal += amt;
      lodgingCount += 1;
    } else if (bucket === 'insurance') {
      insuranceTotal += amt;
      insuranceCount += 1;
    } else {
      otherBusinessTotal += amt;
      otherBusinessCount += 1;
    }
  });

  const vehicleMonthlyBreakdown = Array.from(monthlyVehicleMap.values()).sort((a, b) =>
    String(b.monthKey).localeCompare(String(a.monthKey))
  );

  fuelTotal = Number(fuelTotal.toFixed(2));
  maintenanceTotal = Number(maintenanceTotal.toFixed(2));
  const vehicleActualTotal = Number((fuelTotal + maintenanceTotal).toFixed(2));

  toolsTotal = Number(toolsTotal.toFixed(2));
  lodgingTotal = Number(lodgingTotal.toFixed(2));
  insuranceTotal = Number(insuranceTotal.toFixed(2));
  otherBusinessTotal = Number(otherBusinessTotal.toFixed(2));
  const operatingDeductionsTotal = Number((toolsTotal + lodgingTotal + insuranceTotal + otherBusinessTotal).toFixed(2));
  personalExcludedTotal = Number(personalExcludedTotal.toFixed(2));

  const personalCategoryMap = new Map();
  personalItems.forEach((exp) => {
    const cat = String(exp.category || 'Gasto Personal').trim() || 'Gasto Personal';
    const amt = Number(exp.amount || 0);
    if (!personalCategoryMap.has(cat)) {
      personalCategoryMap.set(cat, { category: cat, count: 0, total: 0 });
    }
    const entry = personalCategoryMap.get(cat);
    entry.count += 1;
    entry.total = Number((entry.total + amt).toFixed(2));
  });
  const personalCategoryBreakdown = Array.from(personalCategoryMap.values()).sort((a, b) => b.total - a.total);

  return {
    year,
    yearLabel: year === 'ALL' ? 'Histórico Acumulado' : `Año Fiscal ${year}`,
    // Referencia Ingresos 1099
    grossIncome: Number(grossIncome.toFixed(2)),
    completedJobsCount: completedOrders.length,
    // Bloque 1A: Millas Reportadas
    workdays: filteredWorkdays,
    loggedDaysCount: filteredWorkdays.length,
    totalMiles,
    routeMiles,
    extraMiles,
    extraTripsCount,
    // Bloque 1B: Gastos Reales del Vehículo
    fuelTotal,
    fuelCount,
    maintenanceTotal,
    maintenanceCount,
    vehicleAllItems,
    vehicleActualTotal,
    vehicleMonthlyBreakdown,
    // Bloque 2: Gastos de Operación Deducibles
    toolsTotal,
    toolsCount,
    lodgingTotal,
    lodgingCount,
    insuranceTotal,
    insuranceCount,
    otherBusinessTotal,
    otherBusinessCount,
    operatingDeductionsTotal,
    operatingItems,
    // Personales Excluidos (Informativo - No deducible IRS)
    personalExcludedTotal,
    personalExcludedCount: personalItems.length,
    personalItems,
    personalCategoryBreakdown
  };
}

// =========================================================================
// GENERACIÓN DE LOS 3 REPORTES PDF (jsPDF — DATOS OBJETIVOS Y AUDITABLES)
// =========================================================================

function cleanPdfText(str) {
  return String(str || '')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/×/g, 'x')
    .replace(/[\u{1F000}-\u{1FFFF}\u{2300}-\u{27BF}\u{FE00}-\u{FEFF}\u200D]/gu, '')
    .replace(/[•·]/g, '|')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fitPdfText(doc, text, maxWidthMm) {
  const clean = cleanPdfText(text);
  if (!clean || maxWidthMm <= 2) return clean;
  if (doc.getTextWidth(clean) <= maxWidthMm) return clean;
  let out = clean;
  while (out.length > 3 && doc.getTextWidth(`${out}...`) > maxWidthMm) {
    out = out.slice(0, -1);
  }
  return `${out}...`;
}

function createBasePdf({ title, subtitle, techName, yearLabel }) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 30, 'F');
  doc.setFillColor(6, 182, 212);
  doc.rect(0, 30, pageWidth, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(cleanPdfText(title), margin, 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(165, 243, 252);
  doc.text(cleanPdfText(subtitle), margin, 19);

  const generatedStr = new Date().toLocaleDateString('es-ES', {
    year: 'numeric',
    month: 'short',
    day: '2-digit'
  });
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(
    fitPdfText(doc, `Técnico: ${techName || 'Técnico Xfinity'}  |  Período: ${yearLabel}  |  Emitido: ${generatedStr}`, contentWidth),
    margin,
    25.5
  );

  return { doc, pageWidth, pageHeight, margin, contentWidth, cursorY: 38 };
}

function addFooters(doc, footerLabel) {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(14, pageHeight - 13, pageWidth - 14, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(cleanPdfText(footerLabel), 14, pageHeight - 8);
    doc.text(`Página ${i} de ${totalPages}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
  }
}

function drawSectionHeading(doc, text, y, margin, contentWidth) {
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(margin, y, contentWidth, 7.5, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(cleanPdfText(text), margin + 3, y + 5.1);
  return y + 10.5;
}

function drawKpiRow(doc, cards, y, margin, contentWidth) {
  const gap = 3;
  const cardW = (contentWidth - gap * (cards.length - 1)) / cards.length;
  const cardH = 18;
  cards.forEach((c, idx) => {
    const x = margin + idx * (cardW + gap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, cardW, cardH, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(cleanPdfText(c.label.toUpperCase()), x + 3, y + 5.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    if (c.rgb) doc.setTextColor(c.rgb[0], c.rgb[1], c.rgb[2]);
    else doc.setTextColor(15, 23, 42);
    doc.text(fitPdfText(doc, c.value, cardW - 6), x + 3, y + 11.5);

    if (c.sub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(100, 116, 139);
      doc.text(fitPdfText(doc, c.sub, cardW - 6), x + 3, y + 15.8);
    }
  });
  return y + cardH + 5;
}

function drawSimpleTable(doc, { columns, rows, startY, margin, contentWidth, pageHeight, emptyMessage }) {
  let y = startY;

  const drawHeader = (curY) => {
    doc.setFillColor(30, 41, 59);
    doc.rect(margin, curY, contentWidth, 6.8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    let cx = margin;
    columns.forEach((col) => {
      const tx = col.align === 'right' ? cx + col.w - 2 : cx + 2;
      doc.text(cleanPdfText(col.label), tx, curY + 4.7, { align: col.align || 'left' });
      cx += col.w;
    });
    return curY + 6.8;
  };

  // Garantizar espacio para encabezado + al menos 1 fila de datos (evita encabezados huérfanos)
  if (y + 15 > pageHeight - 18) {
    doc.addPage();
    y = 18;
  }
  y = drawHeader(y);

  if (!rows || rows.length === 0) {
    doc.setFillColor(248, 250, 252);
    doc.rect(margin, y, contentWidth, 8, 'F');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(cleanPdfText(emptyMessage || 'Sin registros para este período.'), margin + 3, y + 5.2);
    return y + 11;
  }

  rows.forEach((row, rIdx) => {
    const rowH = 6.4;
    if (y + rowH > pageHeight - 18) {
      doc.addPage();
      y = 18;
      y = drawHeader(y);
    }

    if (rIdx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, y, contentWidth, rowH, 'F');
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, margin + contentWidth, y + rowH);

    doc.setFont('helvetica', row._bold ? 'bold' : 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);

    let cx = margin;
    columns.forEach((col) => {
      const truncated = fitPdfText(doc, row[col.key] ?? '', col.w - 4);
      const tx = col.align === 'right' ? cx + col.w - 2 : cx + 2;
      if (col.colorRgb) doc.setTextColor(col.colorRgb[0], col.colorRgb[1], col.colorRgb[2]);
      else doc.setTextColor(30, 41, 59);
      doc.text(truncated, tx, y + 4.4, { align: col.align || 'left' });
      cx += col.w;
    });

    y += rowH;
  });

  return y + 5;
}

// -------------------------------------------------------------------------
// PDF 1: BITÁCORA DETALLADA DE MILLAS REPORTADAS (MILEAGE LOG)
// -------------------------------------------------------------------------
export function downloadMileageLogPdf(fiscal, techName) {
  const { doc, pageHeight, margin, contentWidth, cursorY } = createBasePdf({
    title: 'Bitácora Detallada de Millas (Mileage Log)',
    subtitle: 'Historial diario de rutas de trabajo, regresos y viajes extra de logística/material',
    techName,
    yearLabel: fiscal.yearLabel
  });

  let y = cursorY;

  y = drawKpiRow(
    doc,
    [
      { label: 'Total Millas', value: `${fiscal.totalMiles.toFixed(1)} mi`, sub: 'Acumulado del período', rgb: [8, 145, 178] },
      { label: 'Ruta / Regreso', value: `${fiscal.routeMiles.toFixed(1)} mi`, sub: 'Instalaciones diarias' },
      { label: 'Logística Extra', value: `${fiscal.extraMiles.toFixed(1)} mi`, sub: `${fiscal.extraTripsCount} viajes registrados`, rgb: [5, 150, 105] },
      { label: 'Días con Registro', value: `${fiscal.loggedDaysCount}`, sub: 'Jornadas documentadas' }
    ],
    y,
    margin,
    contentWidth
  );

  y = drawSectionHeading(doc, '1. Registro Diario de Millas (Jornadas y Regresos)', y, margin, contentWidth);

  const dayRows = fiscal.workdays.map((w) => {
    const startShort = w.start_address ? String(w.start_address).split(',')[0].trim() : '';
    const endShort = w.end_address ? String(w.end_address).replace(/^Punto A:\s*/i, '').split(',')[0].trim() : '';
    const routeCount = (w.legs || []).filter((l) => l.leg_type === 'route').length;
    const trajectory = startShort && endShort
      ? `${startShort} -> ${endShort}${routeCount > 0 ? ` (${routeCount} tr.)` : ''}`
      : (startShort || endShort || (w.extraTrips?.length ? 'Viajes extra' : '-'));
    return {
      date: w.date || '-',
      schedule: w.start_time ? `${w.start_time}${w.end_time ? ' - ' + w.end_time : ''}` : 'Solo logística',
      trajectory,
      route: `${w.routeMiles.toFixed(1)} mi`,
      extra: `${w.extraMiles.toFixed(1)} mi`,
      total: `${w.totalMiles.toFixed(1)} mi`
    };
  });
  if (dayRows.length > 0) {
    dayRows.push({
      _bold: true,
      date: 'TOTAL',
      schedule: `${fiscal.loggedDaysCount} jornadas`,
      trajectory: '-',
      route: `${fiscal.routeMiles.toFixed(1)} mi`,
      extra: `${fiscal.extraMiles.toFixed(1)} mi`,
      total: `${fiscal.totalMiles.toFixed(1)} mi`
    });
  }

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'date', label: 'Fecha', w: 22 },
      { key: 'schedule', label: 'Horario', w: 34 },
      { key: 'trajectory', label: 'Trayecto (Origen -> Destino)', w: 62 },
      { key: 'route', label: 'Ruta', w: 21, align: 'right' },
      { key: 'extra', label: 'Extra', w: 20, align: 'right' },
      { key: 'total', label: 'Total', w: contentWidth - 159, align: 'right', colorRgb: [8, 145, 178] }
    ],
    rows: dayRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'No se registraron jornadas o millas en este período.'
  });

  const allRouteLegs = [];
  fiscal.workdays.forEach((w) => {
    (w.legs || []).forEach((l) => {
      allRouteLegs.push({
        date: w.date,
        path: `${l.from_label || 'Origen'} -> ${l.to_label || 'Destino'}`,
        type: l.leg_type === 'return' ? 'Regreso' : (l.estimated ? 'Ruta (Aprox)' : 'Ruta'),
        miles: `${Number(l.miles || 0).toFixed(1)} mi`
      });
    });
  });

  if (allRouteLegs.length > 0) {
    allRouteLegs.push({
      _bold: true,
      date: 'TOTAL',
      path: `${allRouteLegs.length} tramos registrados`,
      type: '-',
      miles: `${fiscal.routeMiles.toFixed(1)} mi`
    });
    if (y > pageHeight - 48) {
      doc.addPage();
      y = 18;
    }
    y = drawSectionHeading(doc, '2. Detalle Tramo por Tramo (Origen -> Destino)', y, margin, contentWidth);
    y = drawSimpleTable(doc, {
      columns: [
        { key: 'date', label: 'Fecha', w: 23 },
        { key: 'path', label: 'Origen -> Destino', w: 112 },
        { key: 'type', label: 'Tipo', w: 24 },
        { key: 'miles', label: 'Millas', w: contentWidth - 159, align: 'right', colorRgb: [8, 145, 178] }
      ],
      rows: allRouteLegs,
      startY: y,
      margin,
      contentWidth,
      pageHeight
    });
  }

  const allExtraTrips = [];
  fiscal.workdays.forEach((w) => {
    (w.extraTrips || []).forEach((t) => {
      allExtraTrips.push({
        date: w.date,
        destination: t.destination || 'Viaje de logística',
        type: t.trip_type === 'one_way' ? 'Solo Ida (1x)' : 'Ida/Vuelta (2x)',
        reason: t.reason || 'Material / logística',
        miles: `${Number(t.miles || 0).toFixed(1)} mi`
      });
    });
  });

  if (allExtraTrips.length > 0) {
    allExtraTrips.push({
      _bold: true,
      date: 'TOTAL',
      destination: `${allExtraTrips.length} viajes registrados`,
      type: '-',
      reason: 'Logística acumulada',
      miles: `${fiscal.extraMiles.toFixed(1)} mi`
    });
    if (y > pageHeight - 48) {
      doc.addPage();
      y = 18;
    }
    y = drawSectionHeading(doc, `${allRouteLegs.length > 0 ? '3' : '2'}. Detalle de Viajes Extra de Logística y Material`, y, margin, contentWidth);
    y = drawSimpleTable(doc, {
      columns: [
        { key: 'date', label: 'Fecha', w: 23 },
        { key: 'destination', label: 'Destino / Dirección', w: 58 },
        { key: 'type', label: 'Trayecto', w: 28 },
        { key: 'reason', label: 'Motivo Fiscal', w: 54 },
        { key: 'miles', label: 'Millas', w: contentWidth - 163, align: 'right', colorRgb: [5, 150, 105] }
      ],
      rows: allExtraTrips,
      startY: y,
      margin,
      contentWidth,
      pageHeight
    });
  }

  addFooters(doc, 'Contabilidad XFinity Drop Bury • Bitácora de Millas Reportadas (IRS)');
  const suffix = fiscal.year === 'ALL' ? 'Historico' : fiscal.year;
  doc.save(`Bitacora_Millas_IRS_${suffix}.pdf`);
}

// -------------------------------------------------------------------------
// PDF 2: REPORTE DE GASTOS REALES DEL VEHÍCULO (COMBUSTIBLE + TALLER)
// -------------------------------------------------------------------------
export function downloadVehicleExpensesPdf(fiscal, techName) {
  const { doc, pageHeight, margin, contentWidth, cursorY } = createBasePdf({
    title: 'Reporte de Gastos Reales del Vehículo',
    subtitle: 'Suma mensual y comprobantes de combustible, taller y mantenimiento de la unidad de trabajo',
    techName,
    yearLabel: fiscal.yearLabel
  });

  let y = cursorY;

  y = drawKpiRow(
    doc,
    [
      { label: 'Total Vehículo', value: formatCurrency(fiscal.vehicleActualTotal), sub: `${fiscal.vehicleAllItems.length} comprobantes`, rgb: [217, 119, 6] },
      { label: 'Combustible', value: formatCurrency(fiscal.fuelTotal), sub: `${fiscal.fuelCount} registros`, rgb: [180, 83, 9] },
      { label: 'Taller y Mant.', value: formatCurrency(fiscal.maintenanceTotal), sub: `${fiscal.maintenanceCount} servicios`, rgb: [37, 99, 235] },
      { label: 'Meses con Gasto', value: `${fiscal.vehicleMonthlyBreakdown.length}`, sub: 'Período documentado' }
    ],
    y,
    margin,
    contentWidth
  );

  y = drawSectionHeading(doc, '1. Suma Mensual: Combustible y Taller / Mantenimiento', y, margin, contentWidth);

  const monthRows = fiscal.vehicleMonthlyBreakdown.map((m) => ({
    month: m.label,
    fuel: formatCurrency(m.fuel),
    maint: formatCurrency(m.maintenance),
    count: `${m.count} reg.`,
    total: formatCurrency(m.total)
  }));
  if (monthRows.length > 0) {
    monthRows.push({
      _bold: true,
      month: 'TOTAL ACUMULADO',
      fuel: formatCurrency(fiscal.fuelTotal),
      maint: formatCurrency(fiscal.maintenanceTotal),
      count: `${fiscal.vehicleAllItems.length} reg.`,
      total: formatCurrency(fiscal.vehicleActualTotal)
    });
  }

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'month', label: 'Mes', w: 52 },
      { key: 'fuel', label: 'Combustible', w: 36, align: 'right' },
      { key: 'maint', label: 'Taller / Mantenimiento', w: 42, align: 'right' },
      { key: 'count', label: 'Registros', w: 22, align: 'right' },
      { key: 'total', label: 'Total Mes', w: contentWidth - 152, align: 'right', colorRgb: [217, 119, 6] }
    ],
    rows: monthRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'No hay gastos de combustible ni mantenimiento registrados en este período.'
  });

  if (y > pageHeight - 48) {
    doc.addPage();
    y = 18;
  }
  y = drawSectionHeading(doc, '2. Detalle Cronológico de Comprobantes del Vehículo', y, margin, contentWidth);

  const detailRows = fiscal.vehicleAllItems.map((e) => ({
    date: e.expense_date || e.month_key || '-',
    category: e.vehicleBucket === 'fuel' ? 'Combustible' : 'Taller / Vehículo',
    description: e.description || e.category || '-',
    ticket: (e.receipt_photo || e.receipt_data) ? 'Adjunto' : 'Sin foto',
    amount: formatCurrency(e.amount)
  }));

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'date', label: 'Fecha', w: 24 },
      { key: 'category', label: 'Rubro', w: 34 },
      { key: 'description', label: 'Descripción / Detalle', w: 78 },
      { key: 'ticket', label: 'Ticket', w: 22 },
      { key: 'amount', label: 'Monto USD', w: contentWidth - 158, align: 'right', colorRgb: [180, 83, 9] }
    ],
    rows: detailRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'Sin comprobantes del vehículo en el período seleccionado.'
  });

  addFooters(doc, 'Contabilidad XFinity Drop Bury • Reporte de Gastos Reales del Vehículo');
  const suffix = fiscal.year === 'ALL' ? 'Historico' : fiscal.year;
  doc.save(`Gastos_Reales_Vehiculo_${suffix}.pdf`);
}

// -------------------------------------------------------------------------
// PDF 3: REPORTE DE GASTOS DE OPERACIÓN DEDUCIBLES (HERRAMIENTAS, HOTELES, SEGUROS)
// -------------------------------------------------------------------------
export function downloadOperatingExpensesPdf(fiscal, techName) {
  const { doc, pageHeight, margin, contentWidth, cursorY } = createBasePdf({
    title: 'Reporte de Gastos de Operación Deducibles (Negocio)',
    subtitle: 'Herramientas, hoteles/alojamiento, seguros comerciales, licencias y otros gastos de trabajo',
    techName,
    yearLabel: fiscal.yearLabel
  });

  let y = cursorY;

  y = drawKpiRow(
    doc,
    [
      { label: 'Total Operación', value: formatCurrency(fiscal.operatingDeductionsTotal), sub: `${fiscal.operatingItems.length} comprobantes`, rgb: [5, 150, 105] },
      { label: 'Herramientas', value: formatCurrency(fiscal.toolsTotal), sub: `${fiscal.toolsCount} registros`, rgb: [8, 145, 178] },
      { label: 'Hoteles / Alojam.', value: formatCurrency(fiscal.lodgingTotal), sub: `${fiscal.lodgingCount} estancias`, rgb: [5, 150, 105] },
      { label: 'Seguros y Otros', value: formatCurrency(fiscal.insuranceTotal + fiscal.otherBusinessTotal), sub: `${fiscal.insuranceCount + fiscal.otherBusinessCount} registros` }
    ],
    y,
    margin,
    contentWidth
  );

  y = drawSectionHeading(doc, '1. Resumen por Categoría Deducible de Negocio', y, margin, contentWidth);

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'cat', label: 'Categoría de Operación', w: 100 },
      { key: 'count', label: 'Registros', w: 34, align: 'right' },
      { key: 'amount', label: 'Total USD', w: contentWidth - 134, align: 'right', colorRgb: [5, 150, 105] }
    ],
    rows: [
      { cat: 'Herramientas, Insumos y Equipo Técnico', count: `${fiscal.toolsCount} reg.`, amount: formatCurrency(fiscal.toolsTotal) },
      { cat: 'Hoteles y Alojamiento de Trabajo', count: `${fiscal.lodgingCount} reg.`, amount: formatCurrency(fiscal.lodgingTotal) },
      { cat: 'Seguros Comerciales y Licencias', count: `${fiscal.insuranceCount} reg.`, amount: formatCurrency(fiscal.insuranceTotal) },
      { cat: 'Otros Gastos Operativos de Negocio', count: `${fiscal.otherBusinessCount} reg.`, amount: formatCurrency(fiscal.otherBusinessTotal) },
      { _bold: true, cat: 'TOTAL GASTOS DE OPERACIÓN DEDUCIBLES', count: `${fiscal.operatingItems.length} reg.`, amount: formatCurrency(fiscal.operatingDeductionsTotal) }
    ],
    startY: y,
    margin,
    contentWidth,
    pageHeight
  });

  if (y > pageHeight - 48) {
    doc.addPage();
    y = 18;
  }
  y = drawSectionHeading(doc, '2. Detalle Cronológico de Comprobantes de Operación', y, margin, contentWidth);

  const detailRows = fiscal.operatingItems.map((e) => ({
    date: e.expense_date || e.month_key || '-',
    category: e.category || 'Operación',
    description: e.description || e.category || '-',
    ticket: (e.receipt_photo || e.receipt_data) ? 'Adjunto' : 'Sin foto',
    amount: formatCurrency(e.amount)
  }));

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'date', label: 'Fecha', w: 24 },
      { key: 'category', label: 'Categoría', w: 38 },
      { key: 'description', label: 'Descripción / Detalle', w: 74 },
      { key: 'ticket', label: 'Ticket', w: 22 },
      { key: 'amount', label: 'Monto USD', w: contentWidth - 158, align: 'right', colorRgb: [5, 150, 105] }
    ],
    rows: detailRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'No hay gastos operativos de negocio registrados en este período.'
  });

  if (y > pageHeight - 24) {
    doc.addPage();
    y = 18;
  }
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    cleanPdfText(
      `Referencia del período: Ingresos brutos completados ${formatCurrency(fiscal.grossIncome)} (${fiscal.completedJobsCount} trabajos). Se excluyeron automáticamente ${fiscal.personalExcludedCount} gastos personales (${formatCurrency(fiscal.personalExcludedTotal)}).`
    ),
    margin,
    y + 1,
    { maxWidth: contentWidth }
  );

  addFooters(doc, 'Contabilidad XFinity Drop Bury • Reporte de Gastos de Operación Deducibles');
  const suffix = fiscal.year === 'ALL' ? 'Historico' : fiscal.year;
  doc.save(`Gastos_Operacion_Negocio_${suffix}.pdf`);
}

// -------------------------------------------------------------------------
// PDF 4: REPORTE INFORMATIVO DE GASTOS PERSONALES (NO DEDUCIBLE IRS)
// -------------------------------------------------------------------------
export function downloadPersonalExpensesPdf(fiscal, techName) {
  const items = Array.isArray(fiscal.personalItems) ? fiscal.personalItems : [];
  const categories = Array.isArray(fiscal.personalCategoryBreakdown) ? fiscal.personalCategoryBreakdown : [];
  const topCat = categories[0];

  const { doc, pageHeight, margin, contentWidth, cursorY } = createBasePdf({
    title: 'Reporte General de Gastos Personales (Informativo)',
    subtitle: 'Control personal anual · No deducible para impuestos / IRS (excluido de Schedule C)',
    techName,
    yearLabel: fiscal.yearLabel
  });

  let y = cursorY;

  y = drawKpiRow(
    doc,
    [
      { label: 'Total Personal', value: formatCurrency(fiscal.personalExcludedTotal), sub: `${items.length} registros`, rgb: [124, 58, 237] },
      { label: 'Categorías', value: `${categories.length}`, sub: 'Rubros registrados', rgb: [71, 85, 105] },
      { label: 'Mayor Rubro', value: topCat ? formatCurrency(topCat.total) : '$0.00', sub: topCat ? topCat.category : 'Sin registros', rgb: [124, 58, 237] },
      { label: 'Estado Fiscal', value: 'No deducible', sub: 'Uso informativo', rgb: [100, 116, 139] }
    ],
    y,
    margin,
    contentWidth
  );

  y = drawSectionHeading(doc, '1. Resumen por Categoría Personal', y, margin, contentWidth);

  const catRows = categories.map((c) => ({
    cat: c.category,
    count: `${c.count} reg.`,
    amount: formatCurrency(c.total)
  }));
  if (catRows.length > 0) {
    catRows.push({
      _bold: true,
      cat: 'TOTAL GASTOS PERSONALES DEL PERÍODO',
      count: `${items.length} reg.`,
      amount: formatCurrency(fiscal.personalExcludedTotal)
    });
  }

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'cat', label: 'Categoría Personal', w: 100 },
      { key: 'count', label: 'Registros', w: 34, align: 'right' },
      { key: 'amount', label: 'Total USD', w: contentWidth - 134, align: 'right', colorRgb: [124, 58, 237] }
    ],
    rows: catRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'No hay gastos personales registrados en este período.'
  });

  if (y > pageHeight - 48) {
    doc.addPage();
    y = 18;
  }
  y = drawSectionHeading(doc, '2. Detalle Cronológico de Gastos Personales', y, margin, contentWidth);

  const detailRows = items.map((e) => ({
    date: e.expense_date || e.month_key || '-',
    category: e.category || 'Personal',
    description: e.description || e.category || '-',
    ticket: (e.receipt_photo || e.receipt_data) ? 'Adjunto' : 'Sin foto',
    amount: formatCurrency(e.amount)
  }));

  y = drawSimpleTable(doc, {
    columns: [
      { key: 'date', label: 'Fecha', w: 24 },
      { key: 'category', label: 'Categoría', w: 38 },
      { key: 'description', label: 'Descripción / Detalle', w: 74 },
      { key: 'ticket', label: 'Ticket', w: 22 },
      { key: 'amount', label: 'Monto USD', w: contentWidth - 158, align: 'right', colorRgb: [124, 58, 237] }
    ],
    rows: detailRows,
    startY: y,
    margin,
    contentWidth,
    pageHeight,
    emptyMessage: 'No hay gastos personales registrados en este período.'
  });

  if (y > pageHeight - 24) {
    doc.addPage();
    y = 18;
  }
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    cleanPdfText(
      'Nota: Este reporte es únicamente informativo para tu control personal anual. No incluye deducciones fiscales y se mantiene separado de los reportes IRS de negocio.'
    ),
    margin,
    y + 1,
    { maxWidth: contentWidth }
  );

  addFooters(doc, 'Contabilidad XFinity Drop Bury • Resumen Informativo de Gastos Personales (No deducible IRS)');
  const suffix = fiscal.year === 'ALL' ? 'Historico' : fiscal.year;
  doc.save(`Gastos_Personales_Informativo_${suffix}.pdf`);
}
