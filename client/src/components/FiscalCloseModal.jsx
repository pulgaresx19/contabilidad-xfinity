import React, { useState, useEffect } from 'react';
import {
  X, FileText, Download, Car, Briefcase, Route, Wallet,
  ChevronDown, ChevronUp, Check, Paperclip, DollarSign, ShieldCheck, Lightbulb, Trash2
} from 'lucide-react';
import {
  formatCurrency,
  downloadMileageLogPdf,
  downloadVehicleExpensesPdf,
  downloadOperatingExpensesPdf,
  downloadPersonalExpensesPdf
} from '../services/fiscalReportService';
import { deleteWorkdayLeg, deleteWorkday, deleteWorkdayTrip } from '../services/workdayService';

const SHORT_MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function formatShortDayMonth(dateStr) {
  if (!dateStr) return '';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  const monthIdx = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  if (monthIdx < 0 || monthIdx > 11 || Number.isNaN(day)) return dateStr;
  return `${String(day).padStart(2, '0')} ${SHORT_MONTHS[monthIdx]}`;
}

export default function FiscalCloseModal({
  isOpen,
  onClose,
  fiscal,
  loading = false,
  techName = 'Técnico Xfinity',
  onWorkdaysChanged
}) {
  const [expandedRow, setExpandedRow] = useState(null); // null | 'mileage' | 'vehicle' | 'operating'
  const [expandedDay, setExpandedDay] = useState(null);
  const [busyLegKey, setBusyLegKey] = useState(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState(null);
  const [downloadedKey, setDownloadedKey] = useState(null);

  // Al abrir el modal, las 3 filas inician siempre recogidas (contraídas)
  useEffect(() => {
    if (isOpen) {
      setExpandedRow(null);
      setExpandedDay(null);
      setBusyLegKey(null);
      setConfirmDeleteKey(null);
    }
  }, [isOpen]);

  if (!isOpen || !fiscal) return null;

  const toggleRow = (key) => {
    setExpandedRow((prev) => (prev === key ? null : key));
  };

  const triggerDownload = (e, key, fn) => {
    e.stopPropagation();
    if (loading) return;
    try {
      fn(fiscal, techName);
      setDownloadedKey(key);
      setTimeout(() => {
        setDownloadedKey((prev) => (prev === key ? null : prev));
      }, 2500);
    } catch (err) {
      console.error('Error generando PDF fiscal:', err);
    }
  };

  // Recopilar todos los viajes extra de logística para vista previa física
  const allExtraTrips = [];
  (fiscal.workdays || []).forEach((w) => {
    (w.extraTrips || []).forEach((t) => {
      allExtraTrips.push({
        date: w.date,
        destination: t.destination || 'Viaje de logística',
        type: t.trip_type === 'one_way' ? 'Solo ida' : 'Ida y vuelta',
        reason: t.reason || 'Material y logística',
        miles: Number(t.miles || 0)
      });
    });
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in modal-overlay-safe select-none"
      style={{
        paddingTop: 'max(env(safe-area-inset-top, 0px) + 16px, 1.25rem)',
        paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 16px, 1.25rem)'
      }}
      onClick={onClose}
    >
      <div
        className="bg-[#101722] border border-white/10 rounded-3xl w-full max-w-sm sm:max-w-md h-[80dvh] sm:h-[82dvh] modal-sheet-compact flex flex-col overflow-hidden shadow-2xl text-white transition-all my-auto font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Header Cockpit */}
        <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between bg-slate-900/80 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 shrink-0 shadow-md shadow-cyan-500/20">
              <FileText className="w-4 h-4 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-[14px] font-bold text-white tracking-tight truncate">
                Cierre fiscal y reportes IRS
              </h3>
              <p className="text-[11px] text-cyan-300/80 font-medium truncate">
                {fiscal.yearLabel} · Constancias descargables
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer shrink-0"
            title="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2. Panel KPI Superior 2x2 (Etiquetas neutras sobrias + cifras con color semántico) */}
        <div className="grid grid-cols-2 gap-2 px-4 py-3 bg-[#0d141e]/90 border-b border-white/10 shrink-0">
          {/* Producción completada (referencia; el 1099 oficial lo emite la compañía con lo realmente pagado) */}
          <div className="bg-[#141d2a] border border-emerald-500/25 rounded-2xl py-2 px-3 flex flex-col justify-center shadow-xs">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-slate-300">
                Producción completada
              </span>
              <DollarSign className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            </div>
            <span className="text-[15px] font-bold text-emerald-400 tabular-nums mt-0.5 truncate">
              {formatCurrency(fiscal.grossIncome)}
            </span>
            <span className="text-[10px] text-slate-400 truncate">
              {fiscal.completedJobsCount} {fiscal.completedJobsCount === 1 ? 'trabajo' : 'trabajos'} · referencia, no lo cobrado
            </span>
          </div>

          {/* Millas Totales */}
          <div className="bg-[#141d2a] border border-cyan-500/25 rounded-2xl py-2 px-3 flex flex-col justify-center shadow-xs">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-slate-300">
                Millas totales
              </span>
              <Route className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            </div>
            <span className="text-[15px] font-bold text-cyan-300 tabular-nums mt-0.5 truncate">
              {fiscal.totalMiles.toFixed(1)} <span className="text-[11px] font-medium text-cyan-400/80">mi</span>
            </span>
            <span className="text-[10px] text-slate-400 truncate">
              {fiscal.loggedDaysCount} {fiscal.loggedDaysCount === 1 ? 'jornada registrada' : 'jornadas registradas'}
            </span>
          </div>

          {/* Gastos del Vehículo */}
          <div className="bg-[#141d2a] border border-amber-500/25 rounded-2xl py-2 px-3 flex flex-col justify-center shadow-xs">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-slate-300">
                Gastos vehículo
              </span>
              <Car className="h-3.5 w-3.5 text-amber-400 shrink-0" />
            </div>
            <span className="text-[15px] font-bold text-amber-300 tabular-nums mt-0.5 truncate">
              {formatCurrency(fiscal.vehicleActualTotal)}
            </span>
            <span className="text-[10px] text-slate-400 truncate">
              Combustible y taller ({fiscal.vehicleAllItems.length})
            </span>
          </div>

          {/* Gastos de Operación */}
          <div className="bg-[#141d2a] border border-indigo-400/25 rounded-2xl py-2 px-3 flex flex-col justify-center shadow-xs">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10.5px] font-semibold text-slate-300">
                Gastos operación
              </span>
              <Briefcase className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
            </div>
            <span className="text-[15px] font-bold text-indigo-300 tabular-nums mt-0.5 truncate">
              {formatCurrency(fiscal.operatingDeductionsTotal)}
            </span>
            <span className="text-[10px] text-slate-400 truncate">
              Herramientas, hoteles, seg. ({fiscal.operatingItems.length})
            </span>
          </div>
        </div>

        {/* 3. Cuerpo Scrolleable: 3 Filas Recogidas + Guía Informativa Visible */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 sleek-scroll">
          {loading && (
            <div className="text-center py-1 text-[11px] text-cyan-300 animate-pulse">
              Sincronizando registros del período...
            </div>
          )}

          <div className="flex items-center justify-between px-0.5">
            <span className="text-[12px] font-semibold text-slate-200">
              Reportes disponibles
            </span>
            <span className="text-[10.5px] text-slate-400">
              Toca para revisar o descargar
            </span>
          </div>

          {/* =============================================================== */}
          {/* FILA 1: BITÁCORA DE MILLAS                                      */}
          {/* =============================================================== */}
          <div
            className={`rounded-2xl border overflow-hidden transition ${
              expandedRow === 'mileage'
                ? 'bg-[#141d2a] border-cyan-500/45 shadow-md shadow-cyan-950/30'
                : 'bg-[#131b26] border-white/10 hover:border-cyan-500/30'
            }`}
          >
            <div
              onClick={() => toggleRow('mileage')}
              className="p-3 flex items-center justify-between gap-2.5 cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                  <Route className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[12.5px] font-semibold text-white block truncate leading-snug">
                    Bitácora de millas
                  </span>
                  <span className="text-[10.5px] text-slate-400 block truncate">
                    Historial diario de jornadas, retornos y viajes extra
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={loading}
                  onClick={(e) => triggerDownload(e, 'mileage', downloadMileageLogPdf)}
                  className={`px-2.5 py-1.5 rounded-xl text-[10.5px] font-semibold border transition active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 ${
                    downloadedKey === 'mileage'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-cyan-500/10 hover:bg-cyan-500/20 border-cyan-500/30 text-cyan-200'
                  }`}
                  title="Descargar Bitácora de millas en PDF"
                >
                  {downloadedKey === 'mileage' ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3 text-cyan-400" />}
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRow('mileage');
                  }}
                  className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer"
                  title={expandedRow === 'mileage' ? 'Contraer historial' : 'Expandir historial físico'}
                >
                  {expandedRow === 'mileage' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {expandedRow === 'mileage' && (
              <div className="px-3 pb-3 pt-2.5 border-t border-white/10 bg-[#0b1018] space-y-3 animate-fade-in">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
                    <span>Historial diario de jornadas</span>
                    <span className="text-[10.5px] text-slate-500 tabular-nums">
                      {fiscal.workdays.length} {fiscal.workdays.length === 1 ? 'registro' : 'registros'}
                    </span>
                  </div>

                  {fiscal.workdays.length === 0 ? (
                    <div className="py-3.5 px-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-center text-[11px] text-slate-500">
                      Aún no hay jornadas ni millas registradas en este período.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-white/10 overflow-hidden">
                      <div className="grid grid-cols-12 gap-1 px-2.5 py-2 bg-[#121a26] text-[10px] font-semibold text-slate-400">
                        <span className="col-span-3">Fecha</span>
                        <span className="col-span-3">Horario</span>
                        <span className="col-span-2 text-right">Ruta</span>
                        <span className="col-span-2 text-right">Extra</span>
                        <span className="col-span-2 text-right">Total</span>
                      </div>
                      <div className="max-h-64 overflow-y-auto sleek-scroll divide-y divide-white/[0.05] text-[10.5px] tabular-nums">
                        {fiscal.workdays.map((w) => {
                          const isDayOpen = expandedDay === w.date;
                          const dayLegs = Array.isArray(w.legs) ? w.legs : [];
                          const dayExtras = Array.isArray(w.extraTrips) ? w.extraTrips : [];
                          const dayConfirmKey = `day_${w.date}`;
                          const isConfirmingDay = confirmDeleteKey === dayConfirmKey;
                          const isBusyDay = busyLegKey === dayConfirmKey;
                          return (
                            <div key={w.date}>
                              <div
                                onClick={() => {
                                  setConfirmDeleteKey(null);
                                  setExpandedDay((prev) => (prev === w.date ? null : w.date));
                                }}
                                className="grid grid-cols-12 gap-1 px-2.5 py-2 items-center text-slate-300 hover:bg-white/[0.04] cursor-pointer transition"
                                title={`Fecha: ${w.date} · Toca para ver los tramos`}
                              >
                                <span className="col-span-3 text-white font-medium whitespace-nowrap">
                                  {formatShortDayMonth(w.date)}
                                </span>
                                <span className="col-span-3 text-[10px] text-slate-400 truncate">
                                  {w.start_time ? `${w.start_time}${w.end_time ? ' – ' + w.end_time : ''}` : 'Logística'}
                                </span>
                                <span className="col-span-2 text-right text-slate-400">{w.routeMiles.toFixed(1)}</span>
                                <span className="col-span-2 text-right text-slate-400">{w.extraMiles.toFixed(1)}</span>
                                <span className="col-span-2 flex items-center justify-end gap-1 font-semibold text-cyan-300">
                                  <span>{w.totalMiles.toFixed(1)}</span>
                                  {isDayOpen
                                    ? <ChevronUp className="h-3 w-3 text-cyan-400 shrink-0" />
                                    : <ChevronDown className="h-3 w-3 text-slate-500 shrink-0" />}
                                </span>
                              </div>

                              {isDayOpen && (
                                <div className="px-2.5 py-2 bg-[#0b1019] border-t border-white/[0.06] space-y-2">
                                  {(w.start_address || w.end_address) && (
                                    <div className="text-[9.5px] text-slate-400 space-y-0.5 pb-1.5 border-b border-white/[0.05]">
                                      <div className="flex items-start gap-1.5">
                                        <span className="text-cyan-400 font-semibold shrink-0">Salida:</span>
                                        <span className="text-slate-300 break-words leading-snug">{w.start_address || 'Punto A'}</span>
                                      </div>
                                      <div className="flex items-start gap-1.5">
                                        <span className="text-emerald-400 font-semibold shrink-0">Cierre:</span>
                                        <span className="text-slate-300 break-words leading-snug">
                                          {String(w.end_address || 'En curso').replace(/^Punto A:\s*/i, '')}
                                        </span>
                                      </div>
                                    </div>
                                  )}

                                  {dayLegs.length === 0 && dayExtras.length === 0 ? (
                                    <p className="text-[10px] text-slate-500 py-1">
                                      Sin tramos individuales guardados para este día.
                                    </p>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {dayLegs.map((leg) => {
                                        const legKey = `leg_${leg.id}`;
                                        const isConfirmingLeg = confirmDeleteKey === legKey;
                                        const isBusyLeg = busyLegKey === legKey;
                                        return (
                                          <div
                                            key={leg.id}
                                            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.05] text-[10px]"
                                          >
                                            <div className="min-w-0 flex-1 space-y-0.5">
                                              <div className="flex items-start gap-1.5">
                                                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shrink-0 mt-1.5" />
                                                <span className="text-slate-300 break-words leading-snug">
                                                  {leg.from_label || 'Origen'}
                                                </span>
                                              </div>
                                              <div className="flex items-start gap-1.5">
                                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0 mt-1.5" />
                                                <span className="text-white font-medium break-words leading-snug">
                                                  {leg.to_label || 'Destino'}
                                                </span>
                                              </div>
                                              <span className="block text-[9px] text-slate-500 pl-3">
                                                {leg.leg_type === 'return' ? 'Regreso' : 'Tramo de ruta'}
                                                {leg.estimated ? ' · Estimado' : ''}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                              <span className="font-mono font-semibold text-cyan-300">
                                                {Number(leg.miles || 0).toFixed(1)} mi
                                              </span>
                                              {isConfirmingLeg ? (
                                                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                                  <button
                                                    type="button"
                                                    disabled={isBusyLeg}
                                                    onClick={async () => {
                                                      setBusyLegKey(legKey);
                                                      await deleteWorkdayLeg({ date: w.date, legId: leg.id });
                                                      if (onWorkdaysChanged) await onWorkdaysChanged();
                                                      setBusyLegKey(null);
                                                      setConfirmDeleteKey(null);
                                                    }}
                                                    className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[9.5px] font-bold cursor-pointer disabled:opacity-50"
                                                  >
                                                    {isBusyLeg ? '...' : 'Sí'}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    disabled={isBusyLeg}
                                                    onClick={() => setConfirmDeleteKey(null)}
                                                    className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/15 text-slate-300 text-[9.5px] font-semibold cursor-pointer"
                                                  >
                                                    No
                                                  </button>
                                                </div>
                                              ) : (
                                                <button
                                                  type="button"
                                                  disabled={isBusyLeg}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setConfirmDeleteKey(legKey);
                                                  }}
                                                  className="p-1 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer disabled:opacity-50"
                                                  title="Eliminar este tramo"
                                                >
                                                  <Trash2 className="h-3 w-3" />
                                                </button>
                                              )}
                                            </div>
                                          </div>
                                        );
                                      })}

                                      {dayExtras.map((trip, idx) => {
                                        const tripKey = trip.id ? String(trip.id) : `idx_${idx}`;
                                        const tripConfirmKey = `trip_${tripKey}`;
                                        const isConfirmingTrip = confirmDeleteKey === tripConfirmKey;
                                        const isBusyTrip = busyLegKey === tripConfirmKey;
                                        return (
                                          <div
                                            key={tripKey}
                                            className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-emerald-500/[0.05] border border-emerald-500/20 text-[10px]"
                                          >
                                            <div className="min-w-0 flex-1">
                                              <span className="block text-emerald-200 break-words leading-snug">
                                                📦 {trip.destination || 'Viaje extra'}
                                              </span>
                                              <span className="text-[9px] text-slate-500 truncate block">
                                                {trip.reason || 'Logística'} · {trip.trip_type === 'one_way' ? 'Solo ida' : 'Ida y vuelta'}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                              <span className="font-mono font-semibold text-emerald-300">
                                                {Number(trip.miles || 0).toFixed(1)} mi
                                              </span>
                                              {isConfirmingTrip ? (
                                                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                                  <button
                                                    type="button"
                                                    disabled={isBusyTrip}
                                                    onClick={async () => {
                                                      setBusyLegKey(tripConfirmKey);
                                                      await deleteWorkdayTrip({ date: w.date, tripId: tripKey });
                                                      if (onWorkdaysChanged) await onWorkdaysChanged();
                                                      setBusyLegKey(null);
                                                      setConfirmDeleteKey(null);
                                                    }}
                                                    className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[9.5px] font-bold cursor-pointer disabled:opacity-50"
                                                  >
                                                    {isBusyTrip ? '...' : 'Sí'}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    disabled={isBusyTrip}
                                                    onClick={() => setConfirmDeleteKey(null)}
                                                    className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/15 text-slate-300 text-[9.5px] font-semibold cursor-pointer"
                                                  >
                                                    No
                                                  </button>
                                                </div>
                                              ) : (
                                                <button
                                                  type="button"
                                                  disabled={isBusyTrip}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    setConfirmDeleteKey(tripConfirmKey);
                                                  }}
                                                  className="p-1 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 cursor-pointer disabled:opacity-50"
                                                  title="Eliminar viaje extra"
                                                >
                                                  <Trash2 className="h-3 w-3" />
                                                </button>
                                              )}
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}

                                  {/* Borrar día completo (al final de la fila expandida, con confirmación) */}
                                  <div className="flex items-center justify-end pt-1.5 border-t border-white/[0.05]">
                                    {isConfirmingDay ? (
                                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                        <span className="text-[9.5px] text-rose-300 font-semibold">
                                          ¿Borrar todo el día {formatShortDayMonth(w.date)}?
                                        </span>
                                        <button
                                          type="button"
                                          disabled={isBusyDay}
                                          onClick={async () => {
                                            setBusyLegKey(dayConfirmKey);
                                            await deleteWorkday(w.date);
                                            if (onWorkdaysChanged) await onWorkdaysChanged();
                                            setBusyLegKey(null);
                                            setConfirmDeleteKey(null);
                                          }}
                                          className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[9.5px] font-bold cursor-pointer disabled:opacity-50"
                                        >
                                          {isBusyDay ? 'Borrando...' : 'Sí, borrar'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusyDay}
                                          onClick={() => setConfirmDeleteKey(null)}
                                          className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-slate-300 text-[9.5px] font-semibold cursor-pointer"
                                        >
                                          No
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={isBusyDay}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setConfirmDeleteKey(dayConfirmKey);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-[9.5px] font-semibold cursor-pointer disabled:opacity-50"
                                        title="Eliminar toda la jornada de millas de este día"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                        <span>Borrar día</span>
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="grid grid-cols-12 gap-1 px-2.5 py-2 bg-[#121a26] border-t border-white/10 text-[10.5px] font-bold tabular-nums">
                        <span className="col-span-6 text-slate-300">Total acumulado</span>
                        <span className="col-span-2 text-right text-slate-300">{fiscal.routeMiles.toFixed(1)}</span>
                        <span className="col-span-2 text-right text-slate-300">{fiscal.extraMiles.toFixed(1)}</span>
                        <span className="col-span-2 text-right text-cyan-300">{fiscal.totalMiles.toFixed(1)}</span>
                      </div>
                    </div>
                  )}
                </div>

                {allExtraTrips.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-slate-300">
                      Viajes extra de logística ({allExtraTrips.length})
                    </span>
                    <div className="rounded-xl border border-white/10 overflow-hidden max-h-32 overflow-y-auto sleek-scroll divide-y divide-white/[0.05]">
                      {allExtraTrips.map((t, idx) => (
                        <div key={`${t.date}_${idx}`} className="px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px]">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-400 tabular-nums shrink-0">{t.date}</span>
                              <span className="font-medium text-white truncate">{t.destination}</span>
                            </div>
                            <span className="text-[10px] text-slate-500 block truncate">
                              {t.reason} · {t.type}
                            </span>
                          </div>
                          <span className="font-semibold text-cyan-300 tabular-nums shrink-0">
                            {t.miles.toFixed(1)} mi
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* =============================================================== */}
          {/* FILA 2: GASTOS REALES DEL VEHÍCULO                              */}
          {/* =============================================================== */}
          <div
            className={`rounded-2xl border overflow-hidden transition ${
              expandedRow === 'vehicle'
                ? 'bg-[#141d2a] border-amber-500/45 shadow-md shadow-amber-950/30'
                : 'bg-[#131b26] border-white/10 hover:border-amber-500/30'
            }`}
          >
            <div
              onClick={() => toggleRow('vehicle')}
              className="p-3 flex items-center justify-between gap-2.5 cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <Car className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[12.5px] font-semibold text-white block truncate leading-snug">
                    Gastos reales del vehículo
                  </span>
                  <span className="text-[10.5px] text-slate-400 block truncate">
                    Suma mensual y comprobantes de combustible y taller
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={loading}
                  onClick={(e) => triggerDownload(e, 'vehicle', downloadVehicleExpensesPdf)}
                  className={`px-2.5 py-1.5 rounded-xl text-[10.5px] font-semibold border transition active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 ${
                    downloadedKey === 'vehicle'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 text-amber-200'
                  }`}
                  title="Descargar Gastos reales del vehículo en PDF"
                >
                  {downloadedKey === 'vehicle' ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3 text-amber-400" />}
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRow('vehicle');
                  }}
                  className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer"
                  title={expandedRow === 'vehicle' ? 'Contraer detalle' : 'Expandir suma mensual y comprobantes'}
                >
                  {expandedRow === 'vehicle' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {expandedRow === 'vehicle' && (
              <div className="px-3 pb-3 pt-2.5 border-t border-white/10 bg-[#0b1018] space-y-3 animate-fade-in">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-slate-300">
                    Suma mensual (combustible y taller)
                  </span>

                  {fiscal.vehicleMonthlyBreakdown.length === 0 ? (
                    <div className="py-3.5 px-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-center text-[11px] text-slate-500">
                      No hay gastos de combustible ni mantenimiento en este período.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-white/10 overflow-hidden">
                      <div className="grid grid-cols-4 gap-1 px-2.5 py-2 bg-[#121a26] text-[10px] font-semibold text-slate-400">
                        <span>Mes</span>
                        <span className="text-right">Combustible</span>
                        <span className="text-right">Taller</span>
                        <span className="text-right">Total</span>
                      </div>
                      <div className="max-h-36 overflow-y-auto sleek-scroll divide-y divide-white/[0.05] text-[10.5px] tabular-nums">
                        {fiscal.vehicleMonthlyBreakdown.map((m) => (
                          <div key={m.monthKey} className="grid grid-cols-4 gap-1 px-2.5 py-2 items-center text-slate-300">
                            <span className="font-medium text-white truncate">{m.label}</span>
                            <span className="text-right text-amber-200/90">{formatCurrency(m.fuel)}</span>
                            <span className="text-right text-blue-300">{formatCurrency(m.maintenance)}</span>
                            <span className="text-right font-semibold text-white">{formatCurrency(m.total)}</span>
                          </div>
                        ))}
                      </div>
                      <div className="grid grid-cols-4 gap-1 px-2.5 py-2 bg-[#121a26] border-t border-white/10 text-[10.5px] font-bold tabular-nums">
                        <span className="text-slate-300">Total</span>
                        <span className="text-right text-amber-300">{formatCurrency(fiscal.fuelTotal)}</span>
                        <span className="text-right text-blue-300">{formatCurrency(fiscal.maintenanceTotal)}</span>
                        <span className="text-right text-white">{formatCurrency(fiscal.vehicleActualTotal)}</span>
                      </div>
                    </div>
                  )}
                </div>

                {fiscal.vehicleAllItems.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
                      <span>Detalle de comprobantes</span>
                      <span className="text-[10.5px] text-slate-500 tabular-nums">
                        {fiscal.vehicleAllItems.length} {fiscal.vehicleAllItems.length === 1 ? 'registro' : 'registros'}
                      </span>
                    </div>
                    <div className="rounded-xl border border-white/10 overflow-hidden max-h-40 overflow-y-auto sleek-scroll divide-y divide-white/[0.05]">
                      {fiscal.vehicleAllItems.map((exp, idx) => (
                        <div key={exp.id || idx} className="px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px]">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-400 tabular-nums shrink-0">{exp.expense_date}</span>
                              <span className="font-medium text-white truncate">
                                {exp.description || exp.category}
                              </span>
                              {(exp.receipt_photo || exp.receipt_data) && (
                                <Paperclip className="h-3 w-3 text-amber-400 shrink-0" title="Con ticket adjunto" />
                              )}
                            </div>
                            <span className="text-[10px] text-slate-500 block">
                              {exp.vehicleBucket === 'fuel' ? 'Combustible' : 'Taller y mantenimiento'}
                            </span>
                          </div>
                          <span className="font-semibold text-amber-300 tabular-nums shrink-0">
                            {formatCurrency(exp.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* =============================================================== */}
          {/* FILA 3: GASTOS DE OPERACIÓN (HERRAMIENTAS, HOTELES, SEGUROS)    */}
          {/* =============================================================== */}
          <div
            className={`rounded-2xl border overflow-hidden transition ${
              expandedRow === 'operating'
                ? 'bg-[#141d2a] border-indigo-400/45 shadow-md shadow-indigo-950/30'
                : 'bg-[#131b26] border-white/10 hover:border-indigo-400/30'
            }`}
          >
            <div
              onClick={() => toggleRow('operating')}
              className="p-3 flex items-center justify-between gap-2.5 cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shrink-0">
                  <Briefcase className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[12.5px] font-semibold text-white block truncate leading-snug">
                    Gastos de operación
                  </span>
                  <span className="text-[10.5px] text-slate-400 block truncate">
                    Desglose de herramientas, hoteles, seguros y otros
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={loading}
                  onClick={(e) => triggerDownload(e, 'operating', downloadOperatingExpensesPdf)}
                  className={`px-2.5 py-1.5 rounded-xl text-[10.5px] font-semibold border transition active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 ${
                    downloadedKey === 'operating'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-indigo-500/10 hover:bg-indigo-500/20 border-indigo-400/30 text-indigo-200'
                  }`}
                  title="Descargar Gastos de operación en PDF"
                >
                  {downloadedKey === 'operating' ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3 text-indigo-400" />}
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRow('operating');
                  }}
                  className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer"
                  title={expandedRow === 'operating' ? 'Contraer detalle' : 'Expandir desglose por categoría'}
                >
                  {expandedRow === 'operating' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {expandedRow === 'operating' && (
              <div className="px-3 pb-3 pt-2.5 border-t border-white/10 bg-[#0b1018] space-y-3 animate-fade-in">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-slate-300">
                    Resumen por categoría deducible
                  </span>
                  <div className="rounded-xl border border-white/10 overflow-hidden divide-y divide-white/[0.05] text-[11px]">
                    <div className="px-2.5 py-2 flex items-center justify-between">
                      <span className="text-slate-300">Herramientas y materiales ({fiscal.toolsCount})</span>
                      <span className="font-semibold text-white tabular-nums">{formatCurrency(fiscal.toolsTotal)}</span>
                    </div>
                    <div className="px-2.5 py-2 flex items-center justify-between">
                      <span className="text-slate-300">Hoteles y alojamiento ({fiscal.lodgingCount})</span>
                      <span className="font-semibold text-white tabular-nums">{formatCurrency(fiscal.lodgingTotal)}</span>
                    </div>
                    <div className="px-2.5 py-2 flex items-center justify-between">
                      <span className="text-slate-300">Seguros comerciales y licencias ({fiscal.insuranceCount})</span>
                      <span className="font-semibold text-white tabular-nums">{formatCurrency(fiscal.insuranceTotal)}</span>
                    </div>
                    <div className="px-2.5 py-2 flex items-center justify-between">
                      <span className="text-slate-300">Otros gastos de negocio ({fiscal.otherBusinessCount})</span>
                      <span className="font-semibold text-white tabular-nums">{formatCurrency(fiscal.otherBusinessTotal)}</span>
                    </div>
                    <div className="px-2.5 py-2 bg-[#121a26] flex items-center justify-between font-bold">
                      <span className="text-slate-300">Total operación</span>
                      <span className="text-indigo-300 tabular-nums">{formatCurrency(fiscal.operatingDeductionsTotal)}</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
                    <span>Detalle de comprobantes</span>
                    <span className="text-[10.5px] text-slate-500 tabular-nums">
                      {fiscal.operatingItems.length} {fiscal.operatingItems.length === 1 ? 'registro' : 'registros'}
                    </span>
                  </div>
                  {fiscal.operatingItems.length === 0 ? (
                    <div className="py-3.5 px-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-center text-[11px] text-slate-500">
                      No hay gastos operativos registrados en este período.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-white/10 overflow-hidden max-h-40 overflow-y-auto sleek-scroll divide-y divide-white/[0.05]">
                      {fiscal.operatingItems.map((exp, idx) => (
                        <div key={exp.id || idx} className="px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px]">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-400 tabular-nums shrink-0">{exp.expense_date}</span>
                              <span className="font-medium text-white truncate">
                                {exp.description || exp.category}
                              </span>
                              {(exp.receipt_photo || exp.receipt_data) && (
                                <Paperclip className="h-3 w-3 text-indigo-400 shrink-0" title="Con ticket adjunto" />
                              )}
                            </div>
                            <span className="text-[10px] text-slate-500 block">{exp.category}</span>
                          </div>
                          <span className="font-semibold text-indigo-300 tabular-nums shrink-0">
                            {formatCurrency(exp.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 3D. REPORTE 4: GASTOS PERSONALES */}
          <div
            className={`rounded-2xl border transition-all overflow-hidden ${
              expandedRow === 'personal'
                ? 'bg-[#141d2a] border-violet-400/45 shadow-md shadow-violet-950/30'
                : 'bg-[#131b26] border-white/10 hover:border-violet-400/30'
            }`}
          >
            <div
              onClick={() => toggleRow('personal')}
              className="p-3 flex items-center justify-between gap-2.5 cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-xl bg-violet-500/15 border border-violet-400/30 flex items-center justify-center text-violet-300 shrink-0">
                  <Wallet className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="text-[12.5px] font-semibold text-white block truncate leading-snug">
                    Gastos personales
                  </span>
                  <span className="text-[10.5px] text-slate-400 block truncate">
                    Desglose de renta, hogar y gastos personales
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={loading}
                  onClick={(e) => triggerDownload(e, 'personal', downloadPersonalExpensesPdf)}
                  className={`px-2.5 py-1.5 rounded-xl text-[10.5px] font-semibold border transition active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1 ${
                    downloadedKey === 'personal'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-violet-500/10 hover:bg-violet-500/20 border-violet-400/30 text-violet-200'
                  }`}
                  title="Descargar Gastos personales en PDF"
                >
                  {downloadedKey === 'personal' ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3 text-violet-400" />}
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRow('personal');
                  }}
                  className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer"
                  title={expandedRow === 'personal' ? 'Contraer detalle' : 'Expandir desglose personal'}
                >
                  {expandedRow === 'personal' ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {expandedRow === 'personal' && (
              <div className="px-3 pb-3 pt-2.5 border-t border-white/10 bg-[#0b1018] space-y-3 animate-fade-in">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-slate-300">
                    Resumen por categoría personal
                  </span>
                  <div className="rounded-xl border border-white/10 overflow-hidden divide-y divide-white/[0.05] text-[11px]">
                    {(fiscal.personalCategoryBreakdown || []).map((c) => (
                      <div key={c.category} className="px-2.5 py-2 flex items-center justify-between gap-2">
                        <span className="text-slate-300 truncate">{c.category} ({c.count})</span>
                        <span className="font-semibold text-white tabular-nums shrink-0">{formatCurrency(c.total)}</span>
                      </div>
                    ))}
                    <div className="px-2.5 py-2 bg-[#121a26] flex items-center justify-between font-bold">
                      <span className="text-slate-300">Total gastos personales</span>
                      <span className="text-violet-300 tabular-nums">{formatCurrency(fiscal.personalExcludedTotal)}</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-300">
                    <span>Detalle de gastos personales</span>
                    <span className="text-[10.5px] text-slate-500 tabular-nums">
                      {fiscal.personalExcludedCount} {fiscal.personalExcludedCount === 1 ? 'registro' : 'registros'}
                    </span>
                  </div>
                  {(fiscal.personalItems || []).length === 0 ? (
                    <div className="py-3.5 px-3 rounded-xl bg-white/[0.02] border border-white/[0.06] text-center text-[11px] text-slate-500">
                      No hay gastos personales registrados en este período.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-white/10 overflow-hidden max-h-44 overflow-y-auto sleek-scroll divide-y divide-white/[0.05]">
                      {(fiscal.personalItems || []).map((exp, idx) => (
                        <div key={exp.id || idx} className="px-2.5 py-2 flex items-center justify-between gap-2 text-[10.5px]">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-slate-400 tabular-nums shrink-0">{exp.expense_date || exp.month_key}</span>
                              <span className="font-medium text-white truncate">
                                {exp.description || exp.category || 'Gasto personal'}
                              </span>
                              {(exp.receipt_photo || exp.receipt_data) && (
                                <Paperclip className="h-3 w-3 text-violet-400 shrink-0" title="Con ticket adjunto" />
                              )}
                            </div>
                            <span className="text-[10px] text-slate-500 block">{exp.category || 'Personal'}</span>
                          </div>
                          <span className="font-semibold text-violet-300 tabular-nums shrink-0">
                            {formatCurrency(exp.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 4. Tarjeta Informativa Siempre Visible y Bien Organizada (aprovecha el espacio con vida) */}
          <div className="mt-1 p-3.5 rounded-2xl bg-gradient-to-br from-[#131d2c] via-[#101825] to-[#0e1522] border border-cyan-500/20 space-y-2.5 shadow-sm">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                <Lightbulb className="h-3.5 w-3.5" />
              </div>
              <span className="text-[12px] font-semibold text-white">
                Guía rápida para tu declaración 1099
              </span>
            </div>

            <div className="space-y-2 text-[11px] text-slate-300 leading-relaxed">
              <div className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 mt-1.5 shrink-0" />
                <p className="text-slate-400">
                  <strong className="text-slate-200 font-semibold">Vehículo (elige 1 opción):</strong> presenta la <span className="text-cyan-300 font-medium">Bitácora de millas</span> con la tarifa oficial del año, o bien los <span className="text-amber-300 font-medium">Gastos reales del vehículo</span> (combustible y taller).
                </p>
              </div>

              <div className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 mt-1.5 shrink-0" />
                <p className="text-slate-400">
                  <strong className="text-slate-200 font-semibold">Operación aparte:</strong> tus <span className="text-indigo-300 font-medium">Gastos de operación</span> (herramientas, hoteles y seguros comerciales) se reportan de forma independiente.
                </p>
              </div>

              <div className="flex items-start gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 mt-1.5 shrink-0" />
                <p className="text-slate-400">
                  <strong className="text-slate-200 font-semibold">Separación automática:</strong> los gastos personales quedan fuera de todos los PDF fiscales
                  {fiscal.personalExcludedCount > 0 ? ` (${fiscal.personalExcludedCount} excluidos en este período).` : '.'}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* 5. Footer Limpio */}
        <div className="px-4 py-3 border-t border-white/10 bg-[#0d141e] flex items-center justify-between gap-2 shrink-0">
          <span className="text-[10.5px] text-slate-400 flex items-center gap-1.5 truncate">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">Datos reales listos para exportar</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold transition active:scale-95 cursor-pointer border border-white/10 shrink-0"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
