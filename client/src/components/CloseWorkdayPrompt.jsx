import React, { useState, useEffect, useRef } from 'react';
import { X, Flag, Home, MapPin, Loader2, Clock, Navigation } from 'lucide-react';
import { searchAddressSuggestions, geocodeAddressWithMapbox, MAPBOX_TOKEN } from '../utils/mapboxGeocode';
import { getEstimatedDrivingMiles } from '../utils/routeOptimizer';

/**
 * Calcula millas y minutos de manejo entre dos puntos (Mapbox Directions con respaldo estimado).
 */
async function fetchLegMiles(from, to) {
  if (!from?.lat || !from?.lng || !to?.lat || !to?.lng) return null;
  if (MAPBOX_TOKEN) {
    try {
      const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false&access_token=${MAPBOX_TOKEN}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data.routes && data.routes[0]) {
          return {
            miles: Number((data.routes[0].distance * 0.000621371).toFixed(1)),
            minutes: Math.round(data.routes[0].duration / 60),
            estimated: false
          };
        }
      }
    } catch (_) {}
  }
  const est = Number((getEstimatedDrivingMiles(from.lat, from.lng, to.lat, to.lng) || 0).toFixed(1));
  return { miles: est, minutes: Math.round(est * 2.2), estimated: true };
}

function formatLeg(leg) {
  if (!leg) return '';
  const h = Math.floor((leg.minutes || 0) / 60);
  const m = (leg.minutes || 0) % 60;
  const time = h > 0 ? `${h} h ${m} min` : `${m} min`;
  return `${leg.estimated ? '≈ ' : ''}${leg.miles.toFixed(1)} mi • ${time}`;
}

const RECENT_KEY = 'xfinity_close_destinations_v1';

function loadRecentDestinations() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((d) => d && d.lat && d.lng && d.address).slice(0, 4) : [];
  } catch (_) {
    return [];
  }
}

