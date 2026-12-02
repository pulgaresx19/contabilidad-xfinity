import React, { useState, useEffect } from 'react';
import {
  X, DollarSign, CheckCheck, Clock, Share2,
  Camera, Car, Zap, Plus, Trash2, ChevronDown, ChevronUp, MapPin
} from 'lucide-react';
import { formatDateFriendly, getLocalDateStr } from '../utils/dateUtils';
import { formatCableType, getBoreInfo } from '../utils/remarkUtils';
import { getWorkday, deleteWorkdayTrip, deleteWorkday, clearEntireDay, calculateMinutesBetween, formatWorkdayHours } from '../services/workdayService';
import AddExtraTripModal from './AddExtraTripModal';
import EmptyStateCard from './EmptyStateCard';

const formatMoney = (val) => {
  const num = Number(val) || 0;
  return num % 1 === 0 ? num.toFixed(0) : num.toFixed(2);
};

export default function DayFinancialModal({
  isOpen,
  onClose,
  activeDate,
  orders = [],
  onSelectJob,
  onOpenPhotos,
  onOpenShareModal,
  localSharedMap = {},
  workday = null,
  isMileageEnabled = false,
  onWorkdayUpdated,
  onDayCleared
}) {
  const [filter, setFilter] = useState('all'); // 'all' | 'completed' | 'pending' | 'cancelled'
  const [internalMileageEnabled, setInternalMileageEnabled] = useState(isMileageEnabled);
  const [internalWorkday, setInternalWorkday] = useState(workday);

  // Estado para Modal Reutilizable de Viaje Extra / Suministros y Reporte Desplegable
  const [showExtraTripModal, setShowExtraTripModal] = useState(false);
  const [showTripsReport, setShowTripsReport] = useState(false);
  const [confirmDeleteTripId, setConfirmDeleteTripId] = useState(null);
  const [deletingTripId, setDeletingTripId] = useState(null);
  const [showClearDayConfirm, setShowClearDayConfirm] = useState(false);
  const [clearingDayMode, setClearingDayMode] = useState(null); // null | 'workday' | 'all'
  const [, setLiveTick] = useState(0);

  // Siempre que se abra el modal, inicia enfocado en Todos los trabajos
  useEffect(() => {
    if (isOpen) {
      setFilter('all');
      setShowTripsReport(false);
      setConfirmDeleteTripId(null);
      setShowClearDayConfirm(false);
      setClearingDayMode(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (isMileageEnabled !== undefined) {
      setInternalMileageEnabled(isMileageEnabled);
    } else {
      try {
        const cached = localStorage.getItem('xfinity_cached_settings');
        if (cached) {
          const s = JSON.parse(cached);
          setInternalMileageEnabled(s.mileage_tracking_enabled === '1' || s.mileage_tracking_enabled === true);
        }
      } catch (_) {}
    }
  }, [isMileageEnabled, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    if (workday) {
      setInternalWorkday(workday);
    }
    if (activeDate) {
      getWorkday(activeDate).then((d) => {
        if (!cancelled && d) setInternalWorkday(d);
      });
    }
    return () => { cancelled = true; };
  }, [isOpen, workday, activeDate]);

  // Refrescar el medidor de horas y $/h cada 30s mientras la jornada de hoy siga abierta
  useEffect(() => {
    const inProg = internalWorkday?.status === 'in_progress' && Boolean(internalWorkday?.start_time);
    const isToday = !activeDate || activeDate === getLocalDateStr();
    if (!isOpen || !inProg || !isToday) return;
    const id = setInterval(() => setLiveTick((t) => t + 1), 30000);
    return () => clearInterval(id);
  }, [isOpen, internalWorkday?.status, internalWorkday?.start_time, activeDate]);

  const handleDeleteExtraTrip = async (tripKey) => {
    setDeletingTripId(tripKey);
    try {
      const updated = await deleteWorkdayTrip({ date: activeDate, tripId: tripKey });
      if (updated) {
        setInternalWorkday(updated);
        if (onWorkdayUpdated) onWorkdayUpdated(updated);
      }
    } finally {
      setDeletingTripId(null);
      setConfirmDeleteTripId(null);
    }
  };

  if (!isOpen) return null;

  const currentWorkday = internalWorkday || workday;
  const effectiveMileage = internalMileageEnabled ?? isMileageEnabled;
  const isTodayDate = !activeDate || activeDate === getLocalDateStr();

  const completedOrders = orders.filter((o) => o.status === 'Completado');
  const cancelledOrders = orders.filter((o) => o.status === 'No Realizado' || o.status === 'Cancelado');
  const pendingOrders = orders.filter((o) => o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado');

  const completedEarnings = completedOrders.reduce((sum, o) => sum + (parseFloat(o.rate_calculated) || 0), 0);
  const pendingEarnings = pendingOrders.reduce((sum, o) => sum + (parseFloat(o.rate_calculated) || 0), 0);
  const totalPotential = completedEarnings + pendingEarnings;
  const completedFootage = Math.round(completedOrders.reduce((sum, o) => sum + (parseFloat(o.drop_footage) || 0), 0));

  const isCompleted = currentWorkday?.status === 'completed';
  const isInProgress = currentWorkday?.status === 'in_progress' && Boolean(currentWorkday?.start_time);
  const isNotStarted = !currentWorkday?.start_time && !isCompleted;

  const displayMiles = currentWorkday ? (Number(currentWorkday.total_miles) || Number(currentWorkday.drive_miles) || 0) : 0;
  const displayMinutes = currentWorkday
    ? (isCompleted
        ? (Number(currentWorkday.total_minutes) || (currentWorkday.start_time && currentWorkday.end_time ? calculateMinutesBetween(currentWorkday.start_time, currentWorkday.end_time) : 0))
        : (isInProgress
            ? (isTodayDate
                ? calculateMinutesBetween(currentWorkday.start_time, null)
                : (() => {
                    const lastTs = orders
                      .filter(o => o.status === 'Completado' || o.status === 'No Realizado' || o.status === 'Cancelado')
                      .map(o => new Date(/[TZ]/.test(String(o.completed_at || o.updated_at || '')) ? String(o.completed_at || o.updated_at) : `${String(o.completed_at || o.updated_at || '').replace(' ', 'T')}Z`))
                      .filter(d => !isNaN(d.getTime()))
                      .sort((a, b) => b.getTime() - a.getTime())[0];
                    if (!lastTs) return 0;
                    const endClock = lastTs.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
                    return calculateMinutesBetween(currentWorkday.start_time, endClock);
                  })())
            : 0))
    : 0;

  // Evitar picos irreales (ej. $100 en 3 min = $2000/h): durante la primera hora se divide entre mínimo 1 hora
  const effectiveHoursForRate = displayMinutes > 0 ? Math.max(1, displayMinutes / 60) : 0;
  const ratePerHour = effectiveHoursForRate > 0 ? (completedEarnings / effectiveHoursForRate) : 0;
  const hasReturn = isCompleted && Number(currentWorkday?.return_miles || 0) > 0;
  const showCockpitBar = Boolean(effectiveMileage);

  const extraTrips = (() => {
    if (!currentWorkday?.extra_trips) return [];
    try {
      return typeof currentWorkday.extra_trips === 'string'
        ? JSON.parse(currentWorkday.extra_trips)
        : currentWorkday.extra_trips;
    } catch (_) {
      return [];
    }
  })();

  const displayedOrders = filter === 'completed'
    ? completedOrders
    : filter === 'pending'
    ? pendingOrders
    : filter === 'cancelled'
    ? cancelledOrders
    : orders;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in modal-overlay-safe select-none"
      style={{
        paddingTop: 'max(env(safe-area-inset-top, 0px) + 16px, 1.25rem)',
        paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 16px, 1.25rem)'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="bg-[#101722] border border-white/10 rounded-3xl w-full max-w-sm sm:max-w-md h-[80dvh] sm:h-[82dvh] modal-sheet-compact flex flex-col overflow-hidden shadow-2xl text-white transition-all"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between bg-slate-900/80 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-slate-950 shrink-0 shadow-md shadow-emerald-500/20">
              <DollarSign className="h-4.5 w-4.5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-white truncate">
                Estado Financiero del Día
              </h3>
              <p className="text-[10.5px] text-slate-400 font-semibold truncate">
                {formatDateFriendly(activeDate)} • Balance de Jornada
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-400 hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
            title="Cerrar ventana"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2. Resumen de KPIs Financieros */}
        <div className="p-3 bg-[#0a0f18] border-b border-white/5 shrink-0">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {/* Realizados */}
            <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col">
              <span className="text-[9.5px] font-bold text-emerald-300 uppercase tracking-wider truncate">
                Realizados
              </span>
              <span className="text-sm sm:text-base font-black font-mono text-emerald-400 mt-0.5">
                ${formatMoney(completedEarnings)}
              </span>
              <span className="text-[9.5px] text-emerald-300/80 font-medium mt-auto truncate">
                ✓ {completedOrders.length} {completedOrders.length === 1 ? 'realizado' : 'realizados'}
              </span>
            </div>

            {/* Pendientes */}
            <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col">
              <span className="text-[9.5px] font-bold text-amber-300 uppercase tracking-wider truncate">
                Pendientes
              </span>
              <span className="text-sm sm:text-base font-black font-mono text-amber-400 mt-0.5">
                ${formatMoney(pendingEarnings)}
              </span>
              <span className="text-[9.5px] text-amber-300/80 font-medium mt-auto truncate">
                ⏳ {pendingOrders.length} {pendingOrders.length === 1 ? 'pendiente' : 'pendientes'}
              </span>
            </div>

            {/* Proyección Total */}
            <div className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex flex-col">
              <span className="text-[9.5px] font-bold text-cyan-300 uppercase tracking-wider truncate">
                Proyección
              </span>
              <span className="text-sm sm:text-base font-black font-mono text-cyan-400 mt-0.5">
                ${formatMoney(totalPotential)}
              </span>
              <span className="text-[9.5px] text-cyan-300/80 font-medium mt-auto truncate">
                {orders.length} asignados
              </span>
            </div>

            {/* Metraje Instalado */}
            <div className="p-2 rounded-xl bg-[#16202c] border border-white/10 flex flex-col">
              <span className="text-[9.5px] font-bold text-slate-300 uppercase tracking-wider truncate">
                Metraje Realizado
              </span>
              <span className="text-sm sm:text-base font-black font-mono text-white mt-0.5">
                {completedFootage} <span className="text-[10px] font-normal text-slate-400">ft</span>
              </span>
              <span className="text-[9.5px] text-slate-400 font-medium mt-auto truncate">
                enterrados
              </span>
            </div>
          </div>

          {/* Franja Unificada de Rendimiento de la Jornada y Control Fiscal (siempre visible si control fiscal está activo) */}
          {showCockpitBar && (
            <div className="mt-2.5 p-2 rounded-xl bg-slate-900/90 border border-cyan-500/25 space-y-1.5 shadow-xs">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <div className="flex items-center gap-1.5 min-w-0 truncate">
                  <Car className={`h-3.5 w-3.5 shrink-0 ${displayMiles > 0 ? 'text-cyan-400' : 'text-slate-500'}`} />
                  <span className={`font-bold tracking-tight ${displayMiles > 0 ? 'text-white' : 'text-slate-400'}`}>
                    {displayMiles.toFixed(1)} mi
                  </span>
                  {hasReturn ? (
                    <span className="text-[9.5px] text-cyan-300 font-sans font-medium truncate">(con regreso)</span>
                  ) : isInProgress ? (
                    <span className="text-[9.5px] text-amber-300 font-sans font-medium truncate">(en curso)</span>
                  ) : isNotStarted ? (
                    <span className="text-[9.5px] text-slate-500 font-sans font-medium truncate">(sin iniciar)</span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5 shrink-0 px-2.5 border-x border-white/10">
                  <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <span className={`font-semibold ${displayMinutes > 0 ? 'text-slate-200' : 'text-slate-500'}`}>
                    {displayMinutes > 0 ? formatWorkdayHours(displayMinutes) : '0h 0m'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Zap className={`h-3.5 w-3.5 shrink-0 ${ratePerHour > 0 ? 'text-amber-400' : 'text-slate-500'}`} />
                  <span className={`font-black ${ratePerHour > 0 ? 'text-emerald-400' : 'text-slate-500'}`}>
                    ${ratePerHour > 0 ? ratePerHour.toFixed(2) : '0.00'}/h
                  </span>
                </div>
              </div>

              {/* Fila sutil de Viaje Extra / Suministros */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5 text-[10px]">
                {extraTrips.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowTripsReport((prev) => !prev);
                      setConfirmDeleteTripId(null);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 -ml-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-emerald-300 font-bold transition active:scale-95 cursor-pointer min-w-0 truncate"
                    title="Ver detalle y gestionar viajes extra del día"
                  >
                    <span className="truncate">
                      📦 {extraTrips.length} {extraTrips.length === 1 ? 'viaje extra' : 'viajes extra'} (+{Number(currentWorkday.extra_miles || 0).toFixed(1)} mi)
                    </span>
                    {showTripsReport ? (
                      <ChevronUp className="h-3 w-3 shrink-0 text-emerald-400" />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0 text-emerald-400" />
                    )}
                  </button>
                ) : (
                  <span className="text-slate-400 truncate">
                    ¿Viaje a bodega, gasolinera o tienda?
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowExtraTripModal(true)}
                  className="px-2 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-400/30 font-bold transition active:scale-95 cursor-pointer shrink-0 inline-flex items-center gap-1"
                  title="Añadir viaje de logística, material o combustible"
                >
                  <Plus className="h-3 w-3" />
                  <span>Añadir Viaje</span>
                </button>
              </div>

              {/* Reporte Desplegable de Viajes Extra del Día (Inspección y Eliminación) */}
              {showTripsReport && extraTrips.length > 0 && (
                <div className="pt-1.5 border-t border-white/10 space-y-1.5 max-h-36 overflow-y-auto sleek-scroll animate-fade-in">
                  {extraTrips.map((trip, idx) => {
                    const tripKey = trip.id ? String(trip.id) : `idx_${idx}`;
                    const isConfirming = confirmDeleteTripId === tripKey;
                    const isDeleting = deletingTripId === tripKey;
                    const isRoundTrip = trip.trip_type !== 'one_way';
                    return (
                      <div
                        key={tripKey}
                        className="p-2 rounded-xl bg-[#131c29] border border-white/10 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <MapPin className="h-3 w-3 text-cyan-400 shrink-0" />
                            <span className="text-[11px] font-bold text-white truncate">
                              {trip.destination || 'Viaje de logística'}
                            </span>
                            <span className="text-[8.5px] font-mono font-bold px-1.5 py-0.2 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 shrink-0">
                              {isRoundTrip ? '2x' : '1x'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[9.5px] text-slate-400 mt-0.5 pl-4 min-w-0">
                            <span className="truncate">{trip.reason || 'Logística / material'}</span>
                            {trip.time && (
                              <>
                                <span>•</span>
                                <span className="font-mono shrink-0">{trip.time}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-[11px] font-black font-mono text-emerald-400">
                            +{Number(trip.miles || 0).toFixed(1)} mi
                          </span>

                          {isConfirming ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => handleDeleteExtraTrip(tripKey)}
                                className="px-1.5 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[9.5px] font-black transition cursor-pointer disabled:opacity-50"
                              >
                                {isDeleting ? '...' : 'Sí'}
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteTripId(null)}
                                className="px-1.5 py-0.5 rounded-md bg-white/10 hover:bg-white/15 text-slate-300 text-[9.5px] font-bold transition cursor-pointer"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTripId(tripKey)}
                              className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-500/15 rounded-lg transition active:scale-90 cursor-pointer"
                              title="Eliminar viaje extra"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3. Filtros Segmentados 4 Columnas: Todos, Realizados, Pendientes, Cancelados (Estilo Cockpit) */}
        <div className="px-3 sm:px-4 py-2 border-b border-white/10 bg-[#0f1722]/95 shrink-0">
          <div className="grid grid-cols-4 gap-1 bg-[#131b26] p-1 rounded-2xl border border-white/10 text-[10px] font-bold text-center shadow-md">
            {/* 1. Todos */}
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                filter === 'all'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
              title="Ver todos los trabajos"
            >
              Todos ({orders.length})
            </button>

            {/* 2. Realizados */}
            <button
              type="button"
              onClick={() => setFilter('completed')}
              className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                filter === 'completed'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
              title="Ver trabajos realizados"
            >
              <span className="sm:hidden">Realiz. ({completedOrders.length})</span>
              <span className="hidden sm:inline">Realizados ({completedOrders.length})</span>
            </button>

            {/* 3. Pendientes */}
            <button
              type="button"
              onClick={() => setFilter('pending')}
              className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                filter === 'pending'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
              title="Ver trabajos pendientes"
            >
              <span className="sm:hidden">Pend. ({pendingOrders.length})</span>
              <span className="hidden sm:inline">Pendientes ({pendingOrders.length})</span>
            </button>

            {/* 4. Cancelados */}
            <button
              type="button"
              onClick={() => setFilter('cancelled')}
              className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                filter === 'cancelled'
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
              title="Ver trabajos cancelados"
            >
              <span className="sm:hidden">Canc. ({cancelledOrders.length})</span>
              <span className="hidden sm:inline">Cancelados ({cancelledOrders.length})</span>
            </button>
          </div>
        </div>

        {/* 4. Lista de Trabajos y Tarifas */}
        <div className="p-2.5 sm:p-3 space-y-2 overflow-y-auto flex-1 min-h-0 bg-[#0e1622] sleek-scroll">
          {orders.length === 0 ? (
            <div className="my-2">
              <EmptyStateCard
                icon={Clock}
                iconColor="cyan"
                title="Sin trabajos en esta fecha"
                description={
                  activeDate === getLocalDateStr()
                    ? 'No tienes trabajos registrados para hoy aún. Escanea tu hoja de despacho o añade el primer trabajo.'
                    : `No hay órdenes registradas para el día ${formatDateFriendly(activeDate)}.`
                }
              />
            </div>
          ) : displayedOrders.length === 0 ? (
            <div className="bg-[#131b26] border border-white/10 rounded-2xl p-6 text-center space-y-2 select-none shadow-md my-4">
              <p className="text-xs font-bold text-slate-300">
                No se encontraron trabajos con el filtro "{filter === 'completed' ? 'Realizados' : filter === 'cancelled' ? 'Cancelados' : filter === 'pending' ? 'Pendientes' : 'Todos'}"
              </p>
              <p className="text-[11px] text-slate-500">
                Prueba seleccionando otro estado para ver las órdenes del día.
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-1 px-3 py-1 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/30 rounded-xl text-[11px] font-bold transition cursor-pointer"
              >
                Ver todos los trabajos ({orders.length})
              </button>
            </div>
          ) : (
            displayedOrders.map((ord, idx) => {
              const isCompleted = ord.status === 'Completado';
              const isCancelled = ord.status === 'No Realizado' || ord.status === 'Cancelado';
              const isPending = !isCompleted && !isCancelled;
              const parsedRate = parseFloat(ord.rate_calculated);
              const rate = isNaN(parsedRate) ? 100 : parsedRate;
              const bore = getBoreInfo(ord.bore_type);
              const isShared = Boolean(ord.whatsapp_shared || ord.whatsapp_shared_at || localSharedMap[ord.id]);

              return (
                <div
                  key={ord.id || idx}
                  className={`bg-[#131b26] border rounded-2xl p-2.5 sm:p-3 transition select-none flex flex-col gap-1.5 shadow-md ${
                    isCompleted
                      ? 'border-emerald-500/35 shadow-emerald-500/5'
                      : isCancelled
                      ? 'border-rose-500/35 shadow-rose-500/5'
                      : 'border-amber-500/35 shadow-amber-500/5'
                  }`}
                >
                  {/* Fila Superior: Parada + Dirección + Tarifa */}
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <div
                        className={`w-6 h-6 rounded-full font-black text-xs font-mono flex items-center justify-center shrink-0 mt-0.5 ${
                          isCompleted
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                            : isCancelled
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        }`}
                      >
                        {ord.route_order || idx + 1}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] font-mono leading-tight">
                          <span className="text-cyan-300 font-semibold">
                            #{ord.job_id}
                          </span>
                        </div>

                        <div className="text-xs font-bold text-white truncate mt-0.5">
                          {ord.address}
                        </div>
                        <div className="text-[10px] text-slate-400 font-medium">
                          {ord.city || 'Skokie'}
                        </div>
                      </div>
                    </div>

                    {/* Tarifa de la Orden y Estatus Unificado */}
                    <div className="text-right shrink-0">
                      <div
                        className={`text-sm sm:text-base font-black font-mono ${
                          isCompleted
                            ? 'text-emerald-400'
                            : isCancelled
                            ? 'text-rose-400 line-through'
                            : 'text-amber-400'
                        }`}
                      >
                        ${formatMoney(rate)}
                      </div>
                      <span
                        className={`text-[9px] font-bold uppercase block mt-0.5 ${
                          isCompleted
                            ? 'text-emerald-400'
                            : isCancelled
                            ? 'text-rose-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {ord.status}
                      </span>
                    </div>
                  </div>

                  {/* Fila Inferior: Desglose de Metraje, Cable, Bore y Acciones */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5 text-[10px] font-mono flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap text-slate-300">
                      <span>{ord.drop_footage || 0} ft</span>
                      <span>•</span>
                      <span className={ord.cable_type === 'EPON' ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                        {formatCableType(ord.cable_type)}
                      </span>
                      {bore && (
                        <>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1 text-[9px] font-medium text-slate-200">
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${bore.dotColor}`} />
                            <span>{bore.label}</span>
                          </span>
                        </>
                      )}
                    </div>

                    {/* Botones de acción */}
                    <div className="flex items-center gap-1.5 ml-auto">
                      {isCompleted && (
                        <>
                          {isShared ? (
                            <span className="inline-flex items-center justify-center gap-1 text-[9px] text-emerald-400 font-bold bg-emerald-500/10 px-2 py-0.5 rounded-lg border border-emerald-500/25 min-w-[76px]">
                              <CheckCheck className="h-3 w-3 shrink-0" />
                              <span>Reportado</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (onOpenShareModal) onOpenShareModal(ord);
                              }}
                              className="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-400/40 text-[9px] font-bold transition active:scale-95 cursor-pointer min-w-[76px]"
                              title="Compartir reporte por WhatsApp"
                            >
                              <Share2 className="h-3 w-3 shrink-0" />
                              <span>Reportar</span>
                            </button>
                          )}
                        </>
                      )}

                      {onOpenPhotos && (
                        <button
                          type="button"
                          onClick={() => onOpenPhotos(ord)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 text-[9px] font-bold transition active:scale-95 cursor-pointer border border-white/10"
                          title="Ver o tomar fotos de evidencia"
                        >
                          <Camera className="h-3 w-3" />
                          <span>Evidencias</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 5. Footer */}
        <div className="px-4 py-2.5 border-t border-white/10 bg-[#131d2a] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-slate-400 font-medium">Total Realizado:</span>
            <span className="text-sm font-black font-mono text-emerald-400">
              ${formatMoney(completedEarnings)}
            </span>
          </div>

          {(orders.length > 0 || isInProgress || isCompleted || extraTrips.length > 0) && (
            <button
              type="button"
              onClick={() => setShowClearDayConfirm(true)}
              className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/25 text-xs font-semibold transition active:scale-95 cursor-pointer inline-flex items-center gap-1.5"
              title="Reiniciar jornada o vaciar los registros de este día"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Limpiar día</span>
            </button>
          )}
        </div>
      </div>

      {/* MICRO-CONFIRMACIÓN: LIMPIAR DÍA (Solo jornada vs Todo el día) */}
      {showClearDayConfirm && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in"
          onClick={() => !clearingDayMode && setShowClearDayConfirm(false)}
        >
          <div
            className="bg-[#101724] border border-rose-500/35 rounded-3xl w-full max-w-xs p-5 shadow-2xl text-white space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                  <Trash2 className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h4 className="text-sm font-black text-white">Limpiar este día</h4>
                  <p className="text-[10.5px] text-slate-400">{formatDateFriendly(activeDate)}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={Boolean(clearingDayMode)}
                onClick={() => setShowClearDayConfirm(false)}
                className="w-7 h-7 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="text-[11.5px] text-slate-300 leading-relaxed">
              Elige qué deseas limpiar únicamente del <span className="text-white font-semibold">{formatDateFriendly(activeDate)}</span> (tus demás días no se tocarán):
            </p>

            <div className="space-y-2">
              {(isInProgress || isCompleted || extraTrips.length > 0) && (
                <button
                  type="button"
                  disabled={Boolean(clearingDayMode)}
                  onClick={async () => {
                    setClearingDayMode('workday');
                    try {
                      const ok = await deleteWorkday(activeDate);
                      if (ok) {
                        const emptyWd = { date: activeDate, status: 'none', legs: [], extra_trips: '[]', total_miles: 0 };
                        setInternalWorkday(emptyWd);
                        if (onWorkdayUpdated) onWorkdayUpdated(emptyWd);
                        setShowClearDayConfirm(false);
                      }
                    } finally {
                      setClearingDayMode(null);
                    }
                  }}
                  className="w-full p-2.5 rounded-2xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-left transition cursor-pointer disabled:opacity-50"
                >
                  <span className="block text-xs font-bold text-amber-300">
                    {clearingDayMode === 'workday' ? 'Reiniciando horas y millas...' : 'Solo reiniciar horas y millas'}
                  </span>
                  <span className="block text-[10px] text-slate-400 mt-0.5">
                    Limpia el reloj laboral, millas y tramos, pero conserva los {orders.length} trabajos.
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(clearingDayMode)}
                onClick={async () => {
                  setClearingDayMode('all');
                  try {
                    const res = await clearEntireDay(activeDate);
                    if (res) {
                      const emptyWd = { date: activeDate, status: 'none', legs: [], extra_trips: '[]', total_miles: 0 };
                      setInternalWorkday(emptyWd);
                      if (onWorkdayUpdated) onWorkdayUpdated(emptyWd);
                      if (onDayCleared) onDayCleared(activeDate);
                      setShowClearDayConfirm(false);
                      onClose();
                    }
                  } finally {
                    setClearingDayMode(null);
                  }
                }}
                className="w-full p-2.5 rounded-2xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-left transition cursor-pointer disabled:opacity-50"
              >
                <span className="block text-xs font-bold text-rose-300">
                  {clearingDayMode === 'all' ? 'Vaciando todo el día...' : 'Vaciar todo este día'}
                </span>
                <span className="block text-[10px] text-slate-400 mt-0.5">
                  Elimina {orders.length} {orders.length === 1 ? 'trabajo' : 'trabajos'}, sus fotos, horas y millas de esta fecha.
                </span>
              </button>
            </div>

            <button
              type="button"
              disabled={Boolean(clearingDayMode)}
              onClick={() => setShowClearDayConfirm(false)}
              className="w-full py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-bold transition cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* MODAL REUTILIZABLE: AÑADIR VIAJE EXTRA / LOGÍSTICA / MATERIAL */}
      <AddExtraTripModal
        isOpen={showExtraTripModal}
        onClose={() => setShowExtraTripModal(false)}
        activeDate={activeDate}
        existingTrips={extraTrips}
        originCoords={internalWorkday?.start_latitude ? { lat: internalWorkday.start_latitude, lng: internalWorkday.start_longitude } : null}
        onTripSaved={(updated) => {
          if (updated) {
            setInternalWorkday(updated);
            if (onWorkdayUpdated) onWorkdayUpdated(updated);
          }
        }}
        onWorkdayUpdated={(updated) => {
          if (updated) {
            setInternalWorkday(updated);
            if (onWorkdayUpdated) onWorkdayUpdated(updated);
          }
        }}
      />
    </div>
  );
}
