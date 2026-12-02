import React, { useEffect, useState } from 'react';
import { Car, X } from 'lucide-react';
import { reverseGeocodeCoords, detectOrderState } from '../utils/mapboxGeocode';

/**
 * Micro-confirmación de inicio de jornada fiscal (Control de millas y horas IRS).
 * Se muestra al pulsar el botón de navegación GPS cuando el control fiscal está activo
 * en el día actual y la jornada aún no ha iniciado.
 */
export default function StartWorkdayPrompt({
  isOpen,
  pendingOrder,
  userLocation,
  onClose,
  onViewOnlyMap,
  onConfirmStart
}) {
  const [resolvedGps, setResolvedGps] = useState(null);
  const [resolvedAddress, setResolvedAddress] = useState(null);
  const [isLocating, setIsLocating] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setResolvedGps(null);
      setResolvedAddress(null);
      setIsLocating(false);
      return;
    }

    let cancelled = false;

    const resolveOrigin = async () => {
      setIsLocating(true);
      let coords = userLocation?.lat && userLocation?.lng
        ? { lat: Number(userLocation.lat), lng: Number(userLocation.lng) }
        : null;

      if (!coords && typeof navigator !== 'undefined' && navigator.geolocation) {
        coords = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 }
          );
        });
      }

      if (cancelled) return;
      setResolvedGps(coords);

      if (coords?.lat && coords?.lng) {
        const addr = await reverseGeocodeCoords(coords.lat, coords.lng);
        if (!cancelled) {
          setResolvedAddress(addr || null);
        }
      } else if (!cancelled) {
        setResolvedAddress(null);
      }

      if (!cancelled) {
        setIsLocating(false);
      }
    };

    resolveOrigin();
    return () => {
      cancelled = true;
    };
  }, [isOpen, userLocation?.lat, userLocation?.lng]);

  if (!isOpen) return null;

  const originLabel = isLocating && !resolvedAddress
    ? 'Detectando ubicación GPS...'
    : resolvedAddress
      ? resolvedAddress
      : resolvedGps?.lat
        ? 'Ubicación GPS en vivo'
        : 'Sin señal GPS (se pedirá al cerrar)';

  const destinationLabel = (() => {
    if (!pendingOrder) return 'Parada seleccionada';
    const addr = String(pendingOrder.address || '').trim();
    const city = String(pendingOrder.city || '').trim();
    const zip = String(pendingOrder.zip_code || '').trim();
    const state = detectOrderState(addr, city, zip);
    const stateZip = [state, zip].filter(Boolean).join(' ');
    const addrUpper = addr.toUpperCase();
    const parts = [addr];
    if (city && !addrUpper.includes(city.toUpperCase())) parts.push(city);
    if (stateZip && !addrUpper.includes(zip || state)) parts.push(stateZip);
    return parts.filter(Boolean).join(', ') || 'Parada seleccionada';
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in select-none"
      onClick={onClose}
    >
      <div
        className="bg-[#101724] border border-cyan-500/35 rounded-3xl w-full max-w-sm p-5 shadow-2xl text-white space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 shrink-0 shadow-lg shadow-cyan-500/25">
              <Car className="h-5 w-5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-black text-white truncate">¿Iniciar jornada de trabajo?</h3>
              <p className="text-[11px] text-cyan-300/80 truncate">Control fiscal de millas y horas (IRS)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 flex items-center justify-center transition active:scale-90 cursor-pointer shrink-0 -mr-1 -mt-1"
            title="Cerrar"
          >
            <X className="h-4 w-4 stroke-[2.5]" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Registraremos tu hora de salida y tu ubicación actual como <span className="text-cyan-300 font-semibold">Punto A</span> para calcular automáticamente las millas de regreso al terminar el día.
        </p>

        <div className="p-3 rounded-2xl bg-slate-900/90 border border-white/10 space-y-2 text-xs font-mono">
          <div className="flex items-center justify-between gap-3 text-slate-400">
            <span className="shrink-0">Hora de salida:</span>
            <span className="text-cyan-300 font-bold text-right">
              {new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}
            </span>
          </div>
          <div className="flex items-start justify-between gap-3 text-slate-400">
            <span className="shrink-0">Origen:</span>
            <span
              className={`text-right leading-snug break-words flex-1 ${
                isLocating && !resolvedAddress
                  ? 'text-cyan-300/80 animate-pulse'
                  : resolvedGps?.lat
                    ? 'text-slate-200'
                    : 'text-amber-300/90'
              }`}
              title={originLabel}
            >
              {originLabel}
            </span>
          </div>
          <div className="flex items-start justify-between gap-3 text-slate-400">
            <span className="shrink-0">Destino:</span>
            <span
              className="text-emerald-400 font-bold text-right leading-snug break-words flex-1"
              title={destinationLabel}
            >
              {destinationLabel}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={onViewOnlyMap}
            className="py-2.5 px-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white font-bold text-xs transition active:scale-95 cursor-pointer text-center"
          >
            Solo ver en mapa
          </button>
          <button
            type="button"
            onClick={() => onConfirmStart?.({ gps: resolvedGps, address: resolvedAddress })}
            className="py-2.5 px-3 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-black text-xs transition active:scale-95 shadow-lg shadow-cyan-500/25 cursor-pointer text-center"
          >
            🚀 Iniciar Jornada
          </button>
        </div>
      </div>
    </div>
  );
}