export function saveRecentDestination(dest) {
  if (!dest || !dest.lat || !dest.lng || !dest.address) return;
  try {
    const current = loadRecentDestinations().filter(
      (d) => String(d.address).toUpperCase() !== String(dest.address).toUpperCase()
    );
    const next = [{ address: dest.address, lat: dest.lat, lng: dest.lng }, ...current].slice(0, 4);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch (_) {}
}

/**
 * Ventana de cierre de jornada (gemela de la de "Iniciar jornada").
 * Pregunta a dónde se dirige el técnico al terminar: Punto A u otra dirección (hotel / otra parada).
 */
export default function CloseWorkdayPrompt({
  isOpen,
  onLater,
  onConfirm,
  isClosing = false,
  dateLabel = '',
  isPastDate = false,
  startTime = '',
  startAddress = '',
  lastStopAddress = '',
  pendingCount = 0,
  proximity = null,
  fromCoords = null,
  pointACoords = null
}) {
  const [mode, setMode] = useState('pointA'); // 'pointA' | 'custom'
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null); // { address, lat, lng }
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(null);
  const [recents, setRecents] = useState([]);
  const [legPointA, setLegPointA] = useState(null); // { miles, minutes, estimated }
  const [legCustom, setLegCustom] = useState(null);
  const [loadingPointA, setLoadingPointA] = useState(false);
  const [loadingCustom, setLoadingCustom] = useState(false);
  const debounceRef = useRef(null);
  const reqIdRef = useRef(0);
  const legReqIdRef = useRef(0);

  useEffect(() => {
    if (isOpen) {
      setMode(pointACoords ? 'pointA' : 'custom');
      setQuery('');
      setSelected(null);
      setSuggestions([]);
      setShowSuggestions(false);
      setSearching(false);
      setError(null);
      setRecents(loadRecentDestinations());
      setLegCustom(null);
    }
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [isOpen]);

  // Vista previa: millas desde la última parada hasta el Punto A (una sola consulta al abrir)
  useEffect(() => {
    if (!isOpen || !fromCoords || !pointACoords) {
      setLegPointA(null);
      return;
    }
    let cancelled = false;
    setLoadingPointA(true);
    fetchLegMiles(fromCoords, pointACoords).then((leg) => {
      if (!cancelled) setLegPointA(leg);
    }).finally(() => {
      if (!cancelled) setLoadingPointA(false);
    });
    return () => { cancelled = true; };
  }, [isOpen, fromCoords?.lat, fromCoords?.lng, pointACoords?.lat, pointACoords?.lng]);

  // Vista previa: millas hasta la otra dirección elegida
  useEffect(() => {
    if (!isOpen || !selected || !fromCoords) {
      setLegCustom(null);
      setLoadingCustom(false);
      return;
    }
    const reqId = ++legReqIdRef.current;
    setLoadingCustom(true);
    fetchLegMiles(fromCoords, { lat: selected.lat, lng: selected.lng }).then((leg) => {
      if (reqId === legReqIdRef.current) setLegCustom(leg);
    }).finally(() => {
      if (reqId === legReqIdRef.current) setLoadingCustom(false);
    });
  }, [isOpen, selected?.lat, selected?.lng, fromCoords?.lat, fromCoords?.lng]);

  if (!isOpen) return null;

  const handleQueryChange = (val) => {
    setQuery(val);
    setSelected(null);
    setError(null);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!val || val.trim().length < 3) {
      setSuggestions([]);
      setShowSuggestions(false);
      setSearching(false);
      return;
    }
    setSearching(true);
    const reqId = ++reqIdRef.current;
    debounceRef.current = setTimeout(async () => {
      try {
        const results = await searchAddressSuggestions(val, { includePoi: true, proximity });
        if (reqId === reqIdRef.current) {
          const list = results || [];
          setSuggestions(list);
          setShowSuggestions(list.length > 0);
        }
      } catch (_) {
        if (reqId === reqIdRef.current) {
          setSuggestions([]);
          setShowSuggestions(false);
        }
      } finally {
        if (reqId === reqIdRef.current) setSearching(false);
      }
    }, 300);
  };

  const pickSuggestion = (sug) => {
    const label = [sug.poiName, sug.fullAddress].filter(Boolean).join(' · ') || sug.streetAddress;
    setSelected({ address: label, lat: sug.latitude, lng: sug.longitude });
    setQuery(label);
    setSuggestions([]);
    setShowSuggestions(false);
    setError(null);
  };

  const pickRecent = (rec) => {
    setSelected({ address: rec.address, lat: rec.lat, lng: rec.lng });
    setQuery(rec.address);
    setSuggestions([]);
    setShowSuggestions(false);
    setError(null);
  };

  const handleConfirm = async () => {
    if (isClosing) return;
    if (mode === 'pointA') {
      onConfirm({ type: 'pointA', precomputed: legPointA && !legPointA.estimated ? legPointA : null });
      return;
    }
    let dest = selected;
    if (!dest && query.trim().length >= 3) {
      try {
        const geo = await geocodeAddressWithMapbox(query.trim());
        if (geo?.latitude && geo?.longitude && !geo.isApproximate) {
          dest = { address: geo.displayName || query.trim(), lat: geo.latitude, lng: geo.longitude };
        }
      } catch (_) {}
    }
    if (!dest) {
      setError('No se pudo ubicar esa dirección con exactitud. Elige una sugerencia de la lista.');
      return;
    }
    saveRecentDestination(dest);
    const sameAsPreview = selected && dest.lat === selected.lat && dest.lng === selected.lng;
    onConfirm({
      type: 'custom',
      address: dest.address,
      lat: dest.lat,
      lng: dest.lng,
      precomputed: sameAsPreview && legCustom && !legCustom.estimated ? legCustom : null
    });
  };

  const canConfirm = (mode === 'pointA' && Boolean(pointACoords)) || (mode === 'custom' && (Boolean(selected) || query.trim().length >= 3));
  const activeLeg = mode === 'pointA' ? legPointA : legCustom;
  const activeLegLoading = mode === 'pointA' ? loadingPointA : loadingCustom;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in select-none overflow-y-auto"
      onClick={() => !isClosing && onLater()}
    >
      <div
        className="bg-[#101724] border border-emerald-500/35 rounded-3xl w-full max-w-sm p-5 shadow-2xl text-white space-y-3.5 my-auto relative"
        onClick={(e) => {
          e.stopPropagation();
          setShowSuggestions(false);
        }}
      >
        {/* Encabezado */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-600 flex items-center justify-center text-slate-950 shrink-0 shadow-lg shadow-emerald-500/25">
              <Flag className="h-5 w-5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-black text-white truncate">¿Cerrar jornada?</h3>
              <p className="text-[11px] text-emerald-300/80 truncate">
                {isPastDate ? `Jornada pendiente del ${dateLabel}` : '¿A dónde te diriges al terminar?'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLater}
            disabled={isClosing}
            className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 flex items-center justify-center transition active:scale-90 cursor-pointer shrink-0 -mr-1 -mt-1"
            title="Más tarde"
          >
            <X className="h-4 w-4 stroke-[2.5]" />
          </button>
        </div>

        {/* Resumen */}
        <div className="p-3 rounded-2xl bg-slate-900/90 border border-white/10 space-y-1.5 text-xs font-mono">
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span className="flex items-center gap-1"><Clock className="h-3 w-3" />Salida:</span>
            <span className="text-cyan-300 font-bold">{startTime || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span>Última parada:</span>
            <span className="text-slate-200 truncate max-w-[190px]">{lastStopAddress || 'Sin paradas visitadas'}</span>
          </div>
          {pendingCount > 0 && (
            <div className="text-[10.5px] text-amber-300 font-sans font-semibold pt-0.5">
              ⚠️ Aún quedan {pendingCount} {pendingCount === 1 ? 'trabajo pendiente' : 'trabajos pendientes'}. No se sumarán a las millas.
            </div>
          )}
        </div>

        {/* Opciones */}
        <div className="space-y-2">
          <button
            type="button"
            disabled={!pointACoords}
            onClick={() => { setMode('pointA'); setError(null); }}
            className={`w-full p-3 rounded-2xl border text-left flex items-center gap-3 transition active:scale-[0.99] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              mode === 'pointA'
                ? 'bg-cyan-500/15 border-cyan-400/60 shadow-sm'
                : 'bg-[#141d2a] border-white/10 hover:border-cyan-500/35'
            }`}
          >
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${mode === 'pointA' ? 'bg-cyan-500 text-slate-950' : 'bg-white/5 text-cyan-300'}`}>
              <Home className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-bold text-white">Regreso al Punto A</span>
              <span className="block text-[10.5px] text-slate-400 truncate">
                {pointACoords ? (startAddress || 'Lugar de donde saliste hoy') : 'Sin GPS al iniciar: usa "Otra dirección"'}
              </span>
            </div>
            <span className="shrink-0 text-right text-[10.5px] font-mono font-bold text-cyan-300">
              {loadingPointA ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400 inline" />
              ) : legPointA ? (
                <>
                  <span className="block">+{legPointA.miles.toFixed(1)} mi</span>
                  <span className="block text-[9.5px] font-normal text-slate-400">{formatLeg(legPointA).split(' • ')[1]}</span>
                </>
              ) : null}
            </span>
          </button>

          <button
            type="button"
            onClick={() => { setMode('custom'); setError(null); }}
            className={`w-full p-3 rounded-2xl border text-left flex items-center gap-3 transition active:scale-[0.99] cursor-pointer ${
              mode === 'custom'
                ? 'bg-emerald-500/15 border-emerald-400/60 shadow-sm'
                : 'bg-[#141d2a] border-white/10 hover:border-emerald-500/35'
            }`}
          >
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${mode === 'custom' ? 'bg-emerald-500 text-slate-950' : 'bg-white/5 text-emerald-300'}`}>
              <MapPin className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <span className="block text-[12.5px] font-bold text-white">Otra dirección</span>
              <span className="block text-[10.5px] text-slate-400 truncate">{selected ? selected.address : 'Hotel, casa u otra parada'}</span>
            </div>
            <span className="shrink-0 text-right text-[10.5px] font-mono font-bold text-emerald-300">
              {loadingCustom ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400 inline" />
              ) : legCustom ? (
                <>
                  <span className="block">+{legCustom.miles.toFixed(1)} mi</span>
                  <span className="block text-[9.5px] font-normal text-slate-400">{formatLeg(legCustom).split(' • ')[1]}</span>
                </>
              ) : null}
            </span>
          </button>

          {mode === 'custom' && (
            <div className="space-y-2 animate-fade-in">
              {recents.length > 0 && !selected && (
                <div className="flex flex-wrap gap-1.5">
                  {recents.map((rec) => (
                    <button
                      key={rec.address}
                      type="button"
                      onClick={() => pickRecent(rec)}
                      className="px-2.5 py-1 rounded-xl bg-[#16202c] border border-white/10 hover:border-emerald-400/50 text-[10.5px] text-slate-200 max-w-full truncate cursor-pointer"
                      title={rec.address}
                    >
                      🕘 {rec.address.split(',')[0]}
                    </button>
                  ))}
                </div>
              )}

              <div className="relative z-30" onClick={(e) => e.stopPropagation()}>
                <Navigation className="h-3.5 w-3.5 text-emerald-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => handleQueryChange(e.target.value)}
                  onFocus={() => { if (suggestions.length > 0) setShowSuggestions(true); }}
                  placeholder="Escribe la dirección del hotel o lugar..."
                  className="w-full h-10 pl-8 pr-8 text-xs bg-[#0d141e] border border-emerald-500/30 focus:border-emerald-400 rounded-xl text-white placeholder-slate-500 focus:outline-none"
                />
                {searching && (
                  <Loader2 className="h-3.5 w-3.5 text-emerald-400 absolute right-3 top-1/2 -translate-y-1/2 animate-spin" />
                )}

                {/* Dropdown sobrepuesto de sugerencias (sin expandir el modal) */}
                {showSuggestions && suggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-[#192433] border border-emerald-500/40 rounded-xl shadow-2xl z-40 overflow-hidden divide-y divide-white/5 animate-fade-in max-h-48 overflow-y-auto sleek-scroll">
                    <div className="p-1 bg-emerald-950/40 text-[9.5px] font-bold text-emerald-400 uppercase tracking-wider px-2.5">
                      Direcciones encontradas:
                    </div>
                    {suggestions.map((sug) => (
                      <button
                        key={sug.id}
                        type="button"
                        onClick={() => pickSuggestion(sug)}
                        className="w-full text-left p-2 hover:bg-emerald-500/15 flex items-start gap-2 transition cursor-pointer"
                      >
                        <MapPin className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <span className="block text-xs font-bold text-white leading-tight truncate">
                            {sug.poiName || sug.streetAddress}
                          </span>
                          <span className="block text-[10px] text-slate-400 truncate">
                            {sug.fullAddress}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selected && (
                <div className="text-[10.5px] text-emerald-300 font-semibold">
                  {loadingCustom
                    ? 'Calculando millas con Mapbox...'
                    : legCustom
                      ? `✓ Desde la última parada hasta aquí: ${formatLeg(legCustom)}`
                      : '✓ Se calcularán las millas desde la última parada hasta esta dirección.'}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Resumen de millas que se sumarán */}
        {(activeLeg || activeLegLoading) && (
          <div className={`p-2.5 rounded-xl border text-[11px] font-semibold flex items-center justify-between gap-2 ${
            mode === 'pointA' ? 'bg-cyan-950/40 border-cyan-500/30 text-cyan-200' : 'bg-emerald-950/40 border-emerald-500/30 text-emerald-200'
          }`}>
            <span>Millas finales que se sumarán:</span>
            <span className="font-mono font-black text-[12px]">
              {activeLegLoading ? '...' : `+${activeLeg.miles.toFixed(1)} mi`}
            </span>
          </div>
        )}
        {activeLeg?.estimated && !activeLegLoading && (
          <p className="text-[9.5px] text-amber-300/90 -mt-2">
            Mapbox no respondió: es una estimación. Al cerrar se volverá a intentar con la ruta real.
          </p>
        )}

        {error && (
          <div className="text-[10.5px] text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded-xl px-3 py-2">
            {error}
          </div>
        )}

        {/* Botones */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            onClick={onLater}
            disabled={isClosing}
            className="py-2.5 px-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white font-bold text-xs transition active:scale-95 cursor-pointer text-center disabled:opacity-50"
          >
            Más tarde
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isClosing || !canConfirm}
            className="py-2.5 px-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-black text-xs transition active:scale-95 shadow-lg shadow-emerald-500/25 cursor-pointer text-center disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isClosing ? 'Cerrando...' : '🏁 Cerrar jornada'}
          </button>
        </div>
      </div>
    </div>
  );
}
