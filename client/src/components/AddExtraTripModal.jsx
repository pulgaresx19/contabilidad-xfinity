import React, { useState, useEffect } from 'react';
import { 
  X, Car, Plus, RotateCw, RotateCcw, MapPin, Check, Pencil, Trash2, Settings, Sparkles, Navigation, ChevronDown, ChevronUp, History
} from 'lucide-react';
import { addWorkdayTrip, getWorkday, deleteWorkdayTrip } from '../services/workdayService';
import { geocodeAddressWithMapbox, MAPBOX_TOKEN } from '../utils/mapboxGeocode';
import { getEstimatedDrivingMiles, DEFAULT_LNG_LAT } from '../utils/routeOptimizer';

const STORAGE_KEY = 'xfinity_saved_frequent_destinations_v1';

const DEFAULT_FREQUENT_DESTINATIONS = [
  { id: 'bodega', label: 'Bodega Xfinity', icon: '🏭', address: '', reason: 'Carga de bobinas y tubería Drop Bury' },
  { id: 'taller', label: 'Ferretería / Taller', icon: '🔧', address: '', reason: 'Mantenimiento y suministros' },
  { id: 'gasolinera', label: 'Gasolinera', icon: '⛽', address: '', reason: 'Combustible vehículo de trabajo' },
  { id: 'homedepot', label: 'Home Depot', icon: '🏬', address: '', reason: 'Compra de materiales y herramientas' }
];

function loadFrequentDestinations() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Orden prioritario solicitado: 1. Bodega Xfinity, 2. Ferretería/Taller, 3. Gasolinera, 4. Home Depot
        const orderPriority = { bodega: 1, taller: 2, gasolinera: 3, homedepot: 4 };
        return [...parsed].sort((a, b) => {
          const pA = orderPriority[a.id] ?? 99;
          const pB = orderPriority[b.id] ?? 99;
          return pA - pB;
        });
      }
    }
  } catch (_) {}
  return DEFAULT_FREQUENT_DESTINATIONS;
}

function saveFrequentDestinations(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch (_) {}
}

