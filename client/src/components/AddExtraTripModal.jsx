import React, { useState, useEffect, useRef } from 'react';
import { 
  X, Car, Plus, RotateCw, RotateCcw, MapPin, Check, Pencil, Trash2, Settings, Sparkles, Navigation, ChevronDown, ChevronUp, History, Loader2, LocateFixed, Home, AlertTriangle
} from 'lucide-react';
import { addWorkdayTrip, getWorkday, deleteWorkdayTrip } from '../services/workdayService';
import { geocodeAddressWithMapbox, searchAddressSuggestions, MAPBOX_TOKEN } from '../utils/mapboxGeocode';
import { getEstimatedDrivingMiles, DEFAULT_LNG_LAT } from '../utils/routeOptimizer';
import { getLocalDateStr } from '../utils/dateUtils';

function formatSuggestionAddress(sug) {
  const cityFormatted = sug.city
    ? sug.city.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
    : '';
  const stateZip = [sug.state, sug.zipCode].filter(Boolean).join(' ');
  return (
    [sug.streetAddress, cityFormatted, stateZip].filter(Boolean).join(', ') ||
    sug.fullAddress ||
    sug.streetAddress
  );
}

function requestLiveGpsCoords({ maximumAge = 60000, timeout = 7000 } = {}) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({ coords: null, reason: 'unsupported' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos?.coords?.latitude;
        const lng = pos?.coords?.longitude;
        if (typeof lat === 'number' && typeof lng === 'number') {
          resolve({ coords: { lat, lng, ts: Date.now() }, reason: null });
        } else {
          resolve({ coords: null, reason: 'invalid' });
        }
      },
      (err) => {
        const reason = err?.code === 1 ? 'denied' : err?.code === 3 ? 'timeout' : 'unavailable';
        resolve({ coords: null, reason });
      },
      { enableHighAccuracy: true, timeout, maximumAge }
    );
  });
}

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

  // Autocompletado de direcciones de destino (igual que en Añadir Trabajo)
  const [suggestions, setSuggestions] = useState([]);
  const [searchingAddress, setSearchingAddress] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedDestCoords, setSelectedDestCoords] = useState(null);
  const debounceTimerRef = useRef(null);
  const searchReqIdRef = useRef(0);
  const addressFieldRef = useRef(null);

  // Origen híbrido inteligente: 'gps' (ubicación actual) | 'workday' (inicio de jornada) | 'manual' (otra dirección)
  const [originMode, setOriginMode] = useState('gps');
  const [workdayOriginCoords, setWorkdayOriginCoords] = useState(null);
  const [liveGpsCoords, setLiveGpsCoords] = useState(null);
  const [manualOriginText, setManualOriginText] = useState('');
  const [manualOriginCoords, setManualOriginCoords] = useState(null);
  const [originSuggestions, setOriginSuggestions] = useState([]);
  const [searchingOrigin, setSearchingOrigin] = useState(false);
  const [showOriginSuggestions, setShowOriginSuggestions] = useState(false);
  const [calcNotice, setCalcNotice] = useState(null); // { tone: 'emerald' | 'amber' | 'cyan', text, canSwitchToWorkday?, canSwitchToManual? }
  const originDebounceRef = useRef(null);
  const originSearchReqIdRef = useRef(0);
  const originFieldRef = useRef(null);
  const calcReqIdRef = useRef(0);
  const userTouchedOriginModeRef = useRef(false);
  const lastOneWayRef = useRef(null); // { dest, mode, originLabel, milesOneWay, minutesOneWay, usedFallback, routeComputed }

  const effectiveWorkdayOrigin =
    (originCoords?.lat && originCoords?.lng ? originCoords : null) ||
    (workdayOriginCoords?.lat && workdayOriginCoords?.lng ? workdayOriginCoords : null);

  const searchProximity = liveGpsCoords || effectiveWorkdayOrigin || null;

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (originDebounceRef.current) clearTimeout(originDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    if (!showSuggestions && !showOriginSuggestions) return;
    const handleOutsideClick = (event) => {
      if (showSuggestions && addressFieldRef.current && !addressFieldRef.current.contains(event.target)) {
        setShowSuggestions(false);
      }
      if (showOriginSuggestions && originFieldRef.current && !originFieldRef.current.contains(event.target)) {
        setShowOriginSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [showSuggestions, showOriginSuggestions]);

  useEffect(() => {
    let cancelled = false;
    if (isOpen) {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (originDebounceRef.current) clearTimeout(originDebounceRef.current);
      searchReqIdRef.current += 1;
      originSearchReqIdRef.current += 1;
      calcReqIdRef.current += 1;
      userTouchedOriginModeRef.current = false;
      lastOneWayRef.current = null;

      const isToday = !activeDate || activeDate === getLocalDateStr();
      const initialMode = !isToday && originCoords?.lat && originCoords?.lng ? 'workday' : 'gps';

      setTripDest('');
      setTripType('round_trip');
      setTripReason(initialReason || '');
      setTripMiles('');
      setSelectedPlaceId(null);
      setIsEditingPlaces(false);
      setEditingPlace(null);
      setSaveAddressFeedback(null);
      setShowDayHistory(false);
      setConfirmDeleteTripId(null);
      setSuggestions([]);
      setSearchingAddress(false);
      setShowSuggestions(false);
      setSelectedDestCoords(null);
      setOriginMode(initialMode);
      setWorkdayOriginCoords(originCoords?.lat && originCoords?.lng ? originCoords : null);
      setManualOriginText('');
      setManualOriginCoords(null);
      setOriginSuggestions([]);
      setSearchingOrigin(false);
      setShowOriginSuggestions(false);
      setCalcNotice(null);

      // Pre-calentar GPS actual en segundo plano cuando es el día de hoy
      if (isToday) {
        requestLiveGpsCoords({ maximumAge: 60000, timeout: 6000 }).then(({ coords }) => {
          if (!cancelled && coords) setLiveGpsCoords(coords);
        });
      }

      if (Array.isArray(existingTrips)) {
        setDayTrips(existingTrips);
      }

      let pendingInitialDest = null;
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
          if (savedAddr) pendingInitialDest = savedAddr;
        } else {
          setTripDest(initialDestination);
        }
      }

      const runInitialCalc = (modeToUse, wdOriginOverride = null) => {
        if (cancelled || !pendingInitialDest) return;
        handleCalculateTripMiles({
          dest: pendingInitialDest,
          type: 'round_trip',
          destCoordsOverride: null,
          modeOverride: modeToUse,
          workdayOriginOverride: wdOriginOverride
        });
      };

      if (activeDate) {
        getWorkday(activeDate).then((wd) => {
          if (cancelled) return;
          let resolvedMode = initialMode;
          let wdOrigin = null;
          if (wd?.start_latitude && wd?.start_longitude) {
            wdOrigin = { lat: Number(wd.start_latitude), lng: Number(wd.start_longitude) };
            setWorkdayOriginCoords(wdOrigin);
            if (!isToday && !userTouchedOriginModeRef.current) {
              setOriginMode('workday');
              resolvedMode = 'workday';
            }
          }
          if (!wd?.extra_trips) {
            setDayTrips([]);
          } else {
            try {
              const parsed = typeof wd.extra_trips === 'string' ? JSON.parse(wd.extra_trips) : wd.extra_trips;
              setDayTrips(Array.isArray(parsed) ? parsed : []);
            } catch (_) {
              setDayTrips([]);
            }
          }
          if (!isToday && !originCoords?.lat && pendingInitialDest) {
            runInitialCalc(resolvedMode, wdOrigin);
          }
        });
      }

      if (pendingInitialDest && (isToday || (originCoords?.lat && originCoords?.lng))) {
        runInitialCalc(initialMode, originCoords?.lat ? originCoords : null);
      }
    }
    return () => { cancelled = true; };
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
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    searchReqIdRef.current += 1;
    setSuggestions([]);
    setShowSuggestions(false);
    setSearchingAddress(false);
    setSelectedDestCoords(null);
    setCalcNotice(null);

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
      handleCalculateTripMiles({ dest: savedAddress, type: tripType, destCoordsOverride: null });
    } else {
      setTripMiles('');
    }
  };

  // Búsqueda con autocompletado de direcciones mientras escribe (igual que en Añadir Trabajo)
  const handleDestChange = (val) => {
    setTripDest(val);
    setSelectedDestCoords(null);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    if (!val || val.trim().length < 3) {
      searchReqIdRef.current += 1;
      setSuggestions([]);
      setShowSuggestions(false);
      setSearchingAddress(false);
      return;
    }

    const reqId = ++searchReqIdRef.current;
    setSearchingAddress(true);
    debounceTimerRef.current = setTimeout(async () => {
      try {
        const results = await searchAddressSuggestions(val, {
          includePoi: true,
          proximity: searchProximity
        });
        if (reqId !== searchReqIdRef.current) return;
        setSuggestions(results);
        setShowSuggestions(results.length > 0);
      } catch (e) {
        if (reqId !== searchReqIdRef.current) return;
        setSuggestions([]);
        setShowSuggestions(false);
      } finally {
        if (reqId === searchReqIdRef.current) {
          setSearchingAddress(false);
        }
      }
    }, 280);
  };

  const handleSelectSuggestion = (sug) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    searchReqIdRef.current += 1;

    const formattedAddress = formatSuggestionAddress(sug);
    const coords =
      typeof sug.latitude === 'number' && typeof sug.longitude === 'number'
        ? { lat: sug.latitude, lng: sug.longitude }
        : null;

    setTripDest(formattedAddress);
    setSelectedDestCoords(coords);
    setSuggestions([]);
    setShowSuggestions(false);
    setSearchingAddress(false);
    handleCalculateTripMiles({ dest: formattedAddress, type: tripType, destCoordsOverride: coords });
  };

  const handleClearDest = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    searchReqIdRef.current += 1;
    setTripDest('');
    setSelectedDestCoords(null);
    setSuggestions([]);
    setShowSuggestions(false);
    setSearchingAddress(false);
    setCalcNotice(null);
  };

  // Cambiar modo de origen (GPS actual / Inicio de jornada / Otra dirección manual)
  const handleSelectOriginMode = (nextMode) => {
    userTouchedOriginModeRef.current = true;
    setOriginMode(nextMode);
    setCalcNotice(null);

    if (nextMode !== 'manual') {
      setShowOriginSuggestions(false);
      if (tripDest.trim()) {
        handleCalculateTripMiles({
          dest: tripDest,
          type: tripType,
          modeOverride: nextMode,
          forceFreshGps: nextMode === 'gps'
        });
      }
    } else if (manualOriginText.trim() && tripDest.trim()) {
      handleCalculateTripMiles({
        dest: tripDest,
        type: tripType,
        modeOverride: 'manual',
        manualOrigin: manualOriginText,
        manualCoordsOverride: manualOriginCoords
      });
    }
  };

  // Autocompletado para dirección manual de salida ("Desde")
  const handleManualOriginChange = (val) => {
    setManualOriginText(val);
    setManualOriginCoords(null);
    if (originDebounceRef.current) clearTimeout(originDebounceRef.current);

    if (!val || val.trim().length < 3) {
      originSearchReqIdRef.current += 1;
      setOriginSuggestions([]);
      setShowOriginSuggestions(false);
      setSearchingOrigin(false);
      return;
    }

    const reqId = ++originSearchReqIdRef.current;
    setSearchingOrigin(true);
    originDebounceRef.current = setTimeout(async () => {
      try {
        const results = await searchAddressSuggestions(val, {
          includePoi: true,
          proximity: searchProximity
        });
        if (reqId !== originSearchReqIdRef.current) return;
        setOriginSuggestions(results);
        setShowOriginSuggestions(results.length > 0);
      } catch (e) {
        if (reqId !== originSearchReqIdRef.current) return;
        setOriginSuggestions([]);
        setShowOriginSuggestions(false);
      } finally {
        if (reqId === originSearchReqIdRef.current) {
          setSearchingOrigin(false);
        }
      }
    }, 280);
  };

  const handleSelectOriginSuggestion = (sug) => {
    if (originDebounceRef.current) clearTimeout(originDebounceRef.current);
    originSearchReqIdRef.current += 1;

    const formattedOrigin = formatSuggestionAddress(sug);
    const coords =
      typeof sug.latitude === 'number' && typeof sug.longitude === 'number'
        ? { lat: sug.latitude, lng: sug.longitude }
        : null;

    setManualOriginText(formattedOrigin);
    setManualOriginCoords(coords);
    setOriginSuggestions([]);
    setShowOriginSuggestions(false);
    setSearchingOrigin(false);

    if (tripDest.trim()) {
      handleCalculateTripMiles({
        dest: tripDest,
        type: tripType,
        modeOverride: 'manual',
        manualOrigin: formattedOrigin,
        manualCoordsOverride: coords
      });
    }
  };

  const handleClearManualOrigin = () => {
    if (originDebounceRef.current) clearTimeout(originDebounceRef.current);
    originSearchReqIdRef.current += 1;
    setManualOriginText('');
    setManualOriginCoords(null);
    setOriginSuggestions([]);
    setShowOriginSuggestions(false);
    setSearchingOrigin(false);
    setCalcNotice(null);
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

  // Cálculo híbrido inteligente de distancia mediante Mapbox (GPS actual / Inicio de jornada / Otra dirección)
  const handleCalculateTripMiles = async ({
    dest = tripDest,
    type = tripType,
    destCoordsOverride = undefined,
    modeOverride = originMode,
    manualOrigin = manualOriginText,
    manualCoordsOverride = undefined,
    forceFreshGps = false,
    workdayOriginOverride = null
  } = {}) => {
    const target = (dest || '').trim();
    if (!target) return;

    const reqId = ++calcReqIdRef.current;
    setIsCalculatingMiles(true);
    setCalcNotice(null);

    try {
      const resolvedWorkdayOrigin = workdayOriginOverride || effectiveWorkdayOrigin;

      // 1. Resolver coordenadas de destino (nunca usar coordenadas aproximadas o aleatorias)
      let destCoords = null;
      const resolvedDestCoords =
        destCoordsOverride !== undefined
          ? destCoordsOverride
          : (dest === tripDest ? selectedDestCoords : null);

      if (resolvedDestCoords?.lat && resolvedDestCoords?.lng) {
        destCoords = [resolvedDestCoords.lng, resolvedDestCoords.lat];
      } else {
        const geo = await geocodeAddressWithMapbox(target);
        if (reqId !== calcReqIdRef.current) return;
        if (geo?.latitude && geo?.longitude && !geo.isApproximate) {
          destCoords = [geo.longitude, geo.latitude];
        } else {
          lastOneWayRef.current = null;
          setCalcNotice({
            tone: 'amber',
            text: 'Dirección no encontrada con exactitud. Selecciona una sugerencia de la lista o escribe las millas manualmente.'
          });
          return;
        }
      }

      // 2. Resolver coordenadas de origen según el modo híbrido elegido
      let originLat = null;
      let originLng = null;
      let originLabel = '';
      let usedFallback = false;
      let usedLiveGps = false;

      if (modeOverride === 'manual') {
        const cleanOrigin = (manualOrigin || '').trim();
        if (!cleanOrigin) {
          setCalcNotice({
            tone: 'cyan',
            text: 'Escribe la dirección de salida arriba para calcular las millas desde ese punto.'
          });
          return;
        }
        const resolvedManual =
          manualCoordsOverride !== undefined
            ? manualCoordsOverride
            : (manualOrigin === manualOriginText ? manualOriginCoords : null);

        if (resolvedManual?.lat && resolvedManual?.lng) {
          originLat = resolvedManual.lat;
          originLng = resolvedManual.lng;
        } else {
          const geoOrigin = await geocodeAddressWithMapbox(cleanOrigin);
          if (reqId !== calcReqIdRef.current) return;
          if (geoOrigin?.latitude && geoOrigin?.longitude && !geoOrigin.isApproximate) {
            originLat = geoOrigin.latitude;
            originLng = geoOrigin.longitude;
            if (manualOrigin === manualOriginText) {
              setManualOriginCoords({ lat: geoOrigin.latitude, lng: geoOrigin.longitude });
            }
          }
        }

        if (originLat == null || originLng == null) {
          lastOneWayRef.current = null;
          setCalcNotice({
            tone: 'amber',
            text: 'No se pudo ubicar la dirección de salida con exactitud. Elige una sugerencia de la lista.'
          });
          return;
        }
        originLabel = cleanOrigin.split(',')[0].trim();
      } else if (modeOverride === 'workday' && resolvedWorkdayOrigin) {
        originLat = resolvedWorkdayOrigin.lat;
        originLng = resolvedWorkdayOrigin.lng;
        originLabel = 'Inicio de jornada';
      } else {
        // Modo GPS actual (prioridad) con respaldo automático
        let gpsCoords = !forceFreshGps && liveGpsCoords && Date.now() - (liveGpsCoords.ts || 0) < 90000
          ? liveGpsCoords
          : null;

        if (!gpsCoords) {
          const gpsRes = await requestLiveGpsCoords({
            maximumAge: forceFreshGps ? 15000 : 60000,
            timeout: 7000
          });
          if (reqId !== calcReqIdRef.current) return;
          if (gpsRes.coords) {
            gpsCoords = gpsRes.coords;
            setLiveGpsCoords(gpsRes.coords);
          }
        }

        if (gpsCoords?.lat && gpsCoords?.lng) {
          originLat = gpsCoords.lat;
          originLng = gpsCoords.lng;
          originLabel = 'tu GPS actual';
          usedLiveGps = true;
        } else if (resolvedWorkdayOrigin) {
          originLat = resolvedWorkdayOrigin.lat;
          originLng = resolvedWorkdayOrigin.lng;
          originLabel = 'Inicio de jornada (GPS no disponible)';
          usedFallback = true;
        } else {
          originLat = DEFAULT_LNG_LAT[1];
          originLng = DEFAULT_LNG_LAT[0];
          originLabel = 'base de referencia (sin GPS)';
          usedFallback = true;
        }
      }

      // 3. Calcular distancia real de manejo (1 tramo) vía Mapbox Directions
      let milesOneWay = 0;
      let minutesOneWay = 0;
      let routeComputed = false;
      if (destCoords && originLat != null && originLng != null && MAPBOX_TOKEN) {
        try {
          const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${originLng},${originLat};${destCoords[0]},${destCoords[1]}?overview=false&access_token=${MAPBOX_TOKEN}`;
          const res = await fetch(url);
          if (reqId !== calcReqIdRef.current) return;
          if (res.ok) {
            const data = await res.json();
            if (data.routes && data.routes[0]) {
              milesOneWay = Number((data.routes[0].distance * 0.000621371).toFixed(1));
              minutesOneWay = Math.max(1, Math.round((data.routes[0].duration || 0) / 60));
              routeComputed = true;
            }
          }
        } catch (_) {}
      }

      if (!routeComputed && destCoords && originLat != null && originLng != null) {
        milesOneWay = Number((getEstimatedDrivingMiles(originLat, originLng, destCoords[1], destCoords[0]) || 0).toFixed(1));
        minutesOneWay = Math.max(1, Math.round(milesOneWay * 2.2));
        routeComputed = true;
      }

      if (reqId !== calcReqIdRef.current) return;

      // 4. Detección inteligente: ya estás prácticamente en el destino (< 0.3 mi)
      if (routeComputed && milesOneWay < 0.3) {
        lastOneWayRef.current = null;
        setTripMiles('');
        if (usedLiveGps) {
          setCalcNotice({
            tone: 'amber',
            text: 'Según tu GPS ya estás en este destino (0 mi). Cambia el origen o ingresa las millas.',
            canSwitchToWorkday: Boolean(resolvedWorkdayOrigin),
            canSwitchToManual: true
          });
        } else {
          setCalcNotice({
            tone: 'amber',
            text: 'El punto de salida y el destino son prácticamente el mismo lugar (0 mi).',
            canSwitchToManual: modeOverride !== 'manual'
          });
        }
        return;
      }

      if (!routeComputed) {
        lastOneWayRef.current = null;
        setCalcNotice({
          tone: 'amber',
          text: 'No se pudo calcular la ruta automática. Ingresa las millas manualmente.'
        });
        return;
      }

      lastOneWayRef.current = {
        dest: target,
        mode: modeOverride,
        originLabel,
        milesOneWay,
        minutesOneWay,
        usedFallback,
        routeComputed
      };

      const totalCalculated = type === 'round_trip' ? Number((milesOneWay * 2).toFixed(1)) : milesOneWay;
      setTripMiles(String(totalCalculated));
      setCalcNotice({
        tone: usedFallback ? 'amber' : 'emerald',
        text: type === 'round_trip'
          ? `Desde ${originLabel} · ${milesOneWay.toFixed(1)} mi × 2 = ${totalCalculated.toFixed(1)} mi`
          : `Desde ${originLabel} · ${milesOneWay.toFixed(1)} mi (Solo ida)`
      });
    } catch (err) {
      console.warn('Error calculando millas de viaje:', err);
    } finally {
      if (reqId === calcReqIdRef.current) {
        setIsCalculatingMiles(false);
      }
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
      const cached = lastOneWayRef.current;
      const tripMinutes = cached?.minutesOneWay
        ? (tripType === 'round_trip' ? cached.minutesOneWay * 2 : cached.minutesOneWay)
        : Math.round(m * 2.2);
      const updatedWorkday = await addWorkdayTrip({
        date: activeDate,
        destination: destinationText,
        miles: m,
        tripType,
        reason: reasonText,
        minutes: tripMinutes
      });

      if (!updatedWorkday) {
        setCalcNotice({
          tone: 'amber',
          text: 'No se pudo guardar el viaje extra. Inténtalo de nuevo.'
        });
        return;
      }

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

        {/* Origen Híbrido Inteligente (Compacto: sin campo extra cuando usa GPS o Inicio) */}
        <div className="space-y-1.5" ref={originFieldRef}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider shrink-0">
              Calcular desde
            </span>
            <div className="inline-flex items-center gap-0.5 bg-slate-900 p-0.5 rounded-xl border border-white/10 text-[9.5px] font-bold">
              <button
                type="button"
                onClick={() => handleSelectOriginMode('gps')}
                className={`px-2 py-1 rounded-lg transition cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                  originMode === 'gps'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Usa tu ubicación GPS actual en tiempo real (con respaldo automático)"
              >
                <LocateFixed className="h-2.5 w-2.5 shrink-0" />
                <span>Mi GPS</span>
              </button>

              {effectiveWorkdayOrigin && (
                <button
                  type="button"
                  onClick={() => handleSelectOriginMode('workday')}
                  className={`px-2 py-1 rounded-lg transition cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                    originMode === 'workday'
                      ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="Usa el punto donde iniciaste la jornada de este día"
                >
                  <Home className="h-2.5 w-2.5 shrink-0" />
                  <span>Inicio</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => handleSelectOriginMode('manual')}
                className={`px-2 py-1 rounded-lg transition cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                  originMode === 'manual'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Escribe otra dirección específica de salida"
              >
                <Pencil className="h-2.5 w-2.5 shrink-0" />
                <span>Otra</span>
              </button>
            </div>
          </div>

          {/* Solo se muestra si el usuario elige cambiar la salida manualmente */}
          {originMode === 'manual' && (
            <div className="space-y-1 animate-fade-in">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-bold text-cyan-300/90 uppercase tracking-wider">
                  Dirección de Salida (Desde)
                </label>
                {searchingOrigin && (
                  <span className="flex items-center gap-1 text-[9.5px] text-cyan-400 font-bold animate-pulse">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" /> Buscando...
                  </span>
                )}
              </div>
              <div className="relative">
                <Navigation className="h-3.5 w-3.5 text-emerald-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={manualOriginText}
                  onChange={(e) => handleManualOriginChange(e.target.value)}
                  onFocus={() => { if (originSuggestions.length > 0) setShowOriginSuggestions(true); }}
                  onKeyDown={(e) => { if (e.key === 'Escape') setShowOriginSuggestions(false); }}
                  placeholder="Escribe desde dónde sales (ej. 1308 Mintcrest...)"
                  className="w-full bg-slate-900 border border-emerald-500/35 rounded-xl pl-8 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-400"
                />
                {manualOriginText && (
                  <button
                    type="button"
                    onClick={handleClearManualOrigin}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white/5 hover:bg-white/15 text-slate-400 hover:text-white flex items-center justify-center transition active:scale-90 cursor-pointer"
                    title="Borrar dirección de salida"
                  >
                    <X className="h-3 w-3 stroke-[2.5]" />
                  </button>
                )}

                {showOriginSuggestions && originSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-[#192433] border border-emerald-500/40 rounded-xl shadow-2xl z-50 overflow-hidden divide-y divide-white/5 animate-fade-in max-h-48 overflow-y-auto sleek-scroll">
                    <div className="p-1 bg-emerald-950/40 text-[9.5px] font-bold text-emerald-400 uppercase tracking-wider px-2.5">
                      Direcciones de salida encontradas:
                    </div>
                    {originSuggestions.map((sug) => (
                      <button
                        key={sug.id}
                        type="button"
                        onClick={() => handleSelectOriginSuggestion(sug)}
                        className="w-full text-left p-2 hover:bg-emerald-500/15 flex items-start gap-2 transition cursor-pointer"
                      >
                        <Navigation className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-white leading-tight truncate">
                            {sug.poiName && sug.poiName !== sug.streetAddress
                              ? `${sug.poiName} · ${sug.streetAddress}`
                              : sug.streetAddress}
                          </p>
                          <p className="text-[10px] text-slate-400 truncate">
                            {sug.city ? `${sug.city}, ` : ''}{sug.state} {sug.zipCode}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Dirección de Destino con Buscador y Autocompletado */}
        <div className="space-y-1" ref={addressFieldRef}>
          <div className="flex items-center justify-between">
            <label className="text-[10.5px] font-bold text-slate-300 uppercase tracking-wider">
              Dirección / Lugar {originMode === 'manual' ? '(Destino)' : ''}
            </label>
            {searchingAddress && (
              <span className="flex items-center gap-1 text-[9.5px] text-cyan-400 font-bold animate-pulse">
                <Loader2 className="h-2.5 w-2.5 animate-spin" /> Buscando...
              </span>
            )}
          </div>
          <div className="space-y-1">
            <div className="relative">
              <MapPin className="h-3.5 w-3.5 text-cyan-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={tripDest}
                onChange={(e) => handleDestChange(e.target.value)}
                onFocus={() => { if (suggestions.length > 0) setShowSuggestions(true); }}
                onKeyDown={(e) => { if (e.key === 'Escape') setShowSuggestions(false); }}
                placeholder={selectedPlace ? `Escribe la dirección exacta de ${selectedPlace.label}...` : 'Ej: 3600 W Touhy Ave, Skokie, IL...'}
                className="w-full bg-slate-900 border border-white/10 rounded-xl pl-8 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
              />
              {tripDest && (
                <button
                  type="button"
                  onClick={handleClearDest}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white/5 hover:bg-white/15 text-slate-400 hover:text-white flex items-center justify-center transition active:scale-90 cursor-pointer"
                  title="Borrar dirección"
                >
                  <X className="h-3 w-3 stroke-[2.5]" />
                </button>
              )}

              {/* Dropdown de Sugerencias de Direcciones (igual que en Añadir Trabajo) */}
              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 bg-[#192433] border border-cyan-500/40 rounded-xl shadow-2xl z-40 overflow-hidden divide-y divide-white/5 animate-fade-in max-h-48 overflow-y-auto sleek-scroll">
                  <div className="p-1 bg-cyan-950/40 text-[9.5px] font-bold text-cyan-400 uppercase tracking-wider px-2.5">
                    Direcciones encontradas:
                  </div>
                  {suggestions.map((sug) => (
                    <button
                      key={sug.id}
                      type="button"
                      onClick={() => handleSelectSuggestion(sug)}
                      className="w-full text-left p-2 hover:bg-cyan-500/15 flex items-start gap-2 transition cursor-pointer"
                    >
                      <MapPin className="h-3.5 w-3.5 text-cyan-400 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-white leading-tight truncate">
                          {sug.poiName && sug.poiName !== sug.streetAddress
                            ? `${sug.poiName} · ${sug.streetAddress}`
                            : sug.streetAddress}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate">
                          {sug.city ? `${sug.city}, ` : ''}{sug.state} {sug.zipCode}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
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
              onClick={() => handleCalculateTripMiles({ forceFreshGps: originMode === 'gps' })}
              className="text-cyan-400 hover:text-cyan-300 font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title="Calcular distancia exacta mediante Mapbox"
            >
              <RotateCw className={`h-3 w-3 ${isCalculatingMiles ? 'animate-spin' : ''}`} />
              <span>{isCalculatingMiles ? 'Calculando...' : 'Auto-calcular Mapbox'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 w-full min-w-0">
            {/* Input de Millas (espacio ampliado para cifras largas sin scroll) */}
            <div className="relative w-[118px] sm:w-[136px] shrink-0">
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={tripMiles}
                onChange={(e) => {
                  setTripMiles(e.target.value);
                  setCalcNotice(null);
                }}
                placeholder="0.0"
                className="w-full bg-[#141d2a] border border-cyan-500/40 focus:border-cyan-400 rounded-xl py-1.5 pl-2.5 pr-7 text-sm font-black font-mono text-cyan-300 focus:outline-none text-left [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono font-bold text-slate-400 pointer-events-none">
                mi
              </span>
            </div>

            {/* Selector Lineal Compacto: Ida y vuelta vs Solo ida (usa caché de 1 tramo sin re-llamar Mapbox) */}
            <div className="flex-1 min-w-0 flex items-center gap-0.5 bg-[#141d2a] p-0.5 rounded-xl border border-white/10 text-[10px] sm:text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => {
                  if (tripType === 'round_trip') return;
                  setTripType('round_trip');
                  const cached = lastOneWayRef.current;
                  if (cached && cached.dest === tripDest.trim() && cached.mode === originMode && cached.milesOneWay > 0) {
                    const doubled = Number((cached.milesOneWay * 2).toFixed(1));
                    setTripMiles(String(doubled));
                    setCalcNotice({
                      tone: cached.usedFallback ? 'amber' : 'emerald',
                      text: `Desde ${cached.originLabel} · ${cached.milesOneWay.toFixed(1)} mi × 2 = ${doubled.toFixed(1)} mi`
                    });
                  } else if (parseFloat(tripMiles) > 0) {
                    setTripMiles(String(Number((parseFloat(tripMiles) * 2).toFixed(1))));
                  } else if (tripDest.trim()) {
                    handleCalculateTripMiles({ dest: tripDest, type: 'round_trip' });
                  }
                }}
                className={`flex-[1.2] min-w-0 py-1.5 px-1.5 rounded-lg transition cursor-pointer flex items-center justify-center whitespace-nowrap truncate ${
                  tripType === 'round_trip'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Ida y vuelta (distancia x2)"
              >
                Ida y vuelta
              </button>

              <button
                type="button"
                onClick={() => {
                  if (tripType === 'one_way') return;
                  setTripType('one_way');
                  const cached = lastOneWayRef.current;
                  if (cached && cached.dest === tripDest.trim() && cached.mode === originMode && cached.milesOneWay > 0) {
                    setTripMiles(String(cached.milesOneWay));
                    setCalcNotice({
                      tone: cached.usedFallback ? 'amber' : 'emerald',
                      text: `Desde ${cached.originLabel} · ${cached.milesOneWay.toFixed(1)} mi (Solo ida)`
                    });
                  } else if (parseFloat(tripMiles) > 0) {
                    setTripMiles(String(Number((parseFloat(tripMiles) / 2).toFixed(1))));
                  } else if (tripDest.trim()) {
                    handleCalculateTripMiles({ dest: tripDest, type: 'one_way' });
                  }
                }}
                className={`flex-[0.9] min-w-0 py-1.5 px-1.5 rounded-lg transition cursor-pointer flex items-center justify-center whitespace-nowrap truncate ${
                  tripType === 'one_way'
                    ? 'bg-cyan-500 text-slate-950 font-black shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
                title="Solo ida (distancia x1)"
              >
                Solo ida
              </button>
            </div>
          </div>

          {/* Nota transparente del origen y cálculo aplicado */}
          {calcNotice && (
            <div
              className={`mt-1 px-2 py-1.5 rounded-xl border text-[9.5px] font-semibold leading-snug flex flex-col gap-1.5 animate-fade-in ${
                calcNotice.tone === 'amber'
                  ? 'bg-amber-950/40 border-amber-500/35 text-amber-300'
                  : calcNotice.tone === 'cyan'
                    ? 'bg-cyan-950/40 border-cyan-500/30 text-cyan-300'
                    : 'bg-emerald-950/35 border-emerald-500/25 text-emerald-300'
              }`}
            >
              <div className="flex items-start gap-1.5">
                {calcNotice.tone === 'amber' ? (
                  <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5 text-amber-400" />
                ) : (
                  <Check className="h-3 w-3 shrink-0 mt-0.5 text-emerald-400" />
                )}
                <span>{calcNotice.text}</span>
              </div>
              {(calcNotice.canSwitchToWorkday || calcNotice.canSwitchToManual) && (
                <div className="flex items-center gap-1.5 pl-4">
                  {calcNotice.canSwitchToWorkday && (
                    <button
                      type="button"
                      onClick={() => handleSelectOriginMode('workday')}
                      className="px-2 py-0.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-[9.5px] font-bold transition cursor-pointer"
                    >
                      Usar Inicio de jornada
                    </button>
                  )}
                  {calcNotice.canSwitchToManual && (
                    <button
                      type="button"
                      onClick={() => handleSelectOriginMode('manual')}
                      className="px-2 py-0.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-cyan-200 text-[9.5px] font-bold transition cursor-pointer"
                    >
                      Poner dirección de salida
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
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
                  {(!activeDate || activeDate === getLocalDateStr()) ? 'Historial de hoy' : `Historial (${activeDate})`} ({dayTrips.length} {dayTrips.length === 1 ? 'viaje' : 'viajes'} · +{dayTripsTotalMiles.toFixed(1)} mi)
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
