import * as XLSX from 'xlsx';
import { getOrders, getWeeklySummary, getSettings, getExpenses } from './localDb';
import { getAllWorkdays } from './workdayService';
import { isPersonalExpense } from '../components/MonthlyView';
import { getLocalDateStr } from '../utils/dateUtils';
import { formatAdjustmentReason } from '../utils/adjustmentUtils';
import { normalizeRateCard } from '../utils/rateUtils';
import { formatCableType, getBoreInfo } from '../utils/remarkUtils';

export async function exportOrdersToExcel(filename = null) {
  let orders = [];
  let summary = null;
  let settings = {};
  let expenses = [];
  let workdays = [];

  try {
    const [ordRes, sumRes, setRes, expRes, wdList] = await Promise.all([
      fetch('/api/orders'),
      fetch('/api/weekly-summary'),
      fetch('/api/settings'),
      fetch('/api/expenses'),
      getAllWorkdays('ALL')
    ]);
    if (ordRes.ok) orders = await ordRes.json();
    if (sumRes.ok) summary = await sumRes.json();
    if (setRes.ok) settings = await setRes.json();
    if (expRes.ok) expenses = await expRes.json();
    if (Array.isArray(wdList)) workdays = wdList;
  } catch (err) {
    console.warn('Backend fetch for Excel export failed, falling back to localDb:', err);
  }

  // Offline fallback if server not reachable
  if (!orders || orders.length === 0) {
    orders = await getOrders();
  }
  if (!summary || !summary.summary) {
    summary = await getWeeklySummary();
  }
  if (!settings || Object.keys(settings).length === 0) {
    settings = await getSettings();
  }
  if (!expenses || expenses.length === 0) {
    expenses = await getExpenses();
  }

  // 1. Prepare Orders Sheet Data
  const rows = orders.map((o) => {
    return {
      'Job ID': o.job_id,
      'Fecha': o.work_date,
      'Técnico': o.tech_id || settings.tech_default || 'Técnico Xfinity',
      'Prioritario': o.is_priority ? 'SÍ' : 'NO',
      'Dirección': o.address,
      'Ciudad': o.city || '',
      'Código Postal': o.zip_code || '',
      'Teléfono': o.phone || '',
      'Call First': o.call_first ? 'SÍ' : 'NO',
      'Metraje (ft)': Number(o.drop_footage) || 0,
      'Tipo de Cable': formatCableType(o.cable_type),
      'Direct Bury (873)': o.is_direct_bury ? 'SÍ' : 'NO',
      'Perforación (Bore)': getBoreInfo(o.bore_type)?.label || (o.bore_type && o.bore_type !== 'N' ? o.bore_type : 'Sin cruce'),
      'Road Bore (ft)': Number(o.road_bore_ft) || 0,
      'Línea Temporal (Temp)': o.is_temp ? 'SÍ' : 'NO',
      'Acceso Predio': o.premise_access || 'N',
      'Obstáculos': o.obstacles || 'N',
      'Aviso Vecino': o.neighbor_notice || 'N',
      'Tarifa Calculada ($)': Number((Number(o.rate_calculated) || 0).toFixed(2)),
      'Ajuste Supervisor ($)': Number((Number(o.manual_adjustment) || 0).toFixed(2)),
      'Motivo Ajuste': formatAdjustmentReason(o.adjustment_reason) || '',
      'Estado del Trabajo': o.status || 'Pendiente',
      'Motivo Cancelación': o.cancel_reason || '',
      'Llegó al Lugar (Millas)': (o.status === 'No Realizado' || o.status === 'Cancelado')
        ? (o.visited_site === 0 || o.visited_site === '0' ? 'NO' : (o.visited_site === null || o.visited_site === undefined ? 'Sin respuesta' : 'SÍ'))
        : '',
      'Estado de Cobro': o.payment_status || 'Pendiente',
      'Reportado WhatsApp': o.whatsapp_shared ? 'SÍ' : 'NO',
      'Notas / Despacho': o.raw_notes || ''
    };
  });

  // 2. Prepare Weekly Closures Sheet Data
  const weeksList = Array.isArray(summary?.weeks) ? summary.weeks : [];
  const weekRows = weeksList.map((w) => ({
    'Semana': w.displayLabel || w.key,
    'Fecha Inicio': w.startDate,
    'Fecha Cierre': w.endDate,
    'Órdenes Totales': w.totalJobs || 0,
    'Completados': w.completedCount || 0,
    'Pendientes': w.pendingJobsCount || 0,
    'No Realizados': w.cancelledCount || 0,
    'Metraje Instalado (ft)': Math.round(w.totalFootage || 0),
    'Total Producido ($)': Number((Number(w.totalEarnings) || 0).toFixed(2)),
    'Estado de Cobro': w.isPaid ? 'COBRADO' : 'PENDIENTE',
    'Comprobante Adjunto': (w.receipt_photo || w.receipt_filename) ? 'SÍ' : 'NO'
  }));

  // 3. Prepare Monthly Expenses Sheet Data (con clasificación fiscal Negocio vs Personal)
  const totalExpensesAll = (expenses || []).reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const totalBusinessExpenses = (expenses || [])
    .filter((e) => !isPersonalExpense(e))
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const totalPersonalExpenses = (expenses || [])
    .filter((e) => isPersonalExpense(e))
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

  const expenseRows = (expenses || []).map((e) => {
    const isPers = isPersonalExpense(e);
    const catLower = String(e.category || '').toLowerCase();
    const isVeh = !isPers && (
      catLower.includes('combustible') || catLower.includes('gasolina') || catLower.includes('fuel') ||
      catLower.includes('diésel') || catLower.includes('diesel') || catLower.includes('vehículo') ||
      catLower.includes('vehiculo') || catLower.includes('taller') || catLower.includes('mantenimiento') ||
      catLower.includes('mecánico') || catLower.includes('mecanico') || catLower.includes('llanta')
    );
    return {
      'Fecha Gasto': e.expense_date || '',
      'Mes Contable': e.month_key || (e.expense_date ? e.expense_date.slice(0, 7) : ''),
      'Ámbito Fiscal': isPers ? 'Personal (No deducible)' : (isVeh ? 'Negocio - Vehículo' : 'Negocio - Operación'),
      'Categoría': e.category || 'Combustible',
      'Descripción': e.description || '',
      'Monto ($ USD)': Number((Number(e.amount) || 0).toFixed(2)),
      'Ticket Adjunto': (e.receipt_photo || e.receipt_data) ? 'SÍ' : 'NO'
    };
  });

  // 3b. Prepare Mileage Log Sheet Data (Bitácora de Millas)
  const normalizedWorkdays = (workdays || []).map((w) => {
    const driveM = Number(w.drive_miles) || 0;
    const returnM = Number(w.return_miles) || 0;
    const extraM = Number(w.extra_miles) || 0;
    const rawTotal = Number(w.total_miles) || 0;
    const totalM = Number((rawTotal > 0 ? Math.max(rawTotal, extraM) : (driveM + returnM + extraM)).toFixed(1));
    const routeM = Number(Math.max(0, totalM - extraM).toFixed(1));
    return { ...w, extraM, routeM, totalM };
  }).filter((w) => w.totalM > 0 || w.extraM > 0);
  const totalMilesAll = normalizedWorkdays.reduce((sum, w) => sum + w.totalM, 0);
  const mileageRows = normalizedWorkdays.map((w) => ({
    'Fecha': w.date || '',
    'Hora Inicio': w.start_time || '-',
    'Hora Fin': w.end_time || '-',
    'Millas Ruta / Regreso': w.routeM,
    'Millas Logística Extra': w.extraM,
    'Total Millas Día': w.totalM,
    'Estado': w.status === 'completed' ? 'Completada' : (w.start_time ? 'En curso' : 'Solo logística')
  }));

  // 4. Prepare Summary Sheet Data
  const kpis = summary?.summary || {};
  const rateCard = normalizeRateCard(settings?.rate_card);
  const totalPaid = Number(kpis.totalPaid) || 0;
  const netBusinessProfit = totalPaid - totalBusinessExpenses;
  const netAfterAllExpenses = totalPaid - totalExpensesAll;
  const safeBasePrice = Number(rateCard?.B003?.price ?? settings.base_rate ?? 100);
  const safeDwBonus = Number(rateCard?.D20?.price ?? settings.bore_dw_bonus ?? 30);
  const safeRoadPrice = Number(rateCard?.B002?.price ?? 2.5);

  const summaryRows = [
    { 'Métrica Contable': 'Técnico Responsable', 'Valor': settings.tech_default || 'Técnico Xfinity' },
    { 'Métrica Contable': 'Fecha de Exportación', 'Valor': new Date().toLocaleDateString() },
    { 'Métrica Contable': 'Tarifa Base Conduit (B003)', 'Valor': `$${safeBasePrice.toFixed(2)}` },
    { 'Métrica Contable': 'Bono Driveway Bore (D20)', 'Valor': `+$${safeDwBonus.toFixed(2)}` },
    { 'Métrica Contable': 'Tarifa Road Bore (B002)', 'Valor': `$${safeRoadPrice.toFixed(2)} / ft` },
    { 'Métrica Contable': 'Metrajes Especiales (>300 ft)', 'Valor': 'Escalones Oficiales B003.1 – B003.9' },
    { 'Métrica Contable': 'Trabajos Totales Registrados', 'Valor': kpis.totalOrdersCount || 0 },
    { 'Métrica Contable': 'Trabajos Completados', 'Valor': kpis.totalCompletedCount || 0 },
    { 'Métrica Contable': 'Metraje Total Instalado', 'Valor': `${(Number(kpis.totalFeetAll) || 0).toLocaleString()} ft` },
    { 'Métrica Contable': 'Producción Total ($)', 'Valor': `$${(Number(kpis.totalAllEarnings) || 0).toFixed(2)}` },
    { 'Métrica Contable': 'Total Cobrado ($)', 'Valor': `$${totalPaid.toFixed(2)}` },
    { 'Métrica Contable': 'Total Pendiente por Cobrar ($)', 'Valor': `$${(Number(kpis.totalPending) || 0).toFixed(2)}` },
    { 'Métrica Contable': 'Gastos de Negocio ($)', 'Valor': `-$${totalBusinessExpenses.toFixed(2)}` },
    { 'Métrica Contable': 'Ganancia Neta Negocio (Cobrado - Negocio)', 'Valor': `$${netBusinessProfit.toFixed(2)}` },
    { 'Métrica Contable': 'Gastos Personales ($)', 'Valor': `-$${totalPersonalExpenses.toFixed(2)}` },
    { 'Métrica Contable': 'Total Millas Reportadas (mi)', 'Valor': `${totalMilesAll.toFixed(1)} mi` },
    { 'Métrica Contable': 'Saldo Final (Cobrado - Todos los Gastos)', 'Valor': `$${netAfterAllExpenses.toFixed(2)}` }
  ];

  // 5. Create Workbook
  const wb = XLSX.utils.book_new();

  // Create Works Sheet (26 columnas exactas alineadas con rows)
  const wsOrders = XLSX.utils.json_to_sheet(rows);
  wsOrders['!cols'] = [
    { wch: 11 }, // Job ID
    { wch: 12 }, // Fecha
    { wch: 16 }, // Técnico
    { wch: 11 }, // Prioritario
    { wch: 28 }, // Dirección
    { wch: 14 }, // Ciudad
    { wch: 13 }, // Código Postal
    { wch: 14 }, // Teléfono
    { wch: 10 }, // Call First
    { wch: 12 }, // Metraje (ft)
    { wch: 13 }, // Tipo de Cable
    { wch: 15 }, // Direct Bury (873)
    { wch: 18 }, // Perforación (Bore)
    { wch: 14 }, // Road Bore (ft)
    { wch: 14 }, // Línea Temporal
    { wch: 14 }, // Acceso Predio
    { wch: 14 }, // Obstáculos
    { wch: 13 }, // Aviso Vecino
    { wch: 16 }, // Tarifa Calculada
    { wch: 16 }, // Ajuste Supervisor
    { wch: 26 }, // Motivo Ajuste
    { wch: 16 }, // Estado Trabajo
    { wch: 22 }, // Motivo Cancelación
    { wch: 20 }, // Llegó al Lugar (Millas)
    { wch: 16 }, // Estado Cobro
    { wch: 16 }, // Reportado WhatsApp
    { wch: 30 }  // Notas / Despacho
  ];

  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 36 }, { wch: 24 }];

  XLSX.utils.book_append_sheet(wb, wsOrders, 'Trabajos');
  if (weekRows.length > 0) {
    const wsWeeks = XLSX.utils.json_to_sheet(weekRows);
    wsWeeks['!cols'] = [
      { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 15 }, { wch: 14 },
      { wch: 12 }, { wch: 14 }, { wch: 20 }, { wch: 18 }, { wch: 16 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(wb, wsWeeks, 'Cierres Semanales');
  }
  if (expenseRows.length > 0) {
    const wsExpenses = XLSX.utils.json_to_sheet(expenseRows);
    wsExpenses['!cols'] = [
      { wch: 14 }, { wch: 14 }, { wch: 24 }, { wch: 20 }, { wch: 28 }, { wch: 16 }, { wch: 16 }
    ];
    XLSX.utils.book_append_sheet(wb, wsExpenses, 'Gastos Mensuales');
  }
  if (mileageRows.length > 0) {
    const wsMileage = XLSX.utils.json_to_sheet(mileageRows);
    wsMileage['!cols'] = [
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 22 }, { wch: 22 }, { wch: 18 }, { wch: 14 }
    ];
    XLSX.utils.book_append_sheet(wb, wsMileage, 'Bitácora de Millas');
  }
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen Contable');

  // 6. Trigger download
  const dateStr = getLocalDateStr();
  const finalName = filename || `Contabilidad_Xfinity_${dateStr}.xlsx`;
  XLSX.writeFile(wb, finalName);

  return { success: true, count: rows.length };
}