export default function AddExtraTripModal({
  isOpen,
  onClose,
  activeDate,
  initialDestination = '',
  initialReason = '',
  originCoords = null,
  existingTrips = null,
  onTripSaved,
  onWorkdayUpdated
}) {
  const [frequentPlaces, setFrequentPlaces] = useState(() => loadFrequentDestinations());
  const [selectedPlaceId, setSelectedPlaceId] = useState(null);
  const [isEditingPlaces, setIsEditingPlaces] = useState(false);
  const [editingPlace, setEditingPlace] = useState(null); // { id, label, icon, address, reason }

  const [tripDest, setTripDest] = useState(initialDestination || '');
  const [tripType, setTripType] = useState('round_trip'); // 'round_trip' | 'one_way'
  const [tripReason, setTripReason] = useState(initialReason || '');
  const [tripMiles, setTripMiles] = useState('');
  const [isCalculatingMiles, setIsCalculatingMiles] = useState(false);
  const [isSavingTrip, setIsSavingTrip] = useState(false);
  const [saveAddressFeedback, setSaveAddressFeedback] = useState(null);

  // Historial de viajes extra del día (para inspeccionar y eliminar errores)
  const [dayTrips, setDayTrips] = useState([]);
  const [showDayHistory, setShowDayHistory] = useState(false);
  const [confirmDeleteTripId, setConfirmDeleteTripId] = useState(null);
  const [deletingTripId, setDeletingTripId] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setTripDest('');
      setTripReason(initialReason || '');
      setTripMiles('');
      setSelectedPlaceId(null);
      setIsEditingPlaces(false);
      setEditingPlace(null);
      setSaveAddressFeedback(null);
      setShowDayHistory(false);
      setConfirmDeleteTripId(null);

      if (Array.isArray(existingTrips)) {
        setDayTrips(existingTrips);
      }
      if (activeDate) {
        getWorkday(activeDate).then((wd) => {
          if (!wd?.extra_trips) {
            setDayTrips([]);
            return;
          }
          try {
            const parsed = typeof wd.extra_trips === 'string' ? JSON.parse(wd.extra_trips) : wd.extra_trips;
            setDayTrips(Array.isArray(parsed) ? parsed : []);
          } catch (_) {
            setDayTrips([]);
          }
        });
      }

      if (initialDestination) {
        const found = frequentPlaces.find((p) => 
          p.id.toLowerCase() === initialDestination.toLowerCase() ||
          p.label.toLowerCase().includes(initialDestination.toLowerCase())
        );
        if (found) {
          setSelectedPlaceId(found.id);
          const savedAddr = (found.address || '').trim();
          setTripDest(savedAddr);
          setTripReason(initialReason || found.reason || '');
          if (savedAddr) {
            handleCalculateTripMiles(savedAddr, tripType);
          }
        } else {
          setTripDest(initialDestination);
        }
      }
    }
  }, [isOpen, initialDestination, initialReason, activeDate]);

  if (!isOpen) return null;

  const handleDeleteDayTrip = async (tripKey) => {
    setDeletingTripId(tripKey);
    try {
      const updated = await deleteWorkdayTrip({ date: activeDate, tripId: tripKey });
      if (updated) {
        let nextTrips = [];
        if (updated.extra_trips) {
          try {
            nextTrips = typeof updated.extra_trips === 'string' ? JSON.parse(updated.extra_trips) : updated.extra_trips;
          } catch (_) {
            nextTrips = [];
          }
        }
        setDayTrips(Array.isArray(nextTrips) ? nextTrips : []);
        if (onWorkdayUpdated) onWorkdayUpdated(updated);
      }
    } finally {
      setDeletingTripId(null);
      setConfirmDeleteTripId(null);
    }
  };

  const dayTripsTotalMiles = dayTrips.reduce((sum, t) => sum + (Number(t.miles) || 0), 0);

  // Seleccionar o deseleccionar un destino frecuente
  const handleSelectPlace = (place) => {
    if (selectedPlaceId === place.id) {
      setSelectedPlaceId(null);
      setTripDest('');
      setTripReason('');
      setTripMiles('');
      setSaveAddressFeedback(null);
      return;
    }

    setSelectedPlaceId(place.id);
    setSaveAddressFeedback(null);
    const savedAddress = (place.address || '').trim();
    setTripDest(savedAddress);
    setTripReason(place.reason || '');

    if (savedAddress) {
      handleCalculateTripMiles(savedAddress, tripType);
    } else {
      setTripMiles('');
    }
  };

  // Guardar dirección actual permanentemente para el lugar seleccionado
  const handleSaveCurrentAsPlaceAddress = () => {
    if (!selectedPlaceId || !tripDest.trim()) return;
    const updated = frequentPlaces.map((p) => {
      if (p.id === selectedPlaceId) {
        return { ...p, address: tripDest.trim(), reason: tripReason || p.reason };
      }
      return p;
    });
    setFrequentPlaces(updated);
    saveFrequentDestinations(updated);
    setSaveAddressFeedback('✓ Guardada permanentemente');
    setTimeout(() => setSaveAddressFeedback(null), 3000);
  };

  // Guardar edición o nuevo destino frecuente
  const handleSavePlaceDef = (placeDef) => {
    if (!placeDef.label.trim()) return;
    let updated;
    const exists = frequentPlaces.some((p) => p.id === placeDef.id);
    if (exists) {
      updated = frequentPlaces.map((p) => (p.id === placeDef.id ? placeDef : p));
    } else {
      updated = [...frequentPlaces, { ...placeDef, id: `custom_${Date.now()}` }];
    }
    setFrequentPlaces(updated);
    saveFrequentDestinations(updated);
    setEditingPlace(null);
  };

  // Eliminar destino frecuente
  const handleDeletePlace = (id) => {
    const updated = frequentPlaces.filter((p) => p.id !== id);
    setFrequentPlaces(updated);
    saveFrequentDestinations(updated);
    if (selectedPlaceId === id) setSelectedPlaceId(null);
  };

  // Restablecer a los 4 destinos predeterminados de fábrica
  const handleResetFrequentPlaces = () => {
    setFrequentPlaces(DEFAULT_FREQUENT_DESTINATIONS);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
    if (selectedPlaceId) setSelectedPlaceId(null);
  };

  // Cálculo de distancia mediante Mapbox
  const handleCalculateTripMiles = async (destToUse = tripDest, currentType = tripType) => {
    const target = (destToUse || tripDest).trim();
    if (!target) return;
    setIsCalculatingMiles(true);
    try {
      const geo = await geocodeAddressWithMapbox(target);
      const destCoords = geo?.latitude && geo?.longitude ? [geo.longitude, geo.latitude] : null;

      const originLat = originCoords?.lat || DEFAULT_LNG_LAT[1];
      const originLng = originCoords?.lng || DEFAULT_LNG_LAT[0];

      let milesOneWay = 0;
      if (destCoords && MAPBOX_TOKEN) {
        try {
          const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${originLng},${originLat};${destCoords[0]},${destCoords[1]}?overview=false&access_token=${MAPBOX_TOKEN}`;
          const res = await fetch(url);
          if (res.ok) {
            const data = await res.json();
            if (data.routes && data.routes[0]) {
              milesOneWay = Number((data.routes[0].distance * 0.000621371).toFixed(1));
            }
          }
        } catch (_) {}
      }

      if (milesOneWay === 0 && destCoords) {
        milesOneWay = Number((getEstimatedDrivingMiles(originLat, originLng, destCoords[1], destCoords[0]) || 0).toFixed(1));
      }

      if (milesOneWay === 0) {
        milesOneWay = 7.0; // Distancia estimada de referencia
      }

      const totalCalculated = currentType === 'round_trip' ? Number((milesOneWay * 2).toFixed(1)) : milesOneWay;
      setTripMiles(String(totalCalculated));
    } catch (err) {
      console.warn('Error calculando millas de viaje:', err);
    } finally {
      setIsCalculatingMiles(false);
    }
  };

  // Guardar viaje final
  const handleSaveTrip = async () => {
    const m = parseFloat(tripMiles);
    if (!m || m <= 0) return;
    setIsSavingTrip(true);
    try {
      const currentSelected = frequentPlaces.find((p) => p.id === selectedPlaceId);
      const destinationText = tripDest.trim() || currentSelected?.label || 'Viaje de logística / material';
      const reasonText = tripReason.trim() || currentSelected?.reason || 'Viaje de logística / material';
      const updatedWorkday = await addWorkdayTrip({
        date: activeDate,
        destination: destinationText,
        miles: m,
        tripType,
        reason: reasonText
      });

      if (onTripSaved) {
        let savedTripId = null;
        try {
          const parsedTrips = typeof updatedWorkday?.extra_trips === 'string'
            ? JSON.parse(updatedWorkday.extra_trips)
            : updatedWorkday?.extra_trips;
          if (Array.isArray(parsedTrips) && parsedTrips.length > 0) {
            savedTripId = parsedTrips[parsedTrips.length - 1]?.id || null;
          }
        } catch (_) {}

        onTripSaved(updatedWorkday, {
          id: savedTripId,
          date: activeDate,
          destination: destinationText,
          miles: m,
          tripType,
          reason: reasonText
        });
      }
      onClose();
    } catch (err) {
      console.error('Error guardando viaje extra:', err);
    } finally {
      setIsSavingTrip(false);
    }
  };

  const selectedPlace = frequentPlaces.find((p) => p.id === selectedPlaceId);
  const canSaveCurrentAddressAsPermanent = Boolean(
    selectedPlace &&
    tripDest.trim().length > 0 &&
    tripDest.trim() !== (selectedPlace.address || '').trim()
  );

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in select-none"
      onClick={onClose}
    >
      <div 
        className="bg-[#101724] border border-cyan-500/35 rounded-3xl w-full max-w-sm sm:max-w-md p-4 sm:p-5 shadow-2xl text-white space-y-3.5 max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 shrink-0 shadow-md">
              <Car className="h-4.5 w-4.5 stroke-[2.5]" />
            </div>
            <div>
              <h3 className="text-sm font-black text-white">Viaje Extra / Logística</h3>
              <p className="text-[10px] text-cyan-300/80">Cálculo de millas para deducción IRS</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Destinos Frecuentes con Personalización */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[10.5px] font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
              <span>Destinos Frecuentes</span>
            </label>
            <button
              type="button"
              onClick={() => setIsEditingPlaces(!isEditingPlaces)}
              className="text-[10px] text-cyan-400 hover:text-cyan-300 font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <Settings className="h-3 w-3" />
              <span>{isEditingPlaces ? 'Cerrar Edición' : 'Editar Lugares'}</span>
            </button>
          </div>

          {/* Grid de Destinos Frecuentes */}
          <div className="grid grid-cols-2 gap-1.5">
            {frequentPlaces.map((place) => {
              const isSelected = selectedPlaceId === place.id;
              const hasCustomAddress = Boolean(place.address && place.address.trim());
              return (
                <div
                  key={place.id}
                  onClick={() => !isEditingPlaces && handleSelectPlace(place)}
                  className={`p-2 rounded-xl text-left border text-[10.5px] font-bold transition flex items-center justify-between gap-1.5 ${
                    isSelected
                      ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 shadow-sm'
                      : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white hover:border-white/20'
                  } ${!isEditingPlaces ? 'cursor-pointer active:scale-95' : ''}`}
                >
                  <div className="min-w-0 flex-1 truncate">
                    <span className="truncate block font-semibold">
                      {place.icon} {place.label}
                    </span>
                    <span className={`text-[9px] block truncate font-mono mt-0.5 ${hasCustomAddress ? 'text-slate-300' : 'text-slate-400/80 italic'}`}>
                      {hasCustomAddress ? `📍 ${place.address}` : '(Sin dirección guardada)'}
                    </span>
                  </div>

                  {isEditingPlaces && (
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setEditingPlace(place)}
                        className="w-5 h-5 rounded bg-white/10 hover:bg-white/20 text-slate-300 flex items-center justify-center cursor-pointer"
                        title="Editar nombre y dirección fija"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </button>
                      {frequentPlaces.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeletePlace(place.id)}
                          className="w-5 h-5 rounded bg-rose-500/20 hover:bg-rose-500/40 text-rose-300 flex items-center justify-center cursor-pointer"
                          title="Eliminar este lugar"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Botones de acción si está en modo edición */}
          {isEditingPlaces && (
            <div className="flex items-center gap-2 mt-1.5">
              <button
                type="button"
                onClick={() => setEditingPlace({ id: '', label: '', icon: '📍', address: '', reason: 'Carga de material Drop Bury' })}
                className="flex-1 py-1.5 rounded-xl border border-dashed border-cyan-500/40 hover:border-cyan-400 bg-cyan-950/20 text-cyan-300 text-[10.5px] font-bold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>Añadir Lugar</span>
              </button>
              <button
                type="button"
                onClick={handleResetFrequentPlaces}
                className="px-3 py-1.5 rounded-xl border border-white/10 hover:border-amber-500/40 bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-amber-300 text-[10.5px] font-bold flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
                title="Restablece los 4 destinos predeterminados (Home Depot, Bodega, Gasolinera, Taller)"
              >
                <RotateCcw className="h-3 w-3 text-amber-400" />
                <span>Por Defecto</span>
              </button>
            </div>
          )}
        </div>

        {/* Modal interno para editar un lugar frecuente */}
        {editingPlace && (
          <div className="p-3 rounded-2xl bg-slate-950 border border-cyan-500/50 space-y-2 animate-fade-in text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-cyan-300">
                {editingPlace.id ? 'Editar Destino Frecuente' : 'Nuevo Destino Frecuente'}
              </span>
              <button
                type="button"
                onClick={() => setEditingPlace(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <div className="col-span-1">
                <label className="text-[9px] text-slate-400 block mb-0.5">Icono</label>
                <input
                  type="text"
                  value={editingPlace.icon || '📍'}
                  onChange={(e) => setEditingPlace({ ...editingPlace, icon: e.target.value })}
                  className="w-full bg-slate-900 border border-white/10 rounded-lg py-1 px-2 text-center text-xs"
                />
              </div>
              <div className="col-span-3">
                <label className="text-[9px] text-slate-400 block mb-0.5">Nombre (Ej: Home Depot Skokie)</label>
                <input
                  type="text"
                  value={editingPlace.label || ''}
                  onChange={(e) => setEditingPlace({ ...editingPlace, label: e.target.value })}
                  placeholder="Nombre del lugar..."
                  className="w-full bg-slate-900 border border-white/10 rounded-lg py-1 px-2 text-xs text-white"
                />
              </div>
            </div>
            <div>
              <label className="text-[9px] text-slate-400 block mb-0.5">Dirección Exacta (Para Mapbox)</label>
              <input
                type="text"
                value={editingPlace.address || ''}
                onChange={(e) => setEditingPlace({ ...editingPlace, address: e.target.value })}
                placeholder="Ej: 3600 W Touhy Ave, Skokie, IL 60076..."
                className="w-full bg-slate-900 border border-white/10 rounded-lg py-1 px-2 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setEditingPlace(null)}
                className="px-2.5 py-1 rounded-lg bg-white/5 text-slate-400 text-[10px] font-bold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!editingPlace.label?.trim()}
                onClick={() => handleSavePlaceDef(editingPlace)}
                className="px-3 py-1 rounded-lg bg-cyan-500 text-slate-950 font-black text-[10px] shadow-sm disabled:opacity-40"
              >
                Guardar Destino
              </button>
            </div>
          </div>
        )}

        {/* Dirección de Destino */}
        <div className="space-y-1">
          <label className="text-[10.5px] font-bold text-slate-300 uppercase tracking-wider">
            Dirección / Lugar
          </label>
          <div className="space-y-1">
            <div className="relative">
              <input
                type="text"
                value={tripDest}
                onChange={(e) => setTripDest(e.target.value)}
                placeholder={selectedPlace ? `Escribe la dirección exacta de ${selectedPlace.label}...` : 'Ej: 3600 W Touhy Ave, Skokie, IL...'}
                className="w-full bg-slate-900 border border-white/10 rounded-xl pl-3 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
              />
              {tripDest && (
                <button
                  type="button"
                  onClick={() => setTripDest('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white/5 hover:bg-white/15 text-slate-400 hover:text-white flex items-center justify-center transition active:scale-90 cursor-pointer"
                  title="Borrar dirección"
                >
                  <X className="h-3 w-3 stroke-[2.5]" />
                </button>
              )}
            </div>
            {canSaveCurrentAddressAsPermanent && (
              <button
                type="button"
                onClick={handleSaveCurrentAsPlaceAddress}
                className="w-full py-1 px-2 rounded-lg bg-cyan-950/40 hover:bg-cyan-900/50 border border-cyan-500/30 text-cyan-300 text-[10px] font-bold flex items-center justify-center gap-1 transition cursor-pointer"
              >
                <Check className="h-3 w-3" />
                <span>Guardar como dirección fija permanente de {selectedPlace.label}</span>
              </button>
            )}
            {saveAddressFeedback && (
              <span className="text-[10px] text-emerald-400 font-bold block text-center">
                {saveAddressFeedback}
              </span>
            )}
          </div>
        </div>

        {/* Fila Lineal Compacta: Millas a Registrar y Tipo de Trayecto */}
        <div className="p-2.5 rounded-2xl bg-slate-900/90 border border-white/10 space-y-1.5 shadow-xs">
          <div className="flex items-center justify-between text-[10px]">
            <span className="font-bold text-slate-300 uppercase tracking-wider">
              Millas a Registrar
            </span>
            <button
              type="button"
              disabled={isCalculatingMiles || !tripDest.trim()}
              onClick={() => handleCalculateTripMiles()}
              className="text-cyan-400 hover:text-cyan-300 font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title="Calcular distancia exacta mediante Mapbox"
            >
              <RotateCw className={`h-3 w-3 ${isCalculatingMiles ? 'animate-spin' : ''}`} />
              <span>{isCalculatingMiles ? 'Calculando Mapbox...' : 'Auto-calcular Mapbox'}</span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            {/* Input de Millas Compacto */}
            <div className="relative w-28 shrink-0">
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={tripMiles}
                onChange={(e) => setTripMiles(e.target.value)}
                placeholder="0.0"
                className="w-full bg-[#141d2a] border border-cyan-500/40 focus:border-cyan-400 rounded-xl py-1.5 pl-3 pr-8 text-sm font-black font-mono text-cyan-300 focus:outline-none text-left"
              />
              <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono font-bold text-slate-400 pointer-events-none">
                mi
              </span>
            </div>

            {/* Selector Lineal Compacto: Ida y Vuelta (2x) vs Solo Ida (1x) */}
            <div className="flex items-center bg-[#141d2a] p-0.5 rounded-xl border border-white/10 shrink-0 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => {
                  setTripType('round_trip');
                  if (tripDest) handleCalculateTripMiles(tripDest, 'round_trip');
                }}
                className={`py-1.5 px-2.5 rounded-lg transition cursor-pointer flex items-center gap-1.5 ${
                  tripType === 'round_trip'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Ida y Vuelta (2x distancia)"
              >
                <span>🔁 Ida y Vuelta</span>
                <span className={`text-[9px] px-1 py-0.2 rounded font-mono font-black ${
                  tripType === 'round_trip' ? 'bg-slate-950/20 text-slate-950' : 'text-slate-500 bg-white/5'
                }`}>
                  2x
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTripType('one_way');
                  if (tripDest) handleCalculateTripMiles(tripDest, 'one_way');
                }}
                className={`py-1.5 px-2.5 rounded-lg transition cursor-pointer flex items-center gap-1.5 ${
                  tripType === 'one_way'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Solo Ida (1x distancia)"
              >
                <span>➡️ Solo Ida</span>
                <span className={`text-[9px] px-1 py-0.2 rounded font-mono font-black ${
                  tripType === 'one_way' ? 'bg-slate-950/20 text-slate-950' : 'text-slate-500 bg-white/5'
                }`}>
                  1x
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Motivo Fiscal */}
        <div className="space-y-1">
          <label className="text-[10.5px] font-bold text-slate-300 uppercase tracking-wider">
            Motivo Fiscal (IRS)
          </label>
          <div className="relative">
            <input
              type="text"
              value={tripReason}
              onChange={(e) => setTripReason(e.target.value)}
              placeholder="Ej: Carga de material Drop Bury..."
              className="w-full bg-slate-900 border border-white/10 rounded-xl pl-3 pr-8 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-400"
            />
            {tripReason && (
              <button
                type="button"
                onClick={() => setTripReason('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white/5 hover:bg-white/15 text-slate-400 hover:text-white flex items-center justify-center transition active:scale-90 cursor-pointer"
                title="Limpiar motivo fiscal"
              >
                <X className="h-3 w-3 stroke-[2.5]" />
              </button>
            )}
          </div>
        </div>

        {/* Historial de Viajes Registrados Hoy (Con opción de eliminar) */}
        {dayTrips.length > 0 && (
          <div className="rounded-2xl bg-slate-900/90 border border-emerald-500/25 overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setShowDayHistory((prev) => !prev);
                setConfirmDeleteTripId(null);
              }}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-white/5 transition cursor-pointer"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <History className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <span className="text-[10.5px] font-bold text-emerald-300 truncate">
                  Historial de hoy ({dayTrips.length} {dayTrips.length === 1 ? 'viaje' : 'viajes'} · +{dayTripsTotalMiles.toFixed(1)} mi)
                </span>
              </div>
              <div className="flex items-center gap-1 text-[10px] font-bold text-slate-400 shrink-0">
                <span>{showDayHistory ? 'Ocultar' : 'Ver'}</span>
                {showDayHistory ? (
                  <ChevronUp className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-emerald-400" />
                )}
              </div>
            </button>

            {showDayHistory && (
              <div className="px-2.5 pb-2.5 pt-1 border-t border-white/10 space-y-1.5 max-h-36 overflow-y-auto sleek-scroll animate-fade-in">
                {dayTrips.map((trip, idx) => {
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
                              onClick={() => handleDeleteDayTrip(tripKey)}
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
                            title="Eliminar viaje registrado"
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

        {/* Botones de Acción */}
        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 font-bold text-xs transition active:scale-95 cursor-pointer text-center"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isSavingTrip || !tripMiles || parseFloat(tripMiles) <= 0}
            onClick={handleSaveTrip}
            className="py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-black text-xs transition active:scale-95 shadow-md shadow-cyan-500/20 cursor-pointer text-center disabled:opacity-40"
          >
            {isSavingTrip ? 'Guardando...' : '💾 Guardar Millas'}
          </button>
        </div>
      </div>
    </div>
  );
}
