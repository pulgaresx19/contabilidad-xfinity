import React, { useEffect, useRef, useState, useMemo } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { 
  Navigation, MapPin, Compass, Sparkles, CheckCircle2, 
  Clock, AlertTriangle, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Phone, MessageSquare,
  Camera, Share2, DollarSign, Layers, List, Pencil, 
  Car, Calendar, ArrowRight, ArrowLeft, 
  X, Plus, Play, Pause, MoreHorizontal,
  ExternalLink, Check, Sun, Moon, Globe,
  Route, MoveUp, MoveDown, CheckCheck, Zap, Maximize2, GripVertical, ArrowUpDown
} from 'lucide-react';
import { formatDateFriendly, normalizeDateStr, formatRouteDuration, getLocalDateStr } from '../utils/dateUtils';
import { geocodeAddressWithMapbox, detectOrderState, buildNavigationUrl, MAPBOX_TOKEN } from '../utils/mapboxGeocode';
import { getCustomerSmsUrl, formatPhoneDisplay } from '../utils/smsUtils';
import { getOrderRemark, getOrderFieldBadges, getBoreInfo, formatCableType } from '../utils/remarkUtils';
import { useTheme } from '../context/ThemeContext';
import EmptyStateCard from './EmptyStateCard';
import { countsForIrsMileage, orderVisitedStopsForIrs } from '../utils/irsMileage';
import DayFinancialModal from './DayFinancialModal';
import { getWorkday, startWorkday, closeWorkday, calculateMinutesBetween, formatWorkdayHours, getAllWorkdays } from '../services/workdayService';
import CloseWorkdayPrompt from './CloseWorkdayPrompt';
import {
  DEFAULT_LNG_LAT,
  getEstimatedDrivingMiles,
  getBestPairMiles,
  calculateTotalTripMiles,
  optimizeStopsSequence
} from '../utils/routeOptimizer';

const MAPBOX_ACCESS_TOKEN = MAPBOX_TOKEN;
mapboxgl.accessToken = MAPBOX_ACCESS_TOKEN;

// Official High-Definition Mapbox Themes (50,000 monthly loads, high-res satellite, 0 cuadritos)
const MAP_THEMES = {
  dark: {
    name: 'Mapa Oscuro',
    style: 'mapbox://styles/mapbox/dark-v11',
    icon: Moon,
    description: 'Calles visibles y contraste nocturno'
  },
  streets: {
    name: 'Mapa Claro',
    style: 'mapbox://styles/mapbox/streets-v12',
    icon: Sun,
    description: 'Mapa claro de alta visibilidad'
  },
  satellite: {
    name: 'Satélite Real',
    style: 'mapbox://styles/mapbox/satellite-streets-v12',
    icon: Globe,
    description: 'Fotos aéreas para postes y acometidas'
  }
};

export default function UberDriverView({
  orders = [],
  activeDate,
  isViewingToday,
  targetFocusOrderId,
  onClearTargetFocus,
  onShiftDay,
  onGoToToday,
  onSelectDate,
  onOpenScan,
  onOpenAddJob,
  onOpenPhotos,
  onMarkCompleted,
  onOpenCancelModal,
  onOpenCancelDetail,
  onOpenEditModal,
  onOpenAdjustModal,
  onOpenShareModal,
  localSharedMap = {},
  onOrderUpdated,
  onUpdateOrders,
  onSwitchToClassic,
  techName = ''
}) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);
  const routeBadgeMarkersRef = useRef([]);
  const travesiaBadgeMarkersRef = useRef([]);
  const userMarkerRef = useRef(null);
  const abortControllerRef = useRef(null);
  const lastRequestedRouteRef = useRef('');
  const activeRouteGeometryRef = useRef([]);

  // High-Speed In-Memory Route Cache (capped at 150 entries across all routing paths)
  const routeCacheRef = useRef(new Map());
  const setBoundedRouteCache = (key, value) => {
    if (routeCacheRef.current.size >= 150 && !routeCacheRef.current.has(key)) {
      const oldestKey = routeCacheRef.current.keys().next().value;
      if (oldestKey !== undefined) routeCacheRef.current.delete(oldestKey);
    }
    routeCacheRef.current.set(key, value);
  };

  const [userLocation, setUserLocation] = useState(null);
  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;

  const [selectedOrder, setSelectedOrder] = useState(null);
  const [drawerState, setDrawerState] = useState('peek');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [is3DMode, setIs3DMode] = useState(true);
  const [showFullRemark, setShowFullRemark] = useState(false);

  // Touch / Drag Gestures for Bottom Sliding Drawer (Swipe Up to Expand, Swipe Down to Collapse from ANY part of the card)
  const drawerTouchStartY = useRef(null);
  const drawerScrollRef = useRef(null);
  const drawerWasDraggedRef = useRef(false);
  const drawerCleanupRef = useRef(null);

  useEffect(() => {
    return () => {
      if (drawerCleanupRef.current) {
        drawerCleanupRef.current();
        drawerCleanupRef.current = null;
      }
    };
  }, []);

  const handleDrawerDragStart = (e) => {
    if (e.type === 'mousedown' && e.button !== 0) return;
    if (drawerCleanupRef.current) {
      drawerCleanupRef.current();
      drawerCleanupRef.current = null;
    }

    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    drawerTouchStartY.current = clientY;
    drawerWasDraggedRef.current = false;

    const startedInScrollArea =
      drawerScrollRef.current && drawerScrollRef.current.contains(e.target);

    const cleanup = () => {
      drawerTouchStartY.current = null;
      window.removeEventListener('touchmove', handleDragMove);
      window.removeEventListener('touchend', handleDragEnd);
      window.removeEventListener('mousemove', handleDragMove);
      window.removeEventListener('mouseup', handleDragEnd);
      drawerCleanupRef.current = null;
    };

    const evaluateSwipe = (currentY) => {
      if (drawerTouchStartY.current === null || currentY === undefined) return false;
      const diffY = currentY - drawerTouchStartY.current;

      // Si el usuario está desplazándose dentro del área con scroll interno y no está en el tope superior, respetar el scroll de la lista
      if (startedInScrollArea && drawerScrollRef.current) {
        if (diffY < 0) return false;
        if (drawerScrollRef.current.scrollTop > 4) return false;
      }

      if (diffY < -28) {
        drawerWasDraggedRef.current = true;
        setDrawerState('expanded');
        cleanup();
        return true;
      } else if (diffY > 28) {
        drawerWasDraggedRef.current = true;
        setDrawerState('peek');
        cleanup();
        return true;
      }
      return false;
    };

    const handleDragMove = (moveEvt) => {
      const currentY = moveEvt.touches ? moveEvt.touches[0].clientY : moveEvt.clientY;
      evaluateSwipe(currentY);
    };

    const handleDragEnd = (endEvt) => {
      const endY = endEvt.changedTouches ? endEvt.changedTouches[0].clientY : endEvt.clientY;
      evaluateSwipe(endY);
      cleanup();
    };

    drawerCleanupRef.current = cleanup;
    window.addEventListener('touchmove', handleDragMove, { passive: true });
    window.addEventListener('touchend', handleDragEnd, { passive: true });
    window.addEventListener('mousemove', handleDragMove);
    window.addEventListener('mouseup', handleDragEnd);
  };

  // Free Exploration Mode & Map Focus: User can pan/zoom anywhere freely
  const [isUserPanned, setIsUserPanned] = useState(false);
  const [activeMapMode, setActiveMapMode] = useState('route'); // 'route' | 'gps' | 'free'
  const userHasPannedMapRef = useRef(false);
  const framedOrderIdRef = useRef(null);
  const [showFinancialModal, setShowFinancialModal] = useState(false);

  // Fiscal Workday & Mileage Tracking State (Pasos 1 y 2)
  const [isMileageEnabled, setIsMileageEnabled] = useState(false);
  const [workday, setWorkday] = useState(null);
  const [showStartWorkdayPrompt, setShowStartWorkdayPrompt] = useState(false);
  const [pendingNavOrder, setPendingNavOrder] = useState(null);
  const [workdayToast, setWorkdayToast] = useState(null);
  const [isClosingWorkday, setIsClosingWorkday] = useState(false);
  const autoClosingRef = useRef(false);
  const [showClosePrompt, setShowClosePrompt] = useState(false);
  const [appVisibleTick, setAppVisibleTick] = useState(0);
  const [unclosedPastWorkday, setUnclosedPastWorkday] = useState(null);
  const openCloseForDateRef = useRef(null);

  // Load Mileage Tracking setting and Workday for activeDate
  useEffect(() => {
    let isSubscribed = true;
    autoClosingRef.current = false;

    try {
      const cached = localStorage.getItem('xfinity_cached_settings');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (isSubscribed) {
          setIsMileageEnabled(parsed.mileage_tracking_enabled === '1' || parsed.mileage_tracking_enabled === true);
        }
      }
    } catch (_) {}

    fetch('/api/settings')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!isSubscribed || !data) return;
        setIsMileageEnabled(data.mileage_tracking_enabled === '1' || data.mileage_tracking_enabled === true);
      })
      .catch(() => {});

    getWorkday(activeDate)
      .then(data => {
        if (!isSubscribed) return;
        setWorkday(data || { date: activeDate, status: 'none' });
      })
      .catch(() => {});

    return () => {
      isSubscribed = false;
    };
  }, [activeDate]);

  // Escuchar cambios inmediatos de Ajustes (ej. activar/desactivar Control Fiscal sin recargar)
  useEffect(() => {
    const handleSettingsUpdated = (e) => {
      const detail = e?.detail;
      if (detail && detail.mileage_tracking_enabled !== undefined) {
        setIsMileageEnabled(detail.mileage_tracking_enabled === '1' || detail.mileage_tracking_enabled === true);
      } else {
        try {
          const cached = JSON.parse(localStorage.getItem('xfinity_cached_settings') || '{}');
          setIsMileageEnabled(cached.mileage_tracking_enabled === '1' || cached.mileage_tracking_enabled === true);
        } catch (_) {}
      }
    };
    window.addEventListener('xfinity-settings-updated', handleSettingsUpdated);
    return () => window.removeEventListener('xfinity-settings-updated', handleSettingsUpdated);
  }, []);

  // Reset free exploration, filters, and framed order ONLY when activeDate changes (never hijack pan on background order updates)
  useEffect(() => {
    userHasPannedMapRef.current = false;
    setIsUserPanned(false);
    setActiveMapMode('route');
    framedOrderIdRef.current = null;
    lastRequestedRouteRef.current = '';
    activeRouteGeometryRef.current = [];
    setStatusFilter('ALL');
    setOverlayStatusFilter('ALL');
  }, [activeDate]);

  const hasPersistedRouteOrder = Array.isArray(orders) && orders.some(o => Number(o.route_order) > 0);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(`travesia_mode_${activeDate}`) || 'none';
      const effectiveMode = hasPersistedRouteOrder ? saved : 'none';
      setOptimizationMode(effectiveMode);
      if (!hasPersistedRouteOrder && saved !== 'none') {
        localStorage.setItem(`travesia_mode_${activeDate}`, 'none');
      }
    } catch (_) {
      setOptimizationMode('none');
    }
  }, [activeDate, hasPersistedRouteOrder]);

  // Opción B: Cuando la tarjeta de jornada se colapsa, resetear el filtro para que al expandir siempre inicie en "Todos"
  useEffect(() => {
    if (drawerState !== 'expanded') {
      setStatusFilter('ALL');
    }
  }, [drawerState]);

  // Date picker ref for direct calendar jump
  const dateInputRef = useRef(null);

  // Photos state for active job card and fullscreen lightbox
  const [selectedOrderPhotos, setSelectedOrderPhotos] = useState([]);
  const [fullscreenPhotoUrl, setFullscreenPhotoUrl] = useState(null);
  const [fullscreenPhotoIndex, setFullscreenPhotoIndex] = useState(0);

  // Load photos for selected order whenever selectedOrder changes or orders list updates
  useEffect(() => {
    setShowFullRemark(false);
    if (!selectedOrder?.id) {
      setSelectedOrderPhotos([]);
      return;
    }

    if (Array.isArray(selectedOrder.photos) && selectedOrder.photos.length > 0) {
      setSelectedOrderPhotos(selectedOrder.photos);
    }

    let isMounted = true;
    fetch(`/api/orders/${selectedOrder.id}/photos`)
      .then(res => res.json())
      .then(data => {
        if (isMounted && data && Array.isArray(data.photos)) {
          setSelectedOrderPhotos(data.photos);
        }
      })
      .catch(() => {
        fetch(`/api/orders/${selectedOrder.id}`)
          .then(r => r.json())
          .then(d => {
            if (isMounted && d && Array.isArray(d.photos)) {
              setSelectedOrderPhotos(d.photos);
            }
          })
          .catch(() => {});
      });

    return () => { isMounted = false; };
  }, [selectedOrder?.id, selectedOrder?.photos_count, selectedOrder?.work_photos_count, orders]);

  const { actualTheme } = useTheme();

  // Map Theme state: Defaults to streets (Mapa Claro) in Light Mode, dark (Mapa Oscuro) in Dark Mode
  const [mapTheme, setMapTheme] = useState(() => {
    const isLockedSat = localStorage.getItem('xfinity_map_theme_locked') === 'satellite';
    if (isLockedSat) return 'satellite';
    return actualTheme === 'light' ? 'streets' : 'dark';
  });
  const mapThemeRef = useRef(mapTheme);
  mapThemeRef.current = mapTheme;
  const [showThemePicker, setShowThemePicker] = useState(false);

  // Sync Mapbox theme automatically when global app theme switches (unless user locked satellite)
  useEffect(() => {
    const isLockedSatellite = localStorage.getItem('xfinity_map_theme_locked') === 'satellite';
    if (isLockedSatellite && mapThemeRef.current === 'satellite') return;

    const targetStyle = actualTheme === 'light' ? 'streets' : 'dark';
    setMapTheme(targetStyle);
    mapThemeRef.current = targetStyle;
    try {
      localStorage.setItem('xfinity_map_theme', targetStyle);
    } catch (_) {}
    if (mapInstanceRef.current && MAP_THEMES[targetStyle]) {
      mapInstanceRef.current.setStyle(MAP_THEMES[targetStyle].style);
    }
  }, [actualTheme]);

  // Unified Overlay modal: Day's full jobs list & Travesía reordering
  const [showDayJobsOverlay, setShowDayJobsOverlay] = useState(false);
  const [overlayStatusFilter, setOverlayStatusFilter] = useState('ALL');
  const [hasOrderChanged, setHasOrderChanged] = useState(false);
  const [optimizationMode, setOptimizationMode] = useState(() => {
    try {
      const saved = localStorage.getItem(`travesia_mode_${activeDate}`) || 'none';
      const hasRoute = Array.isArray(orders) && orders.some(o => Number(o.route_order) > 0);
      return hasRoute ? saved : 'none';
    } catch (_) {
      return 'none';
    }
  }); // 'none' | 'nearest' | 'furthest'
  const originalManualListRef = useRef([]);

  // Live responsive orders state that updates in 0 ms during reordering
  const [liveOrders, setLiveOrders] = useState(orders);

  useEffect(() => {
    setLiveOrders(orders);
  }, [orders]);

  const activeOrders = useMemo(() => {
    const list = (liveOrders && liveOrders.length > 0) ? liveOrders : (orders || []);
    return [...list].sort((a, b) => {
      const orderA = Number(a.route_order) > 0 ? Number(a.route_order) : 9999;
      const orderB = Number(b.route_order) > 0 ? Number(b.route_order) : 9999;
      if (orderA !== orderB) return orderA - orderB;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  }, [liveOrders, orders]);

  // Travesía Organizer & Reorder State
  const [tempOrdersList, setTempOrdersList] = useState([]);
  const [isSavingTrip, setIsSavingTrip] = useState(false);
  const [optimizedNotice, setOptimizedNotice] = useState(null);
  const [dragIndex, setDragIndex] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [touchDragIndex, setTouchDragIndex] = useState(null);
  const [touchOverIndex, setTouchOverIndex] = useState(null);
  const touchStartYRef = useRef(null);
  const touchActiveIndexRef = useRef(null);

  // Keep tempOrdersList updated when orders prop changes and modal is closed
  useEffect(() => {
    if (!showDayJobsOverlay) {
      setTempOrdersList([...activeOrders]);
    }
  }, [activeOrders, showDayJobsOverlay]);

  // Route state
  const [activeRouteInfo, setActiveRouteInfo] = useState(null);
  const [availableRoutes, setAvailableRoutes] = useState([]);
  const [selectedRouteIdx, setSelectedRouteIdx] = useState(0);
  const [showMoreActions, setShowMoreActions] = useState(false);

  // Multi-stop Travesía State (full day sequence route in light blue #38bdf8 + inter-stop times)
  const [travesiaLegs, setTravesiaLegs] = useState([]);
  const [travesiaSummary, setTravesiaSummary] = useState({ totalMiles: 0, totalMinutes: 0 });
  const travesiaAbortControllerRef = useRef(null);
  const travesiaGeometryRef = useRef(null);

  // Intelligent Travesía Calculation: Mapbox real route with instant fallback (Never stuck on 'Calculando...')
  const computedTravesia = useMemo(() => {
    if (travesiaSummary.totalMinutes > 0 && travesiaSummary.totalMiles > 0) {
      return travesiaSummary;
    }
    const list = (tempOrdersList.length > 0 ? tempOrdersList : activeOrders).filter(o => o.latitude && o.longitude);
    if (list.length >= 1) {
      let miles = 0;
      const startCoord = (userLocation && userLocation.lat && userLocation.lng)
        ? { lat: userLocation.lat, lng: userLocation.lng }
        : { lat: DEFAULT_LNG_LAT[1], lng: DEFAULT_LNG_LAT[0] };
      
      // Tramo inicial desde la posición actual del usuario / base hasta la parada 1
      miles += getEstimatedDrivingMiles(startCoord.lat, startCoord.lng, list[0].latitude, list[0].longitude) || 0;

      for (let i = 0; i < list.length - 1; i++) {
        miles += getEstimatedDrivingMiles(list[i].latitude, list[i].longitude, list[i + 1].latitude, list[i + 1].longitude) || 1.8;
      }
      const minutes = Math.max(1, Math.round(miles * 2.2));
      return { totalMiles: miles, totalMinutes: minutes };
    }
    const allStops = tempOrdersList.length > 0 ? tempOrdersList : activeOrders;
    if (allStops.length >= 1) {
      const estimatedMiles = allStops.length * 3.5;
      const estimatedMinutes = Math.round(estimatedMiles * 2.2);
      return { totalMiles: estimatedMiles, totalMinutes: estimatedMinutes };
    }
    return { totalMiles: 0, totalMinutes: 0 };
  }, [travesiaSummary, tempOrdersList, activeOrders, userLocation?.lat, userLocation?.lng]);

  // Job On-Site Timers
  const [jobTimers, setJobTimers] = useState(() => {
    try {
      const saved = localStorage.getItem('xfinity_job_timers');
      return saved ? JSON.parse(saved) : {};
    } catch (e) {
      return {};
    }
  });

  // Daily statistics
  const dayPending = activeOrders.filter(o => o.status === 'Pendiente');
  const dayCompleted = activeOrders.filter(o => o.status === 'Completado');
  const dayCancelled = activeOrders.filter(o => o.status === 'No Realizado' || o.status === 'Cancelado');
  const dayEarnings = dayCompleted.reduce((sum, o) => sum + (parseFloat(o.rate_calculated) || 0), 0);
  const validOrders = activeOrders.filter(o => o.latitude && o.longitude);

  // Active Timer Tick interval (only runs when at least one timer is actively running)
  const hasRunningTimer = useMemo(
    () => Object.values(jobTimers || {}).some((t) => t && t.isRunning),
    [jobTimers]
  );
  useEffect(() => {
    if (!hasRunningTimer) return;
    const interval = setInterval(() => {
      setJobTimers(prev => {
        let changed = false;
        const next = { ...prev };
        for (const [id, t] of Object.entries(next)) {
          if (t && t.isRunning) {
            next[id] = { ...t, elapsed: Math.floor((Date.now() - t.startTime) / 1000) };
            changed = true;
          }
        }
        if (changed) {
          try {
            localStorage.setItem('xfinity_job_timers', JSON.stringify(next));
          } catch (e) {}
          return next;
        }
        return prev;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [hasRunningTimer]);

  const toggleJobTimer = (orderId) => {
    setJobTimers(prev => {
      const current = prev[orderId];
      let updated;
      if (current && current.isRunning) {
        updated = { ...current, isRunning: false };
      } else if (current && !current.isRunning) {
        const newStart = Date.now() - (current.elapsed * 1000);
        updated = { ...current, startTime: newStart, isRunning: true };
      } else {
        updated = { startTime: Date.now(), elapsed: 0, isRunning: true };
      }
      const next = { ...prev, [orderId]: updated };
      try {
        localStorage.setItem('xfinity_job_timers', JSON.stringify(next));
      } catch (e) {}
      return next;
    });
  };

  const formatTimerDisplay = (seconds = 0) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  // 1. FAST LIVE GPS GEOLOCATION (Single gentle watcher, no redundant calls)
  useEffect(() => {
    if (!navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setUserLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          heading: pos.coords.heading || 0,
          speed: pos.coords.speed || 0
        });
      },
      (err) => console.warn('GPS Notice:', err.message),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  // 2. AUTOMATIC MAPBOX GEOCODING OF MISSING ORDERS (Batched to avoid N× re-renders & N× Travesía calls)
  const attemptedGeocodeIdsRef = useRef(new Set());
  useEffect(() => {
    const missing = activeOrders.filter(
      o => (!o.latitude || !o.longitude) && !attemptedGeocodeIdsRef.current.has(o.id)
    );
    if (missing.length === 0) return;

    let isCancelled = false;

    const runAutoGeocode = async () => {
      const resolvedMap = new Map();
      for (const ord of missing) {
        if (isCancelled) break;
        try {
          const geo = await geocodeAddressWithMapbox(ord.address, ord.city, ord.zip_code);
          if (isCancelled) break;
          attemptedGeocodeIdsRef.current.add(ord.id);
          if (geo && geo.latitude && geo.longitude) {
            const isApprox = Boolean(geo.isApproximate);
            resolvedMap.set(ord.id, { latitude: geo.latitude, longitude: geo.longitude, is_approx_geo: isApprox });

            // NUNCA persistir coordenadas aproximadas/falsas en BD (evita contaminar pines permanentemente)
            if (!isApprox) {
              fetch(`/api/orders/${ord.id}/coords`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ latitude: geo.latitude, longitude: geo.longitude })
              }).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('Auto-geocoding error for order:', ord.id, e.message);
        }
      }

      if (isCancelled || resolvedMap.size === 0) return;

      const applyResolved = (list) => (list || []).map((o) => {
        const hit = resolvedMap.get(o.id);
        return hit ? { ...o, ...hit } : o;
      });

      setLiveOrders(applyResolved);
      if (onUpdateOrders) {
        onUpdateOrders(applyResolved);
      }

      try {
        const cached = JSON.parse(localStorage.getItem('xfinity_cached_orders') || '[]');
        let dirty = false;
        cached.forEach((c) => {
          const hit = resolvedMap.get(c.id);
          if (hit && !hit.is_approx_geo) {
            c.latitude = hit.latitude;
            c.longitude = hit.longitude;
            c.is_approx_geo = false;
            dirty = true;
          }
        });
        if (dirty) {
          localStorage.setItem('xfinity_cached_orders', JSON.stringify(cached));
        }
      } catch (_) {}

      setSelectedOrder((prev) => {
        if (prev && resolvedMap.has(prev.id)) {
          return { ...prev, ...resolvedMap.get(prev.id) };
        }
        return prev;
      });
    };

    runAutoGeocode();

    return () => { isCancelled = true; };
  }, [activeOrders]);

  // Determine Origin Point ("Desde dónde estoy") — reads userLocationRef.current to prevent stale closures on map pins
  const getOriginPoint = (targetOrder) => {
    const liveGps = userLocationRef.current;
    if (liveGps && liveGps.lng && liveGps.lat) {
      return { coords: [liveGps.lng, liveGps.lat], label: 'GPS en vivo' };
    }

    // 2. MODO HISTÓRICO O SIN GPS (Itinerario secuencial teórico):
    const targetIdx = activeOrders.findIndex(o => o.id === targetOrder?.id);

    // Parada 1 o inicio de día: Base Comcast
    if (targetIdx <= 0) {
      return { coords: DEFAULT_LNG_LAT, label: 'Base Comcast' };
    }

    // Paradas siguientes: tramo desde la parada inmediatamente anterior
    const prevOrder = activeOrders[targetIdx - 1];
    if (prevOrder && prevOrder.latitude && prevOrder.longitude) {
      return { 
        coords: [prevOrder.longitude, prevOrder.latitude], 
        label: `Parada ${targetIdx}` 
      };
    }

    return { coords: DEFAULT_LNG_LAT, label: 'Base Comcast' };
  };

  // Helper to fetch and cache shortest route (Mapbox driving-traffic / driving primary + OSRM secondary fallback)
  const fetchShortestRoute = async (startCoords, destCoords, signal, preferTraffic = isViewingToday) => {
    const cacheKey = `${startCoords[0].toFixed(5)},${startCoords[1].toFixed(5)}->${destCoords[0].toFixed(5)},${destCoords[1].toFixed(5)}`;
    if (routeCacheRef.current.has(cacheKey)) {
      return routeCacheRef.current.get(cacheKey);
    }

    // 1. Primary: Mapbox Directions API (uses driving-traffic on today's route for real-time traffic ETA, with driving fallback)
    if (MAPBOX_ACCESS_TOKEN) {
      const profiles = preferTraffic ? ['driving-traffic', 'driving'] : ['driving'];
      for (const profile of profiles) {
        if (signal?.aborted) return null;
        try {
          const dirUrl = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${startCoords[0]},${startCoords[1]};${destCoords[0]},${destCoords[1]}?alternatives=true&overview=full&geometries=geojson&access_token=${MAPBOX_ACCESS_TOKEN}`;
          const res = await fetch(dirUrl, { signal });
          if (res.ok) {
            const data = await res.json();
            if (data.routes && data.routes.length > 0) {
              const parsed = data.routes.map((r, idx) => ({
                index: idx,
                coordinates: r.geometry.coordinates,
                miles: r.distance / 1609.34,
                minutes: Math.max(1, Math.round(r.duration / 60)),
                summary: r.legs?.[0]?.summary || `Vía opción ${idx + 1}`,
                hasLiveTraffic: profile === 'driving-traffic'
              })).sort((a, b) => a.miles - b.miles);

              const result = {
                shortest: parsed[0],
                allRoutes: parsed
              };
              if (routeCacheRef.current.size >= 150) {
                const oldestKey = routeCacheRef.current.keys().next().value;
                routeCacheRef.current.delete(oldestKey);
              }
              routeCacheRef.current.set(cacheKey, result);
              return result;
            }
          }
        } catch (e) {
          if (e.name === 'AbortError' || signal?.aborted) return null;
          console.warn(`Mapbox ${profile} directions note:`, e.message);
        }
      }
    }

    if (signal?.aborted) return null;

    // 2. Secondary Fallback: OSRM Public Routing (Navigates around lakes, highways & long distances seamlessly)
    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${startCoords[0]},${startCoords[1]};${destCoords[0]},${destCoords[1]}?overview=full&geometries=geojson`;
      const res = await fetch(osrmUrl, { signal });
      if (res.ok) {
        const data = await res.json();
        if (data.routes && data.routes.length > 0) {
          const r = data.routes[0];
          const miles = r.distance / 1609.34;
          const minutes = Math.max(1, Math.round(r.duration / 60));
          const result = {
            shortest: {
              index: 0,
              coordinates: r.geometry.coordinates,
              miles,
              minutes,
              summary: r.legs?.[0]?.summary || 'Vía ruta óptima'
            },
            allRoutes: [{
              index: 0,
              coordinates: r.geometry.coordinates,
              miles,
              minutes,
              summary: r.legs?.[0]?.summary || 'Vía ruta óptima'
            }]
          };
          setBoundedRouteCache(cacheKey, result);
          return result;
        }
      }
    } catch (e) {
      if (e.name === 'AbortError' || signal?.aborted) return null;
      console.warn('OSRM directions fallback note:', e.message);
    }

    if (signal?.aborted) return null;

    // 3. Absolute last resort temporary fallback (Do NOT cache permanently so future network attempts can succeed)
    const fallbackMiles = getEstimatedDrivingMiles(startCoords[1], startCoords[0], destCoords[1], destCoords[0]) || 0.8;
    return {
      shortest: {
        index: 0,
        coordinates: [startCoords, destCoords],
        miles: fallbackMiles,
        minutes: Math.max(1, Math.round(fallbackMiles * 2.2)),
        summary: 'Ruta directa'
      },
      allRoutes: []
    };
  };

  // Firma reactiva basada exclusivamente en las coordenadas y orden de las paradas
  const stopsSignature = useMemo(() => {
    return (activeOrders || [])
      .map(o => `${o.id}:${Number(o.latitude || 0).toFixed(4)},${Number(o.longitude || 0).toFixed(4)}:${o.route_order || ''}`)
      .join('|');
  }, [activeOrders]);

  // 3. SMART BACKGROUND PRE-FETCH (Solo al cambiar paradas o al primer lock GPS — nunca en cada tick de watchPosition)
  const hasGpsLock = Boolean(userLocation?.lat && userLocation?.lng);
  useEffect(() => {
    if (!activeOrders || activeOrders.length === 0) return;
    const pendingValid = activeOrders.filter(
      (o) => o.latitude && o.longitude && o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado'
    );
    if (pendingValid.length === 0) return;

    const controller = new AbortController();
    // Pre-cargar máximo las próximas 3 paradas pendientes para respuesta instantánea sin quemar cuota de Mapbox Directions
    const targetsToPrefetch = pendingValid.slice(0, 3);

    const prefetch = async () => {
      for (let i = 0; i < targetsToPrefetch.length; i++) {
        if (controller.signal.aborted) break;
        const target = targetsToPrefetch[i];
        const origin = getOriginPoint(target).coords;
        await fetchShortestRoute(origin, [target.longitude, target.latitude], controller.signal, isViewingToday);
      }
    };

    const timer = setTimeout(prefetch, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [stopsSignature, hasGpsLock, isViewingToday]);

  // Helper to extract the true road midpoint coordinate from a route leg's steps
  const extractLegRoadMidpoint = (leg, fromStop, toStop) => {
    const stepCoords = (leg?.steps || []).flatMap(s => s.geometry?.coordinates || []);
    if (stepCoords.length > 0) {
      return stepCoords[Math.floor(stepCoords.length / 2)];
    }
    return [
      (Number(fromStop.longitude) + Number(toStop.longitude)) / 2,
      (Number(fromStop.latitude) + Number(toStop.latitude)) / 2
    ];
  };

  // Compute multi-stop sequence route for the whole day in light sky blue (#38bdf8)
  const updateTravesiaRoute = async (sequenceList) => {
    const list = sequenceList || activeOrders;
    if (!list || list.length === 0) {
      setTravesiaLegs([]);
      setTravesiaSummary({ totalMiles: 0, totalMinutes: 0 });
      travesiaGeometryRef.current = [];
      const map = mapInstanceRef.current;
      if (map && map.getSource('route-travesia')) {
        map.getSource('route-travesia').setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: [] }
        });
      }
      travesiaBadgeMarkersRef.current.forEach(m => m.remove());
      travesiaBadgeMarkersRef.current = [];
      return;
    }

    const validStops = list.filter(o => o.latitude && o.longitude);
    if (validStops.length === 0) {
      setTravesiaLegs([]);
      setTravesiaSummary({ totalMiles: 0, totalMinutes: 0 });
      travesiaGeometryRef.current = [];
      return;
    }

    // Sequence starts from workday Point A (if mid-day with Stop #1 already done) or live GPS -> Stop 1 -> Stop 2...
    const sequenceStops = [];
    const liveGps = userLocationRef.current;
    const firstStopCompleted = validStops[0]?.status === 'Completado';
    if (firstStopCompleted && workday?.start_latitude && workday?.start_longitude) {
      sequenceStops.push({
        id: 'start-workday-origin',
        latitude: Number(workday.start_latitude),
        longitude: Number(workday.start_longitude),
        isCurrentGps: true,
        address: workday.start_address || 'Inicio de jornada'
      });
    } else if (liveGps && liveGps.lng && liveGps.lat && validStops.length > 0) {
      sequenceStops.push({
        id: 'start-current-gps',
        latitude: liveGps.lat,
        longitude: liveGps.lng,
        isCurrentGps: true,
        address: 'Ubicación actual'
      });
    }
    sequenceStops.push(...validStops);

    if (sequenceStops.length < 2) {
      setTravesiaLegs([]);
      setTravesiaSummary({ totalMiles: 0, totalMinutes: 0 });
      travesiaGeometryRef.current = [];
      const map = mapInstanceRef.current;
      if (map && map.getSource('route-travesia')) {
        map.getSource('route-travesia').setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: [] }
        });
      }
      return;
    }

    const coordsStr = sequenceStops.map(o => `${Number(o.longitude).toFixed(4)},${Number(o.latitude).toFixed(4)}`).join(';');
    const cacheKey = `travesia:${coordsStr}`;

    if (routeCacheRef.current.has(cacheKey)) {
      const cached = routeCacheRef.current.get(cacheKey);
      setTravesiaLegs(cached.legs);
      setTravesiaSummary(cached.summary);
      travesiaGeometryRef.current = cached.coordinates;
      const map = mapInstanceRef.current;
      if (map && map.getSource('route-travesia')) {
        map.getSource('route-travesia').setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: cached.coordinates }
        });
      }
      if (map) {
        renderTravesiaLegBadges(map, cached.legs);
      }
      return;
    }

    if (travesiaAbortControllerRef.current) {
      travesiaAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    travesiaAbortControllerRef.current = controller;

    // 1. Primary Attempt: Mapbox Multi-Stop Directions API (up to 25 waypoints, with live traffic on Today)
    if (MAPBOX_ACCESS_TOKEN && sequenceStops.length <= 25) {
      const profiles = isViewingToday ? ['driving-traffic', 'driving'] : ['driving'];
      for (const profile of profiles) {
        if (controller.signal.aborted) return;
        try {
          const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${coordsStr}?overview=full&geometries=geojson&steps=true&access_token=${MAPBOX_ACCESS_TOKEN}`;
          const res = await fetch(url, { signal: controller.signal });
          if (res.ok) {
            const data = await res.json();
            if (data.routes && data.routes[0]) {
              const r = data.routes[0];
              const coordinates = r.geometry.coordinates;
              const totalMiles = r.distance / 1609.34;
              const totalMinutes = Math.max(1, Math.round(r.duration / 60));
              const hasGpsStart = Boolean(sequenceStops[0]?.isCurrentGps);
              const legs = (r.legs || []).map((leg, idx) => ({
                fromOrder: sequenceStops[idx],
                toOrder: sequenceStops[idx + 1],
                fromIndex: hasGpsStart ? (idx === 0 ? -1 : idx - 1) : idx,
                toIndex: hasGpsStart ? idx : idx + 1,
                isFromGps: hasGpsStart && idx === 0,
                miles: leg.distance / 1609.34,
                minutes: Math.max(1, Math.round(leg.duration / 60)),
                midCoord: extractLegRoadMidpoint(leg, sequenceStops[idx], sequenceStops[idx + 1])
              }));

              const result = {
                coordinates,
                legs,
                summary: { totalMiles, totalMinutes }
              };

              setBoundedRouteCache(cacheKey, result);
              setTravesiaLegs(legs);
              setTravesiaSummary({ totalMiles, totalMinutes });
              travesiaGeometryRef.current = coordinates;

              const map = mapInstanceRef.current;
              if (map && map.getSource('route-travesia')) {
                map.getSource('route-travesia').setData({
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'LineString', coordinates }
                });
              }
              if (map) {
                renderTravesiaLegBadges(map, legs);
              }
              return;
            }
          }
        } catch (e) {
          if (e.name === 'AbortError' || controller.signal.aborted) return;
          console.warn(`Mapbox travesia (${profile}) directions note:`, e.message);
        }
      }
    }

    if (controller.signal.aborted) return;

    // 2. Secondary Attempt: OSRM Multi-Stop Driving API (Free OSM road routing, seamlessly navigates around lakes and highways)
    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson&steps=true`;
      const res = await fetch(osrmUrl, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (data.routes && data.routes[0]) {
          const r = data.routes[0];
          const coordinates = r.geometry.coordinates;
          const totalMiles = r.distance / 1609.34;
          const totalMinutes = Math.max(1, Math.round(r.duration / 60));
          const hasGpsStart = Boolean(sequenceStops[0]?.isCurrentGps);
          const legs = (r.legs || []).map((leg, idx) => ({
            fromOrder: sequenceStops[idx],
            toOrder: sequenceStops[idx + 1],
            fromIndex: hasGpsStart ? (idx === 0 ? -1 : idx - 1) : idx,
            toIndex: hasGpsStart ? idx : idx + 1,
            isFromGps: hasGpsStart && idx === 0,
            miles: leg.distance / 1609.34,
            minutes: Math.max(1, Math.round(leg.duration / 60)),
            midCoord: extractLegRoadMidpoint(leg, sequenceStops[idx], sequenceStops[idx + 1])
          }));

          const result = {
            coordinates,
            legs,
            summary: { totalMiles, totalMinutes }
          };

          setBoundedRouteCache(cacheKey, result);
          setTravesiaLegs(legs);
          setTravesiaSummary({ totalMiles, totalMinutes });
          travesiaGeometryRef.current = coordinates;

          const map = mapInstanceRef.current;
          if (map && map.getSource('route-travesia')) {
            map.getSource('route-travesia').setData({
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates }
            });
          }
          if (map) {
            renderTravesiaLegBadges(map, legs);
          }
          return;
        }
      }
    } catch (e) {
      if (e.name === 'AbortError' || controller.signal.aborted) return;
      console.warn('OSRM multi-stop travesia note:', e.message);
    }

    if (controller.signal.aborted) return;

    // 3. Tertiary Attempt: Leg-by-leg routing fallback (Stitches each pair of stops so a single long or isolated stop never breaks the rest of the day's route)
    try {
      const stitchedCoordinates = [];
      const stitchedLegs = [];
      let accumulatedMiles = 0;
      let accumulatedMinutes = 0;

      const hasGpsStart = Boolean(sequenceStops[0]?.isCurrentGps);
      for (let i = 0; i < sequenceStops.length - 1; i++) {
        if (controller.signal.aborted) return;
        const s1 = sequenceStops[i];
        const s2 = sequenceStops[i + 1];
        const p1 = [s1.longitude, s1.latitude];
        const p2 = [s2.longitude, s2.latitude];
        const legRoute = await fetchShortestRoute(p1, p2, controller.signal);

        if (legRoute && legRoute.shortest && legRoute.shortest.coordinates) {
          const coords = legRoute.shortest.coordinates;
          if (stitchedCoordinates.length > 0 && coords.length > 0) {
            stitchedCoordinates.push(...coords.slice(1));
          } else {
            stitchedCoordinates.push(...coords);
          }
          const legMiles = legRoute.shortest.miles;
          const legMinutes = legRoute.shortest.minutes;
          accumulatedMiles += legMiles;
          accumulatedMinutes += legMinutes;
          const midCoord = coords.length > 0
            ? coords[Math.floor(coords.length / 2)]
            : [(Number(s1.longitude) + Number(s2.longitude)) / 2, (Number(s1.latitude) + Number(s2.latitude)) / 2];

          stitchedLegs.push({
            fromOrder: s1,
            toOrder: s2,
            fromIndex: hasGpsStart ? (i === 0 ? -1 : i - 1) : i,
            toIndex: hasGpsStart ? i : i + 1,
            isFromGps: hasGpsStart && i === 0,
            miles: legMiles,
            minutes: legMinutes,
            midCoord
          });
        }
      }

      if (stitchedCoordinates.length >= 2 && !controller.signal.aborted) {
        const result = {
          coordinates: stitchedCoordinates,
          legs: stitchedLegs,
          summary: { totalMiles: accumulatedMiles, totalMinutes: accumulatedMinutes }
        };

        setBoundedRouteCache(cacheKey, result);
        setTravesiaLegs(stitchedLegs);
        setTravesiaSummary({ totalMiles: accumulatedMiles, totalMinutes: accumulatedMinutes });
        travesiaGeometryRef.current = stitchedCoordinates;

        const map = mapInstanceRef.current;
        if (map && map.getSource('route-travesia')) {
          map.getSource('route-travesia').setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: stitchedCoordinates }
          });
        }
        if (map) {
          renderTravesiaLegBadges(map, stitchedLegs);
        }
        return;
      }
    } catch (legErr) {
      if (legErr.name === 'AbortError' || controller.signal.aborted) return;
      console.warn('Leg-by-leg routing note:', legErr.message);
    }

    if (controller.signal.aborted) return;

    // 4. Absolute Last Resort Fallback (Only reached if all three routing systems fail and request wasn't cancelled)
    let totalMilesFallback = 0;
    const fallbackCoordinates = validStops.map(o => [o.longitude, o.latitude]);
    const fallbackLegs = [];
    for (let i = 0; i < validStops.length - 1; i++) {
      const s1 = validStops[i];
      const s2 = validStops[i + 1];
      const miles = getEstimatedDrivingMiles(s1.latitude, s1.longitude, s2.latitude, s2.longitude) || 1.0;
      const minutes = Math.max(1, Math.round(miles * 2.2));
      totalMilesFallback += miles;
      fallbackLegs.push({
        fromOrder: s1,
        toOrder: s2,
        fromIndex: i,
        toIndex: i + 1,
        miles,
        minutes,
        midCoord: [(Number(s1.longitude) + Number(s2.longitude)) / 2, (Number(s1.latitude) + Number(s2.latitude)) / 2]
      });
    }
    const fallbackSummary = {
      totalMiles: totalMilesFallback,
      totalMinutes: Math.max(1, Math.round(totalMilesFallback * 2.2))
    };
    setTravesiaLegs(fallbackLegs);
    setTravesiaSummary(fallbackSummary);
    travesiaGeometryRef.current = fallbackCoordinates;
    const map = mapInstanceRef.current;
    if (map && map.getSource('route-travesia')) {
      map.getSource('route-travesia').setData({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: fallbackCoordinates }
      });
    }
    if (map) {
      renderTravesiaLegBadges(map, fallbackLegs);
    }
  };

  // Render subtle floating badges on the map along each travesía leg (positioned directly on road curve)
  const renderTravesiaLegBadges = (map, legs) => {
    if (!map) return;
    // Clear previous travesía leg badges
    travesiaBadgeMarkersRef.current.forEach(m => m.remove());
    travesiaBadgeMarkersRef.current = [];

    if (!legs || legs.length === 0) return;

    legs.forEach((leg) => {
      const { fromOrder, toOrder, minutes, miles, fromIndex, toIndex, isFromGps, midCoord } = leg;
      if (!fromOrder?.latitude || !fromOrder?.longitude || !toOrder?.latitude || !toOrder?.longitude) return;

      // Skip large highway badge from distant GPS to keep town view clean
      if (isFromGps && miles > 25) return;

      const badgeLngLat = (Array.isArray(midCoord) && midCoord.length === 2 && !isNaN(midCoord[0]) && !isNaN(midCoord[1]))
        ? midCoord
        : [
            (Number(fromOrder.longitude) + Number(toOrder.longitude)) / 2,
            (Number(fromOrder.latitude) + Number(toOrder.latitude)) / 2
          ];

      const legBadgeEl = document.createElement('div');
      legBadgeEl.className = 'apple-travesia-leg-badge';
      const labelText = isFromGps ? `Al primer trabajo: ${minutes} min (~${miles.toFixed(1)} mi)` : `De #${fromIndex + 1} a #${toIndex + 1}: ${minutes} min (~${miles.toFixed(1)} mi)`;
      legBadgeEl.title = `${labelText}. Toca para seleccionar.`;
      legBadgeEl.innerHTML = `
        <span class="leg-time">+${minutes} min</span>
        <span class="leg-dot">•</span>
        <span class="leg-dist">${miles.toFixed(1)} mi</span>
      `;

      legBadgeEl.onclick = (e) => {
        e.stopPropagation();
        handleSelectJob(toOrder);
      };

      const legMarker = new mapboxgl.Marker({ element: legBadgeEl, anchor: 'center' })
        .setLngLat(badgeLngLat)
        .addTo(map);

      travesiaBadgeMarkersRef.current.push(legMarker);
    });
  };

  // Actualiza la travesía completa de todo el día al cambiar paradas o al adquirir señal GPS inicial
  useEffect(() => {
    updateTravesiaRoute(activeOrders);
  }, [stopsSignature, hasGpsLock, isViewingToday]);

  // Helper to get driving time and distance for each stop in sequence
  const getLegInfoForOrder = (order, indexInList) => {
    if (!order) return null;
    if (indexInList === 0) {
      if (activeRouteInfo && String(selectedOrder?.id) === String(order.id)) {
        const durationFormatted = formatRouteDuration(activeRouteInfo.minutes, false);
        return {
          minutes: activeRouteInfo.minutes,
          miles: activeRouteInfo.miles,
          text: `A ${durationFormatted} (${activeRouteInfo.miles.toFixed(1)} mi) de tu ubicación`,
          shortText: `A ${durationFormatted}`,
          isFirst: true
        };
      }
      const gpsLeg = travesiaLegs.find(l => l.isFromGps && String(l.toOrder?.id) === String(order.id));
      if (gpsLeg) {
        const durationFormatted = formatRouteDuration(gpsLeg.minutes, false);
        return {
          minutes: gpsLeg.minutes,
          miles: gpsLeg.miles,
          text: `A ${durationFormatted} (${gpsLeg.miles.toFixed(1)} mi) de tu ubicación`,
          shortText: `A ${durationFormatted}`,
          isFirst: true
        };
      }
      if (order.latitude && order.longitude) {
        const startCoord = (userLocation && userLocation.lat && userLocation.lng)
          ? { lat: userLocation.lat, lng: userLocation.lng }
          : { lat: DEFAULT_LNG_LAT[1], lng: DEFAULT_LNG_LAT[0] };
        const miles = getEstimatedDrivingMiles(startCoord.lat, startCoord.lng, order.latitude, order.longitude) || 2.5;
        const minutes = Math.max(1, Math.round(miles * 2.2));
        const durationFormatted = formatRouteDuration(minutes, false);
        return {
          minutes,
          miles,
          text: `A ${durationFormatted} (${miles.toFixed(1)} mi) de tu ubicación`,
          shortText: `A ${durationFormatted}`,
          isFirst: true
        };
      }
      return {
        text: 'Punto de partida',
        shortText: 'Punto 1',
        isFirst: true
      };
    }

    const hasGpsOffset = travesiaLegs[0]?.isFromGps ? 1 : 0;
    const leg = travesiaLegs.find(l => !l.isFromGps && String(l.toOrder?.id) === String(order.id)) || travesiaLegs[indexInList - 1 + hasGpsOffset];
    if (leg) {
      const prevStopNum = indexInList; // 1-based previous stop number
      const durationFormatted = formatRouteDuration(leg.minutes, false);
      return {
        minutes: leg.minutes,
        miles: leg.miles,
        prevStopNum,
        text: `+${durationFormatted} (${leg.miles.toFixed(1)} mi) de #${prevStopNum}`,
        shortText: `+${durationFormatted}`,
        isFirst: false
      };
    }

    const prevOrder = (tempOrdersList.length > 0 ? tempOrdersList : activeOrders)[indexInList - 1];
    if (prevOrder && prevOrder.latitude && prevOrder.longitude && order.latitude && order.longitude) {
      const miles = getEstimatedDrivingMiles(prevOrder.latitude, prevOrder.longitude, order.latitude, order.longitude) || 1.8;
      const minutes = Math.max(1, Math.round(miles * 2.2));
      const durationFormatted = formatRouteDuration(minutes, false);
      return {
        minutes,
        miles,
        prevStopNum: indexInList,
        text: `+${durationFormatted} (${miles.toFixed(1)} mi) de #${indexInList}`,
        shortText: `+${durationFormatted}`,
        isFirst: false
      };
    }

    const durationFormatted = formatRouteDuration(8, false);
    return {
      minutes: 8,
      miles: 3.0,
      prevStopNum: indexInList,
      text: `~${durationFormatted} de #${indexInList}`,
      shortText: `~${durationFormatted}`,
      isFirst: false
    };
  };

  // 4. SELECT A JOB: INSTANTLY DRAWS ROUTE (NO BLANK TIME)
  const handleSelectJob = async (order) => {
    if (!order) return;
    let target = order;
    setSelectedRouteIdx(0);

    // If target doesn't have coordinates, geocode first
    if (!target.latitude || !target.longitude) {
      const geo = await geocodeAddressWithMapbox(target.address, target.city, target.zip_code);
      if (geo && geo.latitude && geo.longitude) {
        const isApprox = Boolean(geo.isApproximate);
        target = { ...target, latitude: geo.latitude, longitude: geo.longitude, is_approx_geo: isApprox };
        target.latitude = geo.latitude;
        target.longitude = geo.longitude;
        target.is_approx_geo = isApprox;

        if (!isApprox) {
          const patchCoords = (list) => (list || []).map((o) =>
            o.id === target.id ? { ...o, latitude: geo.latitude, longitude: geo.longitude, is_approx_geo: false } : o
          );
          setLiveOrders(patchCoords);
          if (onUpdateOrders) onUpdateOrders(patchCoords);
          fetch(`/api/orders/${target.id}/coords`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ latitude: geo.latitude, longitude: geo.longitude })
          }).catch(() => {});
        }
      }
    }

    userHasPannedMapRef.current = false;
    setIsUserPanned(false);
    framedOrderIdRef.current = target.id;
    setSelectedOrder(target);

    // INSTANT ROUTE RENDER: Check cache right now (0 ms!); if cache misses, draw immediate preview and let Effect #6 perform the single authoritative Mapbox Directions fetch (zero double-fire!)
    const map = mapInstanceRef.current;
    if (map && target.latitude && target.longitude) {
      const { coords: startCoords } = getOriginPoint(target);
      const destCoords = [target.longitude, target.latitude];
      const cacheKey = `${startCoords[0].toFixed(5)},${startCoords[1].toFixed(5)}->${destCoords[0].toFixed(5)},${destCoords[1].toFixed(5)}`;

      if (routeCacheRef.current.has(cacheKey)) {
        const cached = routeCacheRef.current.get(cacheKey);
        setActiveRouteInfo(cached.shortest);
        setAvailableRoutes(cached.allRoutes);
        activeRouteGeometryRef.current = cached.shortest.coordinates || [];

        if (map.getSource('route-nav')) {
          map.getSource('route-nav').setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: cached.shortest.coordinates }
          });
        }
      } else {
        // Immediate guidance preview; Effect #6 fetches the real road route once with AbortController
        const estMiles = getEstimatedDrivingMiles(startCoords[1], startCoords[0], destCoords[1], destCoords[0]) || 0.8;
        const estMinutes = Math.max(1, Math.round(estMiles * 2.2));
        activeRouteGeometryRef.current = [startCoords, destCoords];
        setActiveRouteInfo({
          index: 0,
          coordinates: [startCoords, destCoords],
          miles: estMiles,
          minutes: estMinutes,
          summary: target.city || 'Calculando ruta...'
        });
        setAvailableRoutes([]);

        if (map.getSource('route-nav')) {
          map.getSource('route-nav').setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: [startCoords, destCoords] }
          });
        }
      }

      map.flyTo({
        center: [target.longitude, target.latitude],
        zoom: 15.5,
        pitch: is3DMode ? 50 : 0,
        essential: true
      });
    } else {
      activeRouteGeometryRef.current = [];
      lastRequestedRouteRef.current = '';
      setActiveRouteInfo(null);
      setAvailableRoutes([]);
    }
  };

  // NEXT / PREVIOUS STOP NAVIGATION
  const handleNextJob = () => {
    if (!activeOrders || activeOrders.length === 0) return;
    const currentIdx = selectedOrder ? activeOrders.findIndex(o => o.id === selectedOrder.id) : -1;
    const nextIdx = (currentIdx + 1) % activeOrders.length;
    handleSelectJob(activeOrders[nextIdx]);
  };

  const handlePrevJob = () => {
    if (!activeOrders || activeOrders.length === 0) return;
    const currentIdx = selectedOrder ? activeOrders.findIndex(o => o.id === selectedOrder.id) : 0;
    const prevIdx = (currentIdx - 1 + activeOrders.length) % activeOrders.length;
    handleSelectJob(activeOrders[prevIdx]);
  };

  // INITIALIZE / UPDATE SELECTION ON DAY OR TARGET CHANGE
  useEffect(() => {
    if (activeOrders.length === 0) {
      setSelectedOrder(null);
      setActiveRouteInfo(null);
      setAvailableRoutes([]);
      setTravesiaLegs([]);
      setTravesiaSummary({ totalMiles: 0, totalMinutes: 0 });
      lastRequestedRouteRef.current = '';
      activeRouteGeometryRef.current = [];
      travesiaGeometryRef.current = [];

      // Clean all map polyline sources and badges immediately
      const map = mapInstanceRef.current;
      if (map) {
        if (map.getSource('route-nav')) {
          map.getSource('route-nav').setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: [] }
          });
        }
        if (map.getSource('route-travesia')) {
          map.getSource('route-travesia').setData({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: [] }
          });
        }
        routeBadgeMarkersRef.current.forEach(m => m.remove());
        routeBadgeMarkersRef.current = [];
        travesiaBadgeMarkersRef.current.forEach(m => m.remove());
        travesiaBadgeMarkersRef.current = [];
      }
      return;
    }

    if (targetFocusOrderId) {
      const match = activeOrders.find(o => o.id === targetFocusOrderId);
      if (match) {
        handleSelectJob(match);
        if (onClearTargetFocus) onClearTargetFocus();
        return;
      }
    }

    if (!selectedOrder || !activeOrders.some(o => o.id === selectedOrder.id)) {
      const firstPending = activeOrders.find(o => o.status === 'Pendiente');
      const initial = firstPending || activeOrders[0];
      handleSelectJob(initial);
    } else {
      const current = activeOrders.find(o => o.id === selectedOrder.id);
      if (current) {
        const wasPending = selectedOrder.status !== 'Completado' && selectedOrder.status !== 'No Realizado';
        const isNowDone = current.status === 'Completado' || current.status === 'No Realizado' || current.status === 'Cancelado';

        setSelectedOrder(current);

        // Si este trabajo acaba de completarse o cancelarse, avanzar automáticamente a la siguiente parada pendiente en la ruta
        if (wasPending && isNowDone) {
          const currentIdx = activeOrders.findIndex(o => o.id === current.id);
          let nextJob = null;
          if (currentIdx >= 0) {
            for (let i = currentIdx + 1; i < activeOrders.length; i++) {
              if (activeOrders[i].status !== 'Completado' && activeOrders[i].status !== 'No Realizado') {
                nextJob = activeOrders[i];
                break;
              }
            }
            if (!nextJob) {
              for (let i = 0; i < currentIdx; i++) {
                if (activeOrders[i].status !== 'Completado' && activeOrders[i].status !== 'No Realizado') {
                  nextJob = activeOrders[i];
                  break;
                }
              }
            }
          }
          if (nextJob) {
            handleSelectJob(nextJob);
          }
        }
      }
    }
  }, [activeOrders, targetFocusOrderId]);

  // Apply Professional Dark Styling (visible high-contrast streets, emerald parks and deep blue water)
  const applyCustomMapStyling = (map) => {
    if (!map) return;
    const current = mapThemeRef.current;
    const isDark = current === 'dark' || current === 'apple_dark' || current === 'night';
    if (!isDark) return;

    try {
      // 1. Dark navy slate background (exact match with photo)
      if (map.getLayer('land')) {
        map.setPaintProperty('land', 'background-color', '#1b242f');
      }
      if (map.getLayer('background')) {
        map.setPaintProperty('background', 'background-color', '#1b242f');
      }

      // 2. High-contrast visible roads (clear slate-blue street grid)
      if (map.getLayer('road-simple')) {
        map.setPaintProperty('road-simple', 'line-color', [
          'match',
          ['get', 'class'],
          ['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link'],
          '#6a829e',
          ['secondary', 'secondary_link', 'tertiary', 'tertiary_link'],
          '#5a708a',
          ['street', 'street_limited'],
          '#425468',
          /* fallback / path / service */
          '#3a4a5c'
        ]);

        map.setPaintProperty('road-simple', 'line-width', [
          'interpolate',
          ['exponential', 1.5],
          ['zoom'],
          10, [
            'match',
            ['get', 'class'],
            ['motorway', 'trunk', 'primary'], 1.8,
            ['secondary', 'tertiary'], 1.2,
            0.8
          ],
          13, [
            'match',
            ['get', 'class'],
            ['motorway', 'trunk', 'primary'], 3.0,
            ['secondary', 'tertiary'], 2.2,
            ['street', 'street_limited'], 1.4,
            0.9
          ],
          16, [
            'match',
            ['get', 'class'],
            ['motorway', 'trunk', 'primary'], 9.0,
            ['secondary', 'tertiary'], 7.0,
            ['street', 'street_limited'], 5.0,
            3.0
          ]
        ]);
      }

      if (map.getLayer('bridge-simple')) {
        map.setPaintProperty('bridge-simple', 'line-color', [
          'match',
          ['get', 'class'],
          ['motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link'],
          '#6a829e',
          ['secondary', 'secondary_link', 'tertiary', 'tertiary_link'],
          '#5a708a',
          '#425468'
        ]);
      }

      // 3. Vibrant rich forest green parks & golf clubs (e.g. Evanston Golf Club)
      if (map.getLayer('landuse')) {
        map.setPaintProperty('landuse', 'fill-color', [
          'match',
          ['get', 'class'],
          ['park', 'pitch', 'cemetery', 'national_park', 'grass', 'wood', 'scrub', 'golf', 'agriculture'],
          '#184533',
          '#1f2a37'
        ]);
        map.setPaintProperty('landuse', 'fill-opacity', 0.95);
      }
      if (map.getLayer('national-park')) {
        map.setPaintProperty('national-park', 'fill-color', '#184533');
        map.setPaintProperty('national-park', 'fill-opacity', 0.95);
      }

      // 4. Subtle dark building footprints
      if (map.getLayer('building')) {
        map.setPaintProperty('building', 'fill-color', '#1d2734');
        map.setPaintProperty('building', 'fill-outline-color', '#263445');
        map.setPaintProperty('building', 'fill-opacity', 0.5);
      }

      // 5. Deep navy water bodies
      if (map.getLayer('water')) {
        map.setPaintProperty('water', 'fill-color', '#142a3e');
      }
      if (map.getLayer('waterway')) {
        map.setPaintProperty('waterway', 'line-color', '#142a3e');
      }

      // 6. Crisp white street labels with dark halo
      if (map.getLayer('road-label-simple')) {
        map.setPaintProperty('road-label-simple', 'text-color', '#ffffff');
        map.setPaintProperty('road-label-simple', 'text-halo-color', '#141d27');
        map.setPaintProperty('road-label-simple', 'text-halo-width', 2);
      }

      // 7. Natural labels with soft emerald green text (Evanston Golf Club)
      if (map.getLayer('natural-point-label')) {
        map.setPaintProperty('natural-point-label', 'text-color', '#4ade80');
        map.setPaintProperty('natural-point-label', 'text-halo-color', '#13281d');
        map.setPaintProperty('natural-point-label', 'text-halo-width', 1.5);
      }
      if (map.getLayer('natural-line-label')) {
        map.setPaintProperty('natural-line-label', 'text-color', '#4ade80');
        map.setPaintProperty('natural-line-label', 'text-halo-color', '#13281d');
        map.setPaintProperty('natural-line-label', 'text-halo-width', 1.5);
      }
      if (map.getLayer('poi-label')) {
        map.setPaintProperty('poi-label', 'text-color', '#cbd5e1');
        map.setPaintProperty('poi-label', 'text-halo-color', '#141d27');
        map.setPaintProperty('poi-label', 'text-halo-width', 1.5);
      }

      // 8. OpenFreeMap Vector Street & Terrain Overrides (exact navy dark palette match)
      if (map.getLayer('highway_minor')) {
        map.setPaintProperty('highway_minor', 'line-color', '#425468');
        map.setPaintProperty('highway_minor', 'line-opacity', 0.95);
        map.setPaintProperty('highway_minor', 'line-width', [
          'interpolate', ['exponential', 1.55], ['zoom'],
          10, 0.8,
          13, 1.6,
          16, 4.0
        ]);
      }
      if (map.getLayer('highway_major_inner')) {
        map.setPaintProperty('highway_major_inner', 'line-color', '#5a708a');
        map.setPaintProperty('highway_major_inner', 'line-width', [
          'interpolate', ['exponential', 1.3], ['zoom'],
          10, 1.6,
          13, 2.8,
          16, 6.0
        ]);
      }
      if (map.getLayer('highway_major_casing')) {
        map.setPaintProperty('highway_major_casing', 'line-color', '#2d3b4d');
      }
      if (map.getLayer('highway_motorway_inner')) {
        map.setPaintProperty('highway_motorway_inner', 'line-color', '#6a829e');
        map.setPaintProperty('highway_motorway_inner', 'line-width', [
          'interpolate', ['exponential', 1.4], ['zoom'],
          10, 2.2,
          13, 3.8,
          16, 8.0
        ]);
      }
      if (map.getLayer('highway_motorway_casing')) {
        map.setPaintProperty('highway_motorway_casing', 'line-color', '#222f3e');
      }
      if (map.getLayer('landuse_park')) {
        map.setPaintProperty('landuse_park', 'fill-color', '#184533');
      }
      if (map.getLayer('landcover_wood')) {
        map.setPaintProperty('landcover_wood', 'fill-color', '#184533');
      }
      if (map.getLayer('landuse_residential')) {
        map.setPaintProperty('landuse_residential', 'fill-opacity', 0);
      }
      if (map.getLayer('highway_name_other')) {
        map.setPaintProperty('highway_name_other', 'text-color', '#e2e8f0');
        map.setPaintProperty('highway_name_other', 'text-halo-color', '#141d27');
        map.setPaintProperty('highway_name_other', 'text-halo-width', 2);
      }
      if (map.getLayer('highway_name_motorway')) {
        map.setPaintProperty('highway_name_motorway', 'text-color', '#ffffff');
        map.setPaintProperty('highway_name_motorway', 'text-halo-color', '#141d27');
        map.setPaintProperty('highway_name_motorway', 'text-halo-width', 2);
      }
      ['place_other', 'place_suburb', 'place_town', 'place_city', 'place_city_large'].forEach(pid => {
        if (map.getLayer(pid)) {
          map.setPaintProperty(pid, 'text-color', '#94a3b8');
          map.setPaintProperty(pid, 'text-halo-color', '#0f172a');
          map.setPaintProperty(pid, 'text-halo-width', 2);
        }
      });
    } catch (err) {
      console.warn('Map styling adjustment notice:', err);
    }
  };

  // Helper to attach route layers cleanly whenever a style is loaded
  const setupRouteLayers = (map) => {
    if (!map) return;

    // 1. Multi-stop Travesía Route Source & Layers (Light Sky Blue / Alternative Route connecting all stops in sequence)
    if (!map.getSource('route-travesia')) {
      map.addSource('route-travesia', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'LineString',
            coordinates: travesiaGeometryRef.current || []
          }
        }
      });
    }

    if (!map.getLayer('travesia-glow-layer')) {
      map.addLayer({
        id: 'travesia-glow-layer',
        type: 'line',
        source: 'route-travesia',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#38bdf8',
          'line-width': 10,
          'line-opacity': 0.38,
          'line-blur': 2.5
        }
      });
    }

    if (!map.getLayer('travesia-core-layer')) {
      map.addLayer({
        id: 'travesia-core-layer',
        type: 'line',
        source: 'route-travesia',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#38bdf8',
          'line-width': 4.5,
          'line-opacity': 0.9
        }
      });
    }

    // 2. Active Primary Route Source & Layers (Apple Electric Blue)
    if (!map.getSource('route-nav')) {
      map.addSource('route-nav', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: activeRouteGeometryRef.current || [] }
        }
      });
    }

    if (!map.getLayer('route-glow-layer')) {
      map.addLayer({
        id: 'route-glow-layer',
        type: 'line',
        source: 'route-nav',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#007AFF',
          'line-width': 13,
          'line-opacity': 0.35,
          'line-blur': 2
        }
      });
    }

    if (!map.getLayer('route-core-layer')) {
      map.addLayer({
        id: 'route-core-layer',
        type: 'line',
        source: 'route-nav',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': '#007AFF',
          'line-width': 6.5,
          'line-opacity': 0.98
        }
      });
    }

    // Re-feed saved travesia & active route geometry if available (preserves blue route on theme switch & fast initial load!)
    if (travesiaGeometryRef.current && map.getSource('route-travesia')) {
      map.getSource('route-travesia').setData({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: travesiaGeometryRef.current }
      });
    }
    if (activeRouteGeometryRef.current && activeRouteGeometryRef.current.length > 1 && map.getSource('route-nav')) {
      map.getSource('route-nav').setData({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: activeRouteGeometryRef.current }
      });
    }

    applyCustomMapStyling(map);
  };

  // 5. INITIALIZE MAPBOX GL 3D VECTOR MAP
  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (mapInstanceRef.current) return;

    const targetOrder = validOrders[0];
    const initialCenter = targetOrder 
      ? [targetOrder.longitude, targetOrder.latitude] 
      : DEFAULT_LNG_LAT;

    const currentKey = mapThemeRef.current || (actualTheme === 'light' ? 'streets' : 'dark');
    const activeKey = (currentKey === 'apple_dark' || currentKey === 'night') ? 'dark' : currentKey;
    const initialStyleUrl = MAP_THEMES[activeKey]?.style || (actualTheme === 'light' ? MAP_THEMES.streets.style : MAP_THEMES.dark.style);

    const map = new mapboxgl.Map({
      container: mapContainerRef.current,
      style: initialStyleUrl,
      center: initialCenter,
      zoom: 14.5,
      pitch: 45,
      bearing: 0,
      attributionControl: false
    });

    const handleUserInteraction = (e) => {
      // If user directly touched, dragged, or zoomed (not a programmatic camera event)
      if (!e || e.originalEvent) {
        userHasPannedMapRef.current = true;
        setIsUserPanned(true);
        setActiveMapMode('free');
      }
    };

    map.on('dragstart', handleUserInteraction);
    map.on('zoomstart', handleUserInteraction);
    map.on('rotatestart', handleUserInteraction);
    map.on('pitchstart', handleUserInteraction);
    map.on('touchstart', handleUserInteraction);

    map.on('load', () => {
      setupRouteLayers(map);
    });

    map.on('style.load', () => {
      setupRouteLayers(map);
    });

    map.on('error', (e) => {
      console.warn('Mapbox map event notice:', e?.error?.message || e);
    });

    mapInstanceRef.current = map;
    if (typeof window !== 'undefined') window.__mapInstance = map;

    return () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      if (travesiaAbortControllerRef.current) travesiaAbortControllerRef.current.abort();
      map.off('dragstart', handleUserInteraction);
      map.off('zoomstart', handleUserInteraction);
      map.off('rotatestart', handleUserInteraction);
      map.off('pitchstart', handleUserInteraction);
      map.off('touchstart', handleUserInteraction);
      markersRef.current.forEach(m => m.remove());
      markersRef.current = [];
      routeBadgeMarkersRef.current.forEach(m => m.remove());
      routeBadgeMarkersRef.current = [];
      travesiaBadgeMarkersRef.current.forEach(m => m.remove());
      travesiaBadgeMarkersRef.current = [];
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
      }
      if (typeof window !== 'undefined' && window.__mapInstance === map) {
        delete window.__mapInstance;
      }
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // Guarantee Mapbox GL canvas fits perfectly without cutoffs or distortion
  useEffect(() => {
    const handleResize = () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.resize();
      }
    };
    window.addEventListener('resize', handleResize);
    const timer = setTimeout(handleResize, 150);
    return () => {
      window.removeEventListener('resize', handleResize);
      clearTimeout(timer);
    };
  }, []);

  // Handle Changing Map Theme
  const handleChangeTheme = (themeKey) => {
    setMapTheme(themeKey);
    mapThemeRef.current = themeKey;
    try {
      localStorage.setItem('xfinity_map_theme', themeKey);
      if (themeKey === 'satellite') {
        localStorage.setItem('xfinity_map_theme_locked', 'satellite');
      } else {
        localStorage.removeItem('xfinity_map_theme_locked');
      }
    } catch (e) {}
    setShowThemePicker(false);

    const map = mapInstanceRef.current;
    if (map && MAP_THEMES[themeKey]) {
      map.setStyle(MAP_THEMES[themeKey].style);
    }
  };

  // 6. UPDATE MARKERS & ROUTE EXECUTION
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    // Clear previous markers
    markersRef.current.forEach(m => m.remove());
    markersRef.current = [];

    routeBadgeMarkersRef.current.forEach(m => m.remove());
    routeBadgeMarkersRef.current = [];

    travesiaBadgeMarkersRef.current.forEach(m => m.remove());
    travesiaBadgeMarkersRef.current = [];
    if (map && travesiaLegs && travesiaLegs.length > 0) {
      renderTravesiaLegBadges(map, travesiaLegs);
    }

    if (userMarkerRef.current) {
      userMarkerRef.current.remove();
      userMarkerRef.current = null;
    }

    const activeTarget = selectedOrder || validOrders[0];
    const { coords: startCoords } = getOriginPoint(activeTarget);

    // Technician Vehicle Puck (Always stays at actual live GPS position, never jumps to previous stop)
    const techGpsCoords = (userLocation && userLocation.lng && userLocation.lat)
      ? [userLocation.lng, userLocation.lat]
      : DEFAULT_LNG_LAT;

    const userPuckEl = document.createElement('div');
    userPuckEl.className = 'apple-user-puck-mapbox';
    userPuckEl.innerHTML = `
      <div class="apple-user-pulse"></div>
      <div class="apple-user-dot"></div>
    `;

    userMarkerRef.current = new mapboxgl.Marker({ element: userPuckEl, anchor: 'center' })
      .setLngLat(techGpsCoords)
      .addTo(map);

    const bounds = new mapboxgl.LngLatBounds();
    bounds.extend(startCoords);

    // Render ALL Daily Stop Markers simultaneously
    activeOrders.forEach((order, index) => {
      if (!order.latitude || !order.longitude) return;

      const orderLngLat = [order.longitude, order.latitude];
      bounds.extend(orderLngLat);

      const isCompleted = order.status === 'Completado';
      const isCancelled = order.status === 'No Realizado' || order.status === 'Cancelado';
      const isTarget = String(activeTarget?.id) === String(order.id);
      const stopNumber = Number(order.route_order) > 0 ? Number(order.route_order) : (index + 1);

      const markerEl = document.createElement('div');

      if (isTarget) {
        // Destination Marker (con número de parada explícito)
        let destIconStyle = '';
        let destPointerStyle = '';
        if (isCancelled) {
          destIconStyle = 'style="background: linear-gradient(135deg, #f43f5e 0%, #e11d48 100%); box-shadow: 0 4px 16px rgba(225, 29, 72, 0.55), 0 2px 6px rgba(0, 0, 0, 0.4);"';
          destPointerStyle = 'style="border-top-color: #e11d48;"';
        } else if (isCompleted) {
          destIconStyle = 'style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); box-shadow: 0 4px 16px rgba(16, 185, 129, 0.55), 0 2px 6px rgba(0, 0, 0, 0.4);"';
          destPointerStyle = 'style="border-top-color: #059669;"';
        }

        markerEl.className = 'apple-dest-badge cursor-pointer';
        markerEl.innerHTML = `
          <div class="apple-dest-icon flex items-center justify-center font-black text-sm font-mono shadow-xl" ${destIconStyle}>
            ${stopNumber}
          </div>
          <div class="apple-dest-pointer" ${destPointerStyle}></div>
          <div class="apple-dest-label font-bold text-center">
            <span></span>
          </div>
        `;
        const labelSpan = markerEl.querySelector('.apple-dest-label span');
        if (labelSpan) labelSpan.textContent = order.address || 'Destino';
        markerEl.onclick = () => handleSelectJob(order);

        const targetMarker = new mapboxgl.Marker({ element: markerEl, anchor: 'bottom' })
          .setLngLat(orderLngLat)
          .addTo(map);

        markersRef.current.push(targetMarker);
      } else {
        // Numbered Stop Marker for other jobs
        let bg = 'bg-[#FF9500]';
        if (isCompleted) bg = 'bg-[#34C759]';
        else if (isCancelled) bg = 'bg-[#E11D48]'; // Rojo cálido para cancelado en el mapa

        markerEl.className = 'cursor-pointer group flex flex-col items-center';
        markerEl.innerHTML = `
          <div class="w-7 h-7 rounded-full ${bg} border-2 border-white/90 text-white font-black text-xs flex items-center justify-center shadow-lg transition-transform group-hover:scale-125 font-mono">
            ${stopNumber}
          </div>
        `;
        markerEl.onclick = () => handleSelectJob(order);

        const stopMarker = new mapboxgl.Marker({ element: markerEl, anchor: 'center' })
          .setLngLat(orderLngLat)
          .addTo(map);

        markersRef.current.push(stopMarker);
      }
    });

    // Compute or retrieve shortest route
    let routeController = null;
    if (activeTarget && activeTarget.latitude && activeTarget.longitude && startCoords) {
      const destCoords = [activeTarget.longitude, activeTarget.latitude];
      // Usar 3 decimales (~110m) en origen para evitar re-llamar Mapbox por ligero drift GPS al cambiar 3D/tema/fotos
      const startKey = `${startCoords[0].toFixed(3)},${startCoords[1].toFixed(3)}`;
      const destKey = `${destCoords[0].toFixed(4)},${destCoords[1].toFixed(4)}`;
      const routeTargetKey = `${activeTarget.id}:${startKey}->${destKey}:${selectedRouteIdx}`;

      const renderActiveEtaBadge = (routeObj) => {
        routeBadgeMarkersRef.current.forEach(m => m.remove());
        routeBadgeMarkersRef.current = [];
        if (routeObj?.coordinates && routeObj.coordinates.length > 2) {
          const midIdx = Math.floor(routeObj.coordinates.length / 2);
          const midPoint = routeObj.coordinates[midIdx];

          const activeBadgeEl = document.createElement('div');
          activeBadgeEl.className = 'apple-active-route-badge';
          const durationFormatted = formatRouteDuration(routeObj.minutes);
          activeBadgeEl.innerHTML = `
            <div class="eta-main">${durationFormatted}</div>
            <div class="eta-sub">${routeObj.miles.toFixed(1)} mi • Más corta</div>
          `;

          const activeMarker = new mapboxgl.Marker({ element: activeBadgeEl, anchor: 'center' })
            .setLngLat(midPoint)
            .addTo(map);

          routeBadgeMarkersRef.current.push(activeMarker);
        }
      };

      // Si la ruta solicitada ya está calculada hacia el mismo destino, restaurar su geometría + pastilla ETA sin re-pedir a Mapbox
      if (lastRequestedRouteRef.current !== routeTargetKey) {
        lastRequestedRouteRef.current = routeTargetKey;

        if (abortControllerRef.current) {
          abortControllerRef.current.abort();
        }
        routeController = new AbortController();
        abortControllerRef.current = routeController;

        fetchShortestRoute(startCoords, destCoords, routeController.signal).then(routeData => {
          if (!routeData || routeController.signal.aborted || mapInstanceRef.current !== map) return;
          // Ignorar respuestas viejas si el usuario ya cambió de destino
          if (lastRequestedRouteRef.current !== routeTargetKey) return;
          const currentActive = routeData.allRoutes[selectedRouteIdx] || routeData.shortest;
          // Si Mapbox/OSRM no respondieron y solo hay línea directa provisional, permitir reintento en el próximo render
          const isProvisionalStraightLine = (!routeData.allRoutes || routeData.allRoutes.length === 0)
            && Array.isArray(currentActive?.coordinates) && currentActive.coordinates.length <= 2;
          if (isProvisionalStraightLine) {
            lastRequestedRouteRef.current = '';
          }
          activeRouteGeometryRef.current = currentActive.coordinates || [];
          setActiveRouteInfo(currentActive);
          setAvailableRoutes(routeData.allRoutes);

          if (map.getSource('route-nav')) {
            map.getSource('route-nav').setData({
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'LineString',
                coordinates: currentActive.coordinates
              }
            });
          }

          renderActiveEtaBadge(currentActive);
        });
      } else {
        if (activeRouteGeometryRef.current.length > 1 && map.getSource('route-nav')) {
          map.getSource('route-nav').setData({
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: activeRouteGeometryRef.current
            }
          });
        }
        if (activeRouteInfo) {
          renderActiveEtaBadge(activeRouteInfo);
        }
      }
    } else {
      // Clear route lines and badges if no active destination for this date
      lastRequestedRouteRef.current = '';
      activeRouteGeometryRef.current = [];
      travesiaGeometryRef.current = [];
      if (map.getSource('route-nav')) {
        map.getSource('route-nav').setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: [] }
        });
      }
      if (map.getSource('route-travesia')) {
        map.getSource('route-travesia').setData({
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: [] }
        });
      }
      setActiveRouteInfo(null);
      setAvailableRoutes([]);
      setTravesiaLegs([]);
      setTravesiaSummary({ totalMiles: 0, totalMinutes: 0 });
    }

    // Camera Framing with 3D perspective - ONLY when NOT in free exploration and order target changed or initial load
    const isNewOrderTarget = framedOrderIdRef.current !== activeTarget?.id;
    const shouldFrameCamera = !userHasPannedMapRef.current && isNewOrderTarget;

    if (shouldFrameCamera) {
      framedOrderIdRef.current = activeTarget?.id;
      if (activeTarget && activeTarget.latitude && activeTarget.longitude) {
        const targetIdx = activeOrders.findIndex(o => o.id === activeTarget.id);
        const estDist = getEstimatedDrivingMiles(startCoords[1], startCoords[0], activeTarget.latitude, activeTarget.longitude);

        // If target is stop 1 and distance from GPS is far (> 25 miles, e.g. technician checking from home), focus directly on the job area
        if (targetIdx <= 0 && estDist > 25) {
          map.flyTo({
            center: [activeTarget.longitude, activeTarget.latitude],
            zoom: 14.8,
            pitch: is3DMode ? 48 : 0,
            duration: 800
          });
        } else {
          const activeBounds = new mapboxgl.LngLatBounds();
          activeBounds.extend(startCoords);
          activeBounds.extend([activeTarget.longitude, activeTarget.latitude]);

          map.fitBounds(activeBounds, {
            padding: { top: 120, bottom: 280, left: 50, right: 50 },
            pitch: is3DMode ? 48 : 0,
            maxZoom: 15.5,
            duration: 800
          });
        }
      } else if (startCoords) {
        map.flyTo({
          center: startCoords,
          zoom: 13,
          pitch: is3DMode ? 45 : 0,
          essential: true
        });
      }
    }

    // Nota: NO abortar la petición de ruta al re-renderizar (fotos, geocodificación, recarga de órdenes).
    // Abortarla dejaba la línea recta provisional pegada porque el destino seguía siendo el mismo
    // y no se volvía a pedir. Las respuestas viejas se descartan por clave en el .then(); al cambiar
    // de destino la petición anterior sí se aborta arriba (abortControllerRef).
  }, [activeOrders, selectedOrder?.id, selectedOrder?.route_order, selectedOrder?.latitude, selectedOrder?.longitude, is3DMode, mapTheme, selectedRouteIdx, Boolean(userLocation)]);

  // Smoothly move technician GPS vehicle puck on position updates without re-creating markers or moving camera
  useEffect(() => {
    if (userMarkerRef.current && userLocation?.lng && userLocation?.lat) {
      userMarkerRef.current.setLngLat([userLocation.lng, userLocation.lat]);
    }
  }, [userLocation?.lat, userLocation?.lng]);

  // Center on current technician location
  const handleCenterOnMe = () => {
    userHasPannedMapRef.current = false;
    setIsUserPanned(false);
    setActiveMapMode('gps');
    const map = mapInstanceRef.current;
    if (!map) return;
    const target = userLocation ? [userLocation.lng, userLocation.lat] : DEFAULT_LNG_LAT;
    map.flyTo({
      center: target,
      zoom: 16,
      pitch: is3DMode ? 55 : 0,
      bearing: userLocation?.heading || 0,
      essential: true
    });
  };

  // Center on active route overview
  const handleCenterOnRoute = () => {
    userHasPannedMapRef.current = false;
    setIsUserPanned(false);
    setActiveMapMode('route');
    const map = mapInstanceRef.current;
    if (!map) return;
    const bounds = new mapboxgl.LngLatBounds();
    if (userLocation) bounds.extend([userLocation.lng, userLocation.lat]);
    if (selectedOrder?.latitude && selectedOrder?.longitude) {
      bounds.extend([selectedOrder.longitude, selectedOrder.latitude]);
    } else {
      validOrders.forEach(o => bounds.extend([o.longitude, o.latitude]));
    }
    if (!bounds.isEmpty()) {
      map.fitBounds(bounds, {
        padding: { top: 120, bottom: 280, left: 50, right: 50 },
        pitch: is3DMode ? 45 : 0,
        duration: 800,
        maxZoom: 16
      });
    }
  };

  // Toggle 3D / 2D perspective
  const toggle3DView = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const nextMode = !is3DMode;
    setIs3DMode(nextMode);
    map.easeTo({
      pitch: nextMode ? 50 : 0,
      duration: 800
    });
  };

  // OPEN UNIFIED DAY JOBS & TRAVESÍA MODAL
  const handleOpenDayJobsModal = () => {
    setTempOrdersList([...activeOrders]);
    originalManualListRef.current = [...activeOrders];
    let savedMode = 'none';
    try {
      savedMode = localStorage.getItem(`travesia_mode_${activeDate}`) || 'none';
    } catch (_) {}
    const hasRoute = activeOrders.some(o => Number(o.route_order) > 0);
    if (!hasRoute && savedMode !== 'none') {
      savedMode = 'none';
      try {
        localStorage.setItem(`travesia_mode_${activeDate}`, 'none');
      } catch (_) {}
    }
    setOptimizationMode(savedMode);
    setHasOrderChanged(false);
    setOptimizedNotice(null);
    setDragIndex(null);
    setDragOverIndex(null);
    setTouchDragIndex(null);
    setTouchOverIndex(null);
    setShowDayJobsOverlay(true);
  };

  // LIVE APPLY & PERSIST SEQUENCE TO LIVE APP AND BACKEND
  const applyOrdersSequenceLive = async (newSequenceList) => {
    if (!newSequenceList || newSequenceList.length === 0) return;
    const orderedIds = newSequenceList.map(o => o.id);
    const orderMap = new Map();
    orderedIds.forEach((id, idx) => {
      orderMap.set(String(id), idx + 1);
      orderMap.set(Number(id), idx + 1);
    });

    // 1. Instantly update parent React state in App.jsx (0 ms instant re-sort in TodayView & map)
    if (onUpdateOrders) {
      onUpdateOrders(prevOrders => {
        const updated = prevOrders.map(item => {
          const newOrder = orderMap.get(item.id) ?? orderMap.get(String(item.id)) ?? orderMap.get(Number(item.id));
          if (newOrder != null) {
            return { ...item, route_order: newOrder };
          }
          return item;
        });
        return [...updated];
      });
    }

    // 2. Instantly update localStorage cache
    try {
      const cachedStr = localStorage.getItem('xfinity_cached_orders');
      if (cachedStr) {
        const cachedOrders = JSON.parse(cachedStr);
        const updatedCached = cachedOrders.map(item => {
          const newOrder = orderMap.get(item.id) ?? orderMap.get(String(item.id)) ?? orderMap.get(Number(item.id));
          if (newOrder != null) {
            return { ...item, route_order: newOrder };
          }
          return item;
        });
        localStorage.setItem('xfinity_cached_orders', JSON.stringify(updatedCached));
      }
    } catch (e) {
      console.warn('Could not update localStorage cache:', e);
    }

    // 3. Keep selected order updated with its new position
    if (selectedOrder) {
      const refreshed = newSequenceList.find(o => String(o.id) === String(selectedOrder.id));
      if (refreshed) {
        const newOrder = orderMap.get(refreshed.id) ?? orderMap.get(String(refreshed.id));
        setSelectedOrder(prev => ({ ...prev, ...refreshed, route_order: newOrder || prev.route_order }));
      }
    }

    // 4. Invalidate only multi-stop travesía cache; stopsSignature useEffect recalculates travesía once (zero double-fire!)
    for (const key of Array.from(routeCacheRef.current.keys())) {
      if (key.startsWith('travesia:')) {
        routeCacheRef.current.delete(key);
      }
    }

    // 6. Persist to server and await so backend SQLite writes before any refresh
    try {
      const res = await fetch('/api/orders/reorder-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          orderedIds: orderedIds.map(Number),
          orders: newSequenceList.map(o => ({ id: o.id, job_id: o.job_id }))
        })
      });
      if (!res.ok) {
        console.warn('reorder-route returned status:', res.status);
      }
    } catch (e) {
      console.warn('Fetch reorder notice:', e);
    }
  };

  // REORDER HELPER FOR BOTH DRAG & DROP AND BUTTONS
  const reorderTripList = async (fromIndex, toIndex) => {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= tempOrdersList.length || toIndex >= tempOrdersList.length) return;
    const next = [...tempOrdersList];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);

    // Explicitly update route_order property on each item so all components reflect the 1-based order
    const updatedSequence = next.map((ord, idx) => ({
      ...ord,
      route_order: idx + 1
    }));

    setTempOrdersList(updatedSequence);
    setLiveOrders(updatedSequence);
    setHasOrderChanged(true);
    setOptimizationMode('none');
    setOptimizedNotice(null);

    // Apply live immediately to live map and order indicators!
    await applyOrdersSequenceLive(updatedSequence);
  };

  // MOVE STOP UP IN TRAVESÍA (Callable from overlay or map drawer)
  const handleMoveStopUp = async (orderIdOrIndex) => {
    const list = tempOrdersList.length > 0 ? tempOrdersList : activeOrders;
    let fromIndex = list.findIndex(o => String(o.id) === String(orderIdOrIndex));
    if (fromIndex === -1 && typeof orderIdOrIndex === 'number') fromIndex = orderIdOrIndex;
    if (fromIndex <= 0 || fromIndex >= list.length) return;

    const next = [...list];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(fromIndex - 1, 0, moved);
    const updatedSequence = next.map((ord, idx) => ({
      ...ord,
      route_order: idx + 1
    }));

    setTempOrdersList(updatedSequence);
    setLiveOrders(updatedSequence);
    setHasOrderChanged(true);
    setOptimizationMode('none');
    setOptimizedNotice(null);
    await applyOrdersSequenceLive(updatedSequence);
  };

  // MOVE STOP DOWN IN TRAVESÍA (Callable from overlay or map drawer)
  const handleMoveStopDown = async (orderIdOrIndex) => {
    const list = tempOrdersList.length > 0 ? tempOrdersList : activeOrders;
    let fromIndex = list.findIndex(o => String(o.id) === String(orderIdOrIndex));
    if (fromIndex === -1 && typeof orderIdOrIndex === 'number') fromIndex = orderIdOrIndex;
    if (fromIndex < 0 || fromIndex >= list.length - 1) return;

    const next = [...list];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(fromIndex + 1, 0, moved);
    const updatedSequence = next.map((ord, idx) => ({
      ...ord,
      route_order: idx + 1
    }));

    setTempOrdersList(updatedSequence);
    setLiveOrders(updatedSequence);
    setHasOrderChanged(true);
    setOptimizationMode('none');
    setOptimizedNotice(null);
    await applyOrdersSequenceLive(updatedSequence);
  };

  // MOVE DIRECTLY TO TARGET POSITION (1-based, e.g. picking "1" or "4")
  const handleMoveToPosition = async (orderIdOrIndex, targetPosition1Based) => {
    let fromIndex = tempOrdersList.findIndex(o => String(o.id) === String(orderIdOrIndex));
    if (fromIndex === -1 && typeof orderIdOrIndex === 'number') fromIndex = orderIdOrIndex;
    if (fromIndex === -1) return;
    const toIndex = parseInt(targetPosition1Based, 10) - 1;
    if (isNaN(toIndex) || toIndex < 0 || toIndex >= tempOrdersList.length || toIndex === fromIndex) return;
    await reorderTripList(fromIndex, toIndex);
  };

  // HTML5 DESKTOP DRAG & DROP HANDLERS
  const handleDragStart = (e, index) => {
    setDragIndex(index);
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(index));
    } catch (err) {}
  };

  const handleDragOver = (e, index) => {
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch (err) {}
    if (dragOverIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDrop = (e, targetIndex) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== targetIndex) {
      reorderTripList(dragIndex, targetIndex);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  // MOBILE TOUCH-DRAG HANDLERS
  const handleTouchStart = (e, index) => {
    touchStartYRef.current = e.touches[0].clientY;
    touchActiveIndexRef.current = index;
    setTouchDragIndex(index);
    setTouchOverIndex(index);
  };

  const handleTouchMove = (e) => {
    if (touchActiveIndexRef.current === null) return;
    const touch = e.touches[0];
    const el = document.elementFromPoint(touch.clientX, touch.clientY);
    const rowEl = el ? el.closest('[data-stop-idx]') : null;
    if (rowEl) {
      const targetIdx = parseInt(rowEl.getAttribute('data-stop-idx'), 10);
      if (!isNaN(targetIdx) && targetIdx !== touchOverIndex) {
        setTouchOverIndex(targetIdx);
      }
    }
  };

  const handleTouchEnd = () => {
    if (touchActiveIndexRef.current !== null && touchOverIndex !== null && touchActiveIndexRef.current !== touchOverIndex) {
      reorderTripList(touchActiveIndexRef.current, touchOverIndex);
    }
    touchStartYRef.current = null;
    touchActiveIndexRef.current = null;
    setTouchDragIndex(null);
    setTouchOverIndex(null);
  };

  // TOGGLE AUTO-OPTIMIZATION: NEAREST FIRST VS FURTHEST FIRST OR RETURN TO MANUAL
  const handleToggleOptimization = async (targetMode) => {
    // If the clicked optimization mode is already active, DESELECT IT and revert to manual
    if (optimizationMode === targetMode) {
      setOptimizationMode('none');
      try {
        localStorage.setItem(`travesia_mode_${activeDate}`, 'none');
      } catch (_) {}
      setOptimizedNotice(null);
      if (originalManualListRef.current && originalManualListRef.current.length > 0) {
        setTempOrdersList([...originalManualListRef.current]);
        setLiveOrders([...originalManualListRef.current]);
        await applyOrdersSequenceLive(originalManualListRef.current);
        const firstStop = originalManualListRef.current.find(o => o.status === 'Pendiente') || originalManualListRef.current[0];
        if (firstStop) {
          handleSelectJob(firstStop);
        }
      }
      return;
    }

    // Save initial manual order if switching from 'none'
    if (optimizationMode === 'none') {
      originalManualListRef.current = [...tempOrdersList];
    }

    const origin = userLocation || { lat: DEFAULT_LNG_LAT[1], lng: DEFAULT_LNG_LAT[0] };
    const beforeMiles = calculateTotalTripMiles(tempOrdersList, origin, routeCacheRef.current);

    // Organiza las paradas pendientes respetando los trabajos ya completados/cancelados al inicio
    const newSequence = optimizeStopsSequence(tempOrdersList, origin, targetMode, routeCacheRef.current);

    const afterMiles = calculateTotalTripMiles(newSequence, origin, routeCacheRef.current);
    const saved = Math.max(0, beforeMiles - afterMiles);

    setOptimizationMode(targetMode);
    try {
      localStorage.setItem(`travesia_mode_${activeDate}`, targetMode);
    } catch (_) {}
    setTempOrdersList(newSequence);
    setLiveOrders(newSequence);
    setHasOrderChanged(true);
    setOptimizedNotice({
      mode: targetMode,
      savedMiles: saved.toFixed(1),
      totalMiles: afterMiles.toFixed(1),
      savedMinutes: Math.round(saved * 2.2)
    });

    // Apply live immediately to live map and state!
    await applyOrdersSequenceLive(newSequence);

    // Seleccionar automáticamente el ítem #1 de la nueva secuencia organizada
    const firstStop = newSequence.find(o => o.status === 'Pendiente') || newSequence[0];
    if (firstStop) {
      handleSelectJob(firstStop);
    }
  };

  const handleAutoOptimizeTrip = () => handleToggleOptimization('nearest');

  // SAVE AND APPLY REORDERED TRAVESÍA
  const handleSaveTripOrder = async () => {
    if (tempOrdersList.length === 0) return;
    setIsSavingTrip(true);
    try {
      const finalSequence = tempOrdersList.map((ord, idx) => ({
        ...ord,
        route_order: idx + 1
      }));
      if (hasOrderChanged) {
        setLiveOrders(finalSequence);
        await applyOrdersSequenceLive(finalSequence);
        if (onOrderUpdated) await onOrderUpdated();
      }
      setHasOrderChanged(false);
      try {
        localStorage.setItem(`travesia_mode_${activeDate}`, optimizationMode);
      } catch (_) {}
      setShowDayJobsOverlay(false);

      // Seleccionar automáticamente el ítem número 1 de la nueva ruta organizada
      const firstStop = finalSequence.find(o => o.status === 'Pendiente') || finalSequence[0];
      if (firstStop) {
        handleSelectJob(firstStop);
      }
    } catch (err) {
      console.error('Error guardando travesía:', err);
      if (onOrderUpdated) await onOrderUpdated();
      setHasOrderChanged(false);
      setShowDayJobsOverlay(false);
      const fallbackStop = tempOrdersList.find(o => o.status === 'Pendiente') || tempOrdersList[0];
      if (fallbackStop) {
        handleSelectJob(fallbackStop);
      }
    } finally {
      setIsSavingTrip(false);
    }
  };

  // Formatted GPS display
  const formatCoordinates = (lat, lng) => {
    if (!lat || !lng) return 'Coordenadas en proceso';
    const latDir = lat >= 0 ? 'N' : 'S';
    const lngDir = lng >= 0 ? 'E' : 'O';
    return `${Math.abs(lat).toFixed(5)}° ${latDir}, ${Math.abs(lng).toFixed(5)}° ${lngDir}`;
  };

  // Open native navigation with dynamically detected state (IL, IN, MI)
  const getNavUrl = (order) => {
    return buildNavigationUrl(order, 'google');
  };

  // --- FISCAL WORKDAY & MILEAGE HANDLERS (IRS / 1099) ---
  const handleTriggerNavigation = (order) => {
    if (!order) return;
    const isToday = activeDate === getLocalDateStr();
    const hasStartedWorkday = Boolean(
      workday && workday.start_time && (workday.status === 'in_progress' || workday.status === 'completed')
    );

    // Si el control fiscal está desactivado, si no es el día de hoy, o si la jornada ya fue iniciada: abrir mapa directo
    if (!isMileageEnabled || !isToday || hasStartedWorkday) {
      window.open(getNavUrl(order), '_blank', 'noreferrer');
      return;
    }
    // Si está habilitado hoy y aún no se inicia la jornada: mostrar micro-confirmación
    setPendingNavOrder(order);
    setShowStartWorkdayPrompt(true);
  };

  const handleViewOnlyMap = () => {
    if (pendingNavOrder) {
      window.open(getNavUrl(pendingNavOrder), '_blank', 'noreferrer');
    }
    setShowStartWorkdayPrompt(false);
    setPendingNavOrder(null);
  };

  const handleStartWorkdayConfirmed = async () => {
    if (activeDate !== getLocalDateStr()) {
      setShowStartWorkdayPrompt(false);
      setPendingNavOrder(null);
      return;
    }

    const target = pendingNavOrder || selectedOrder || activeOrders[0];
    let liveGps = userLocationRef.current || userLocation;
    if ((!liveGps || !liveGps.lat) && typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        liveGps = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 3000, maximumAge: 60000 }
          );
        });
      } catch (_) {}
    }

    // Punto A SOLO con GPS real. Sin señal, se guarda vacío (nunca una base fija ni la parada 1, que inventarían millas).
    const hasRealGps = Boolean(liveGps && liveGps.lat && liveGps.lng);
    const startLat = hasRealGps ? liveGps.lat : null;
    const startLng = hasRealGps ? liveGps.lng : null;
    const startAddress = hasRealGps ? 'Punto de Salida (GPS)' : 'Sin GPS al iniciar';
    const nowTime = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

    try {
      const res = await startWorkday({
        date: activeDate,
        startTime: nowTime,
        latitude: startLat,
        longitude: startLng,
        address: startAddress
      });
      if (res) {
        setWorkday(res);
        setWorkdayToast({
          message: hasRealGps
            ? `🚀 Jornada iniciada (${nowTime}). Punto A guardado para cálculo de regreso.`
            : `🚀 Jornada iniciada (${nowTime}). Sin GPS: al cerrar, elige "Otra dirección" para el regreso.`,
          type: 'success'
        });
        setTimeout(() => setWorkdayToast(null), 4500);
      }
    } catch (err) {
      console.error('Error al iniciar jornada:', err);
    }

    if (target) {
      window.open(getNavUrl(target), '_blank', 'noreferrer');
    }
    setShowStartWorkdayPrompt(false);
    setPendingNavOrder(null);
  };

  const handleExecuteCloseWorkday = async ({ manual = false, destination = { type: 'pointA' } } = {}) => {
    // Solo cerrar si la jornada realmente inició (tiene start_time); nunca cerrar días que solo tuvieron viajes extra
    if (!workday || workday.status !== 'in_progress' || !workday.start_time) return;
    setIsClosingWorkday(true);

    // Paradas que cuentan para millas IRS, en el ORDEN REAL en que se hicieron (hora de terminado):
    // Completado + No Realizado donde SÍ llegó al lugar (nunca Pendientes ni "No, nunca fui")
    const completedStops = orderVisitedStopsForIrs(activeOrders);
    // Excluir coordenadas aproximadas (is_approx_geo) de los cálculos de millas IRS
    const geoCompleted = completedStops.filter(o => o.latitude && o.longitude && !o.is_approx_geo);
    // Solo paradas con coordenadas exactas; si ninguna las tiene, el tramo final sale del GPS en vivo
    const lastCompleted = geoCompleted.length > 0 ? geoCompleted[geoCompleted.length - 1] : null;
    const liveGps = userLocationRef.current || userLocation;

    // Origen del tramo final: SIEMPRE la última parada visitada (si se cierra más tarde desde el hotel/casa, el GPS daría 0 mi)
    const useLastCompletedCoords = Boolean(lastCompleted?.latitude && lastCompleted?.longitude);
    const fromLat = useLastCompletedCoords ? Number(lastCompleted.latitude) : (liveGps?.lat || null);
    const fromLng = useLastCompletedCoords ? Number(lastCompleted.longitude) : (liveGps?.lng || null);

    const startLat = workday.start_latitude ? Number(workday.start_latitude) : null;
    const startLng = workday.start_longitude ? Number(workday.start_longitude) : null;

    // Destino final elegido por el técnico: Punto A u otra dirección (hotel / casa / otra parada)
    const isCustomDestination = destination?.type === 'custom' && destination.lat && destination.lng;
    const destLat = isCustomDestination ? Number(destination.lat) : startLat;
    const destLng = isCustomDestination ? Number(destination.lng) : startLng;
    const destLabel = isCustomDestination ? (destination.address || 'Otra dirección') : (workday.start_address || 'Punto A');

    let returnMiles = 0;
    let returnMinutes = 0;

    // Si la ventana ya calculó el tramo final con Mapbox (vista previa), reutilizarlo para no repetir la consulta
    const precomputed = destination?.precomputed;
    if (precomputed && Number(precomputed.miles) > 0) {
      returnMiles = Number(Number(precomputed.miles).toFixed(1));
      returnMinutes = Math.round(Number(precomputed.minutes) || returnMiles * 2.2);
    } else if (destLat && destLng && fromLat && fromLng) {
      try {
        const dirUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${fromLng},${fromLat};${destLng},${destLat}?overview=false&access_token=${MAPBOX_ACCESS_TOKEN}`;
        const res = await fetch(dirUrl);
        if (res.ok) {
          const data = await res.json();
          if (data.routes && data.routes[0]) {
            returnMiles = Number((data.routes[0].distance * 0.000621371).toFixed(1));
            returnMinutes = Math.round(data.routes[0].duration / 60);
          }
        }
      } catch (err) {
        console.warn('Error calculando tramo final Mapbox, usando estimación:', err);
      }

      if (returnMiles === 0) {
        returnMiles = Number((getEstimatedDrivingMiles(fromLat, fromLng, destLat, destLng) || 0).toFixed(1));
        returnMinutes = Math.round(returnMiles * 2.2);
      }
    }

    // Calcular millas conducidas IRS REALES estrictamente sobre: Punto A -> paradas COMPLETADAS (nunca Pendientes ni Canceladas, nunca GPS actual -> Parada 1)
    let driveMiles = 0;
    if (geoCompleted.length > 0) {
      const irsWaypoints = [];
      if (startLat && startLng) {
        irsWaypoints.push([startLng, startLat]);
      }
      geoCompleted.forEach((s) => irsWaypoints.push([Number(s.longitude), Number(s.latitude)]));

      if (irsWaypoints.length >= 2 && MAPBOX_ACCESS_TOKEN && irsWaypoints.length <= 25) {
        try {
          const wpStr = irsWaypoints.map(([lng, lat]) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
          const irsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${wpStr}?overview=false&access_token=${MAPBOX_ACCESS_TOKEN}`;
          const irsRes = await fetch(irsUrl);
          if (irsRes.ok) {
            const irsData = await irsRes.json();
            if (irsData.routes && irsData.routes[0]) {
              driveMiles = Number((irsData.routes[0].distance * 0.000621371).toFixed(1));
            }
          }
        } catch (err) {
          console.warn('Error calculando tramo IRS Mapbox, usando estimación:', err);
        }
      }

      if (driveMiles === 0 && irsWaypoints.length >= 2) {
        let acc = 0;
        for (let i = 0; i < irsWaypoints.length - 1; i++) {
          acc += getEstimatedDrivingMiles(
            irsWaypoints[i][1],
            irsWaypoints[i][0],
            irsWaypoints[i + 1][1],
            irsWaypoints[i + 1][0]
          ) || 0;
        }
        driveMiles = Number(acc.toFixed(1));
      }
    }

    const routeTotalMiles = Number((driveMiles + returnMiles).toFixed(1));

    // Hora real de término del trabajo: la del último trabajo cerrado ese día (no la hora en que se toca el botón).
    // Así, cerrar más tarde (o al día siguiente) no infla las horas trabajadas.
    const parseTs = (ts) => {
      if (!ts) return null;
      const s = String(ts);
      const iso = /[TZ]/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
      const d = new Date(iso);
      return isNaN(d.getTime()) ? null : d;
    };
    // Hora de inicio como fecha real (activeDate + "08:05 AM" / "8:05 a. m." / "14:30")
    const parseStartDate = () => {
      const m = String(workday.start_time || '').match(/(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s*m\.?)?/i);
      if (!m) return null;
      let h = parseInt(m[1], 10);
      const min = parseInt(m[2], 10);
      const ap = m[3] ? m[3].toLowerCase() : null;
      if (ap === 'p' && h < 12) h += 12;
      if (ap === 'a' && h === 12) h = 0;
      const [y, mo, d] = String(activeDate).split('-').map(Number);
      if (!y || !mo || !d) return null;
      return new Date(y, mo - 1, d, h, min, 0, 0);
    };
    const startDate = parseStartDate();

    // Último trabajo terminado DESPUÉS de iniciar (máximo 24 h), sin importar si cruzó la medianoche
    const finishedTimes = activeOrders
      .filter(o => o.status === 'Completado' || o.status === 'No Realizado' || o.status === 'Cancelado')
      .map(o => parseTs(o.completed_at || o.updated_at))
      .filter(d => d && (!startDate || (d.getTime() >= startDate.getTime() && d.getTime() - startDate.getTime() <= 24 * 3600000)));
    const lastJobFinish = finishedTimes.length > 0
      ? new Date(Math.max(...finishedTimes.map(d => d.getTime())))
      : null;
    const isTodayClose = activeDate === getLocalDateStr();
    // Hoy sin trabajos terminados después del inicio -> ahora. Día pasado sin datos -> sin horas inventadas.
    const workEndDate = lastJobFinish || (isTodayClose ? new Date() : null);
    let elapsedMinutes = 0;
    if (workEndDate && startDate) {
      elapsedMinutes = Math.max(0, Math.round((workEndDate.getTime() - startDate.getTime()) / 60000));
    } else if (workEndDate) {
      const clock = workEndDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
      elapsedMinutes = calculateMinutesBetween(workday.start_time, clock);
    }
    const totalMinutes = elapsedMinutes + returnMinutes;
    const arrivalDate = workEndDate ? new Date(workEndDate.getTime() + returnMinutes * 60000) : null;
    const nowEndTime = arrivalDate
      ? arrivalDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
      : (workday.start_time || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }));

    try {
      const closed = await closeWorkday({
        date: activeDate,
        endTime: nowEndTime,
        endLatitude: destLat,
        endLongitude: destLng,
        endAddress: isCustomDestination ? destLabel : `Punto A: ${destLabel}`,
        returnMiles,
        returnMinutes,
        driveMiles,
        totalMiles: routeTotalMiles,
        totalMinutes
      });

      if (closed) {
        setWorkday(closed);
        setShowClosePrompt(false);
        try { sessionStorage.removeItem(`xfinity_close_prompt_later_${activeDate}`); } catch (_) {}
        const reportedTotal = Number(closed.total_miles ?? routeTotalMiles).toFixed(1);
        const finalLegLabel = isCustomDestination ? `Hasta ${String(destLabel).split(',')[0]}` : 'Retorno a Punto A';
        setWorkdayToast({
          message: `🎉 ¡Jornada cerrada! ${finalLegLabel}: +${returnMiles} mi (${returnMinutes} min). Total día: ${reportedTotal} mi.`,
          type: 'success'
        });
        setTimeout(() => setWorkdayToast(null), 6000);
      }
    } catch (err) {
      console.error('Error cerrando jornada:', err);
    } finally {
      setIsClosingWorkday(false);
    }
  };

  const manuallyReopenedRef = useRef(false);

  const handleReopenWorkday = async () => {
    if (!workday) return;
    // Marcar como reabierta manualmente para que el efecto de autocierre no la vuelva a cerrar al instante
    manuallyReopenedRef.current = true;
    autoClosingRef.current = true;
    try {
      const res = await startWorkday({
        date: activeDate,
        startTime: workday.start_time || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
        latitude: workday.start_latitude,
        longitude: workday.start_longitude,
        address: workday.start_address
      });
      if (res) {
        setWorkday(res);
        setWorkdayToast({
          message: `🔄 Jornada reabierta. Puedes continuar registrando o ajustando paradas.`,
          type: 'info'
        });
        setTimeout(() => setWorkdayToast(null), 4000);
      }
    } catch (err) {
      console.error('Error reabriendo jornada:', err);
    }
  };

  // ─── VENTANA DE CIERRE DE JORNADA (basada en estado, no en un momento) ───
  // Aparece cuando: jornada iniciada y abierta + 0 trabajos pendientes + control de millas activo.
  // Funciona aunque WhatsApp saque al usuario de la app o la cierre: al volver se vuelve a evaluar.
  const closeLaterKey = (date) => `xfinity_close_prompt_later_${date}`;
  const isCloseLaterActive = (date) => {
    try { return sessionStorage.getItem(closeLaterKey(date)) === '1'; } catch (_) { return false; }
  };
  const handleCloseLater = () => {
    try { sessionStorage.setItem(closeLaterKey(activeDate), '1'); } catch (_) {}
    setShowClosePrompt(false);
  };
  const handleOpenClosePrompt = () => {
    try { sessionStorage.removeItem(closeLaterKey(activeDate)); } catch (_) {}
    setShowClosePrompt(true);
  };

  const pendingJobsCount = activeOrders.filter(
    o => o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado'
  ).length;

  // Origen del tramo final para la vista previa (misma regla que el cierre: última parada visitada con coordenadas exactas)
  const closePromptFromCoords = useMemo(() => {
    const visitedGeo = orderVisitedStopsForIrs(activeOrders).filter(o => o.latitude && o.longitude && !o.is_approx_geo);
    const last = visitedGeo[visitedGeo.length - 1];
    if (last) return { lat: Number(last.latitude), lng: Number(last.longitude) };
    const gps = userLocationRef.current;
    return gps?.lat && gps?.lng ? { lat: gps.lat, lng: gps.lng } : null;
  }, [activeOrders, showClosePrompt]);

  // Re-evaluar cuando el usuario regresa a la app (p. ej. después de compartir por WhatsApp)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') setAppVisibleTick((t) => t + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    if (!isMileageEnabled || !workday || workday.status !== 'in_progress' || !workday.start_time) return;
    if (!activeOrders || activeOrders.length === 0) return;

    // Si aparecen trabajos pendientes después de reabrir, volver a habilitar la ventana para cuando se terminen
    if (pendingJobsCount > 0) {
      manuallyReopenedRef.current = false;
      return;
    }
    if (manuallyReopenedRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (isCloseLaterActive(activeDate)) return;

    // Pequeña espera para no encimarse con la ventana de reporte / regreso desde WhatsApp
    const timer = setTimeout(() => setShowClosePrompt(true), 900);
    return () => clearTimeout(timer);
  }, [activeOrders, pendingJobsCount, workday?.status, workday?.start_time, isMileageEnabled, activeDate, appVisibleTick]);

  // Al cambiar de fecha, cerrar la ventana si estaba abierta de otro día
  useEffect(() => {
    setShowClosePrompt(false);
    manuallyReopenedRef.current = false;
  }, [activeDate]);

  // Jornadas de días anteriores que quedaron abiertas (ej. olvidó cerrar el lunes y abre la app el martes)
  useEffect(() => {
    if (!isMileageEnabled || !isViewingToday) {
      setUnclosedPastWorkday(null);
      return;
    }
    let cancelled = false;
    const todayStr = getLocalDateStr();
    getAllWorkdays('ALL').then((list) => {
      if (cancelled) return;
      const pending = (Array.isArray(list) ? list : [])
        .filter(w => w && w.date && w.date < todayStr && w.status === 'in_progress' && w.start_time)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
      setUnclosedPastWorkday(pending[0] || null);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isMileageEnabled, isViewingToday, activeDate, workday?.status, appVisibleTick]);

  // Al llegar a la fecha pendiente desde el aviso, abrir la ventana de cierre automáticamente
  useEffect(() => {
    if (!openCloseForDateRef.current) return;
    if (openCloseForDateRef.current !== activeDate) return;
    if (workday && workday.status === 'in_progress' && workday.start_time) {
      openCloseForDateRef.current = null;
      handleOpenClosePrompt();
    }
  }, [activeDate, workday?.status, workday?.start_time]);

  const selectedIndex = selectedOrder ? activeOrders.findIndex(o => String(o.id) === String(selectedOrder.id)) : 0;
  const currentStopNumber = (selectedOrder && Number(selectedOrder.route_order) > 0) ? Number(selectedOrder.route_order) : (selectedIndex + 1);
  const currentTimer = selectedOrder ? jobTimers[selectedOrder.id] : null;

  // Selected Order computed properties
  const isSelectedCompleted = selectedOrder?.status === 'Completado';
  const isSelectedCancelled = selectedOrder?.status === 'No Realizado' || selectedOrder?.status === 'Cancelado';
  const isSelectedPending = selectedOrder?.status === 'Pendiente';
  const selectedPhotosCount = selectedOrder 
    ? (
        (Number(selectedOrder.work_photos_count) > 0 ? Number(selectedOrder.work_photos_count) : 0) ||
        (Number(selectedOrder.cancel_photos_count) > 0 ? Number(selectedOrder.cancel_photos_count) : 0) ||
        (Number(selectedOrder.photos_count) > 0 ? Number(selectedOrder.photos_count) : 0) ||
        (selectedOrder.photos ? selectedOrder.photos.length : 0) ||
        0
      )
    : 0;

  // Combined real-time photo list (from order payload + fetch fallback)
  const activePhotos = useMemo(() => {
    if (Array.isArray(selectedOrder?.photos) && selectedOrder.photos.length > 0) {
      return selectedOrder.photos;
    }
    if (Array.isArray(selectedOrderPhotos) && selectedOrderPhotos.length > 0) {
      return selectedOrderPhotos;
    }
    return [];
  }, [selectedOrder?.photos, selectedOrderPhotos, selectedOrder?.id]);

  const activePhotosCount = (activePhotos && activePhotos.length > 0) ? activePhotos.length : selectedPhotosCount;
  const isSelectedShared = selectedOrder ? Boolean(selectedOrder.whatsapp_shared || localSharedMap[selectedOrder.id]) : false;
  const selectedRemark = selectedOrder ? getOrderRemark(selectedOrder) : null;
  const boreInfo = selectedOrder ? getBoreInfo(selectedOrder.bore_type) : null;
  const isCallFirst = Boolean(selectedOrder && (selectedOrder.call_first === 1 || selectedOrder.call_first === true || (typeof selectedOrder.raw_notes === 'string' && /callfirst/i.test(selectedOrder.raw_notes))));

  const tripMiles = useMemo(() => {
    if (activeRouteInfo?.miles) return `${activeRouteInfo.miles.toFixed(1)} mi`;
    if (selectedOrder?.latitude && selectedOrder?.longitude) {
      const { coords } = getOriginPoint(selectedOrder);
      if (coords && coords[0] && coords[1]) {
        return `${getEstimatedDrivingMiles(coords[1], coords[0], selectedOrder.latitude, selectedOrder.longitude).toFixed(1)} mi`;
      }
    }
    return '1.4 mi';
  }, [activeRouteInfo?.miles, selectedOrder, userLocation, activeOrders]);

  const tripMinutes = useMemo(() => {
    if (activeRouteInfo?.minutes) return formatRouteDuration(activeRouteInfo.minutes, true);
    const numMiles = parseFloat(tripMiles) || 1.4;
    return formatRouteDuration(Math.max(1, Math.round(numMiles * 2.2)), true);
  }, [activeRouteInfo?.minutes, tripMiles]);

  const tripSummary = activeRouteInfo?.summary || selectedOrder?.city || 'Skokie';
  const techInitial = selectedOrder?.tech_id ? selectedOrder.tech_id.trim().charAt(0).toUpperCase() : 'J';

  const { formattedHudDateFull, formattedHudDateShort } = useMemo(() => {
    if (!activeDate) return { formattedHudDateFull: '', formattedHudDateShort: '' };
    const norm = normalizeDateStr(activeDate);
    const parts = norm.split('-');
    if (parts.length !== 3) return { formattedHudDateFull: activeDate, formattedHudDateShort: activeDate };
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const d = parseInt(parts[2], 10);
    const date = new Date(y, m - 1, d, 12, 0, 0);
    const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const months = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    return {
      formattedHudDateFull: `${days[date.getDay()]}, ${d} ${months[date.getMonth()]} ${y}`,
      formattedHudDateShort: `${d} ${months[date.getMonth()]}`
    };
  }, [activeDate]);

  const originInfo = useMemo(() => getOriginPoint(selectedOrder), [selectedOrder, userLocation, orders]);

  return (
    <div data-cockpit="true" className="relative w-full h-full rounded-2xl sm:rounded-3xl overflow-hidden border border-[#232f3e] bg-[#121a24] shadow-2xl flex flex-col select-none">
      
      {/* 1. MAPBOX GL 3D VECTOR CANVAS */}
      <div 
        ref={mapContainerRef} 
        className="absolute inset-0 w-full h-full z-0 mapbox-3d-canvas" 
      />

      {/* 2. TOP HUD: PREMIUM COCKPIT DATE & BALANCE PILL + ACTION BUTTONS */}
      <div className="absolute top-2.5 left-1.5 right-1.5 sm:left-2.5 sm:right-2.5 z-20 flex items-center justify-between pointer-events-none gap-1 sm:gap-2">
        {/* Fixed-Height Linear Date Selector Pill */}
        <div className="pointer-events-auto bg-[#0f1722]/95 backdrop-blur-2xl border border-white/10 rounded-2xl px-0.5 sm:px-1.5 h-9 shadow-xl flex items-center gap-0.5 sm:gap-1 select-none shrink-0">
          {/* Previous Day Chevron */}
          <button
            type="button"
            onClick={() => onShiftDay(-1)}
            className="w-5 sm:w-6 h-7 flex items-center justify-center hover:bg-white/10 text-slate-300 hover:text-white rounded-lg transition active:scale-90 text-sm font-black shrink-0 cursor-pointer"
            title="Día anterior"
          >
            ‹
          </button>
          
          {/* Center Date & Today Indicator (Single Line, Full Weekday + Date + Year on all devices) */}
          <div className="flex items-center gap-1 sm:gap-1.5 px-0.5 sm:px-1">
            <label
              className="relative inline-flex items-center cursor-pointer select-none py-0.5"
              title="Toca para seleccionar otra fecha en el calendario"
              onClick={() => {
                if (dateInputRef.current && typeof dateInputRef.current.showPicker === 'function') {
                  try {
                    dateInputRef.current.showPicker();
                  } catch (_) {}
                }
              }}
            >
              <input
                ref={dateInputRef}
                type="date"
                value={activeDate || ''}
                onChange={(e) => {
                  if (e.target.value && onSelectDate) onSelectDate(e.target.value);
                }}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
              />
              <span className="text-[11px] sm:text-xs font-black text-white hover:text-cyan-300 transition whitespace-nowrap tracking-tight font-mono">
                {formattedHudDateFull}
              </span>
            </label>

            {isViewingToday ? (
              <span className="inline-flex items-center gap-1 text-[8.5px] sm:text-[9px] font-black text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 rounded-full shrink-0 select-none whitespace-nowrap">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>Hoy</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onGoToToday(); }}
                className="inline-flex items-center text-[8.5px] sm:text-[9px] font-black text-amber-300 hover:text-amber-200 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 px-1.5 py-0.5 rounded-full transition active:scale-90 shrink-0 cursor-pointer shadow-xs select-none whitespace-nowrap"
                title="Volver a la fecha de hoy"
              >
                <span>Ir hoy</span>
              </button>
            )}
          </div>

          {/* Next Day Chevron */}
          <button
            type="button"
            onClick={() => onShiftDay(1)}
            className="w-5 sm:w-6 h-7 flex items-center justify-center hover:bg-white/10 text-slate-300 hover:text-white rounded-lg transition active:scale-90 text-sm font-black shrink-0 cursor-pointer"
            title="Día siguiente"
          >
            ›
          </button>
        </div>

        {/* Action Right Corner: [Saldo Diario con ancho fijo predispuesto para 4-5 dígitos] */}
        <div className="pointer-events-auto flex items-center shrink-0">
          {/* Saldo Diario / Ganancia del Día */}
          <div
            onClick={() => setShowFinancialModal(true)}
            className="h-9 pl-2 pr-2.5 sm:pl-2.5 sm:pr-3 min-w-[88px] sm:min-w-[96px] rounded-2xl bg-[#0f1722]/95 backdrop-blur-2xl border border-emerald-500/30 hover:border-emerald-500/60 shadow-xl active:scale-95 transition flex items-center justify-between gap-1.5 sm:gap-2 cursor-pointer select-none group shrink-0"
            title={`Estado Financiero (${dayCompleted.length} completados): $${dayEarnings.toFixed(2)}. Toca para ver arqueo y desglose de cobros.`}
          >
            <div className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 flex items-center justify-center text-[10.5px] font-black shrink-0 font-mono">
              $
            </div>
            <div className="flex-1 flex flex-col items-center justify-center leading-none min-w-[5.5ch]">
              <span className="w-full text-center text-[7.5px] sm:text-[8px] uppercase tracking-wider text-slate-400 font-bold group-hover:text-emerald-400/80 transition whitespace-nowrap">
                Ganancia
              </span>
              <span className="w-full text-center text-xs sm:text-[13px] font-black font-mono text-emerald-400 tracking-tight whitespace-nowrap mt-0.5">
                ${dayEarnings % 1 === 0 ? dayEarnings.toFixed(0) : dayEarnings.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 4. RIGHT FLOATING CONTROLS: TRAVESÍA (TOP) + THEME + 3D/2D + CENTRAR EN RUTA + CENTRAR EN GPS */}
      <div className="absolute right-3 top-15 z-20 flex flex-col gap-2 pointer-events-auto">
        {/* 1. Organizar Travesía y Lista de Trabajos del Día (Top) */}
        <button
          type="button"
          onClick={handleOpenDayJobsModal}
          className="w-10 h-10 rounded-full bg-[#16202c]/90 hover:bg-[#1e2b3b] border border-white/15 backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition cursor-pointer select-none"
          title={
            optimizationMode === 'nearest'
              ? 'Travesía organizada: Más cercano primero'
              : optimizationMode === 'furthest'
              ? 'Travesía organizada: Más lejano primero'
              : 'Organizar travesía y lista de trabajos del día'
          }
        >
          <Route className={`h-4 w-4 stroke-[2.3] transition-colors ${
            showDayJobsOverlay
              ? 'text-cyan-400 drop-shadow-[0_0_6px_rgba(34,211,238,0.7)]'
              : optimizationMode === 'nearest'
              ? 'text-blue-500 drop-shadow-[0_0_6px_rgba(59,130,246,0.7)]'
              : optimizationMode === 'furthest'
              ? 'text-sky-400 drop-shadow-[0_0_6px_rgba(56,189,248,0.7)]'
              : 'text-slate-300'
          }`} />
        </button>

        {/* 2. Toggle Theme Popover (Below Travesía) */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setShowThemePicker(prev => !prev)}
            className="w-10 h-10 rounded-full bg-[#16202c]/90 hover:bg-[#1e2b3b] border border-white/15 backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition cursor-pointer select-none"
            title="Cambiar estilo de mapa"
          >
            <Layers className={`h-4 w-4 transition-colors ${
              showThemePicker
                ? 'text-cyan-400 drop-shadow-[0_0_6px_rgba(34,211,238,0.7)]'
                : 'text-slate-300'
            }`} />
          </button>

          {showThemePicker && (
            <div className="absolute right-12 top-0 bg-[#16202c]/98 backdrop-blur-2xl border border-white/15 rounded-2xl p-2 shadow-2xl flex flex-col gap-1 w-48 z-50 animate-in fade-in">
              <span className="text-[10px] font-black uppercase text-slate-400 px-2 py-0.5">
                Estilo de Mapa
              </span>
              {Object.entries(MAP_THEMES).map(([key, t]) => {
                const IconComponent = t.icon;
                const active = mapTheme === key || (key === 'dark' && (mapTheme === 'apple_dark' || mapTheme === 'night'));
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleChangeTheme(key)}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left transition cursor-pointer ${
                      active ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/40 font-bold' : 'text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    <IconComponent className="h-3.5 w-3.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-bold leading-tight">{t.name}</div>
                      <div className={`text-[9px] truncate ${active ? 'text-cyan-400/80' : 'text-slate-400'}`}>
                        {t.description}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 3. Toggle 3D / 2D Perspective (Below Theme) */}
        <button
          type="button"
          onClick={toggle3DView}
          className="w-10 h-10 rounded-full bg-[#16202c]/90 hover:bg-[#1e2b3b] border border-white/15 backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition cursor-pointer select-none font-bold"
          title={is3DMode ? 'Modo 3D Activo (Toca para vista 2D)' : 'Modo 2D Activo (Toca para perspectiva 3D)'}
        >
          <span className={`text-[11px] transition-colors ${
            is3DMode 
              ? 'text-cyan-400 font-black drop-shadow-[0_0_6px_rgba(34,211,238,0.7)]' 
              : 'text-slate-300 font-bold'
          }`}>
            {is3DMode ? '3D' : '2D'}
          </span>
        </button>

        {/* 4. Recenter on Route Overview */}
        <button
          type="button"
          onClick={handleCenterOnRoute}
          className="w-10 h-10 rounded-full bg-[#16202c]/90 hover:bg-[#1e2b3b] border border-white/15 backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition cursor-pointer select-none"
          title={activeMapMode === 'route' ? 'Modo Travesía activo (Ruta completa en pantalla)' : 'Enfocar ruta de travesía'}
        >
          <Car className={`h-4.5 w-4.5 transition-colors ${
            activeMapMode === 'route'
              ? 'text-sky-400 drop-shadow-[0_0_6px_rgba(56,189,248,0.7)]'
              : 'text-slate-300'
          }`} />
        </button>

        {/* 5. Recenter on Live Tech GPS */}
        <button
          type="button"
          onClick={handleCenterOnMe}
          className="w-10 h-10 rounded-full bg-[#16202c]/90 hover:bg-[#1e2b3b] border border-white/15 backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition cursor-pointer select-none"
          title={activeMapMode === 'gps' ? 'Siguiendo mi ubicación GPS (Activo)' : 'Centrar en mi ubicación GPS'}
        >
          <Navigation className={`h-4 w-4 transition-colors ${
            activeMapMode === 'gps'
              ? 'text-[#007AFF] fill-[#007AFF] drop-shadow-[0_0_6px_rgba(0,122,255,0.7)]'
              : 'text-slate-300'
          }`} />
        </button>
      </div>

      {/* 5. BOTTOM SLIDING DRAWER: REFINED ACTIVE JOB CARD */}
      <div 
        onTouchStart={handleDrawerDragStart}
        onMouseDown={handleDrawerDragStart}
        onClickCapture={(e) => {
          if (drawerWasDraggedRef.current) {
            e.stopPropagation();
            e.preventDefault();
            drawerWasDraggedRef.current = false;
          }
        }}
        className={`absolute bottom-0 left-0 right-0 z-30 bg-[#0f1722]/96 backdrop-blur-2xl rounded-t-[28px] border-t border-white/10 shadow-[0_-8px_32px_rgba(0,0,0,0.6)] transition-all duration-300 flex flex-col select-none ${
          drawerState === 'expanded' ? 'h-[75%]' : 'min-h-[195px] sm:min-h-[205px] pb-2'
        }`}
      >
        {/* Grabber Handle with Touch & Drag Support */}
        <div 
          onClick={() => setDrawerState(prev => prev === 'peek' ? 'expanded' : 'peek')}
          className="w-full pt-2.5 pb-1.5 flex flex-col items-center justify-center cursor-grab active:cursor-grabbing select-none touch-none group"
          title="Desliza hacia arriba para ver más o hacia abajo para contraer"
        >
          <div className="w-14 h-1.5 rounded-full bg-slate-500/50 group-hover:bg-cyan-400/80 active:bg-cyan-400 transition-colors shadow-xs" />
        </div>

        {selectedOrder ? (
          <div className="flex-1 flex flex-col justify-between overflow-hidden px-3.5 pb-3">
            
            {/* ROW 1: TOP BAR WITH ACTION/PHONE + [ ← PARADA X DE Y → ] + EXPAND */}
            <div className="flex items-center justify-between gap-1 sm:gap-2 pt-0.5">
              {/* Left Action: Circular GPS en la esquina, al lado Llamar */}
              <div className="flex items-center gap-1 sm:gap-1.5 justify-start shrink-0">
                <button
                  type="button"
                  onClick={() => handleTriggerNavigation(selectedOrder)}
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 text-cyan-400 hover:text-cyan-300 flex items-center justify-center transition active:scale-95 shadow-sm shrink-0 cursor-pointer"
                  title="Abrir navegación GPS (Google Maps / Apple Maps)"
                >
                  <Navigation className="h-3.5 w-3.5 sm:h-4 sm:w-4 fill-cyan-400/20 text-cyan-400" />
                </button>
                {selectedOrder.phone && (
                  <a
                    href={`tel:${selectedOrder.phone}`}
                    className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 text-cyan-400 hover:text-cyan-300 flex items-center justify-center transition active:scale-95 shadow-sm shrink-0"
                    title={`Llamar: ${selectedOrder.phone}`}
                  >
                    <Phone className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </a>
                )}
              </div>

              {/* Center: Chevrons + Vibrant Pill Badge (PARADA X DE Y) */}
              <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0 justify-center">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); handlePrevJob(); }}
                  className="p-1 text-slate-400 hover:text-white transition active:scale-90 cursor-pointer shrink-0"
                  title="Trabajo anterior"
                >
                  <ChevronLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>

                <div 
                  onTouchStart={handleDrawerDragStart}
                  onMouseDown={handleDrawerDragStart}
                  onClick={() => setDrawerState(prev => prev === 'peek' ? 'expanded' : 'peek')}
                  className="px-2.5 sm:px-3.5 py-0.5 sm:py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 text-blue-400 border border-blue-500/25 text-[9px] sm:text-[10px] font-black tracking-tight sm:tracking-wider uppercase cursor-grab active:cursor-grabbing transition select-none shadow-xs whitespace-nowrap shrink-0 touch-none"
                  title="Desliza o toca para alternar detalles"
                >
                  PARADA {currentStopNumber} DE {activeOrders.length}
                </div>

                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); handleNextJob(); }}
                  className="p-1 text-slate-400 hover:text-white transition active:scale-90 cursor-pointer shrink-0"
                  title="Siguiente trabajo"
                >
                  <ChevronRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>
              </div>

              {/* Right Action: Circular Mensaje (SMS) y Circular Expand/Collapse Chevron Button */}
              <div className="flex items-center gap-1 sm:gap-1.5 justify-end shrink-0">
                {selectedOrder.phone && (
                  <a
                    href={getCustomerSmsUrl(selectedOrder.phone, selectedOrder.address, techName || selectedOrder.tech_id)}
                    className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 text-cyan-400 hover:text-cyan-300 flex items-center justify-center transition active:scale-95 shadow-sm shrink-0"
                    title={`Enviar SMS con aviso al cliente (${selectedOrder.phone})`}
                  >
                    <MessageSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setDrawerState(prev => prev === 'peek' ? 'expanded' : 'peek')}
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center transition active:scale-95 shadow-sm cursor-pointer shrink-0"
                  title={drawerState === 'expanded' ? "Colapsar tarjeta" : "Ver detalles completos"}
                >
                  <ChevronUp className={`h-4 w-4 transition-transform duration-300 ${drawerState === 'expanded' ? 'rotate-180' : ''}`} />
                </button>
              </div>
            </div>

            {/* ROW 2: CENTERED ADDRESS WITH TOUCH DRAG */}
            <div 
              onTouchStart={handleDrawerDragStart}
              onMouseDown={handleDrawerDragStart}
              className="py-0.5 cursor-grab active:cursor-grabbing group text-center touch-none select-none"
              onClick={() => setDrawerState(prev => prev === 'peek' ? 'expanded' : 'peek')}
              title="Desliza hacia arriba para ver más o hacia abajo para contraer"
            >
              <div className="flex items-center justify-center gap-1.5 flex-wrap">
                <h2 className="text-base sm:text-lg font-black truncate leading-tight text-white group-hover:text-cyan-400 transition">
                  {selectedOrder.address || 'Sin dirección asignada'}
                </h2>
              </div>
              <div className="flex items-center justify-center gap-1.5 mt-0.5 text-[11px] text-slate-400 font-medium truncate">
                <span>A {tripMiles} • {tripMinutes} ({tripSummary})</span>
                {selectedOrder.is_approx_geo && (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-md bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[9.5px] font-bold shrink-0"
                    title="Ubicación aproximada al centro de la zona. Verifica la calle antes de conducir."
                  >
                    <AlertTriangle className="h-2.5 w-2.5 text-amber-400 shrink-0" />
                    <span>Ubicación aprox.</span>
                  </span>
                )}
              </div>
            </div>

            {/* ROW 3: NOTES & WORK SPECS CARD (STATUS ICON + SPECS + REMARKS) - TOCAR EL LÁPIZ PARA EDITAR */}
            <div 
              className="bg-[#131b26] border border-white/8 rounded-2xl p-2.5 flex items-center justify-between gap-2.5 my-1 select-none"
            >
              {/* Site / Parada Circle Badge */}
              <div 
                className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-black shrink-0 select-none transition-all shadow-sm bg-gradient-to-tr from-cyan-500/25 to-blue-600/25 text-cyan-300 border border-cyan-400/40 font-mono shadow-cyan-500/15"
                title={`Site / Parada #${currentStopNumber} de la jornada`}
              >
                {currentStopNumber}
              </div>

              {/* Center: Specs Summary & Notes */}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-white truncate leading-tight flex items-center gap-1.5">
                  <span>{selectedOrder.drop_footage || 0} ft</span>
                  <span className="text-slate-500">•</span>
                  <span className={selectedOrder.cable_type === 'EPON' ? 'text-amber-400 font-bold' : 'text-slate-300'}>
                    {formatCableType(selectedOrder.cable_type)}
                  </span>
                  {boreInfo && (
                    <>
                      <span className="text-slate-500">•</span>
                      <span className="text-slate-300 font-medium inline-flex items-center gap-1">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${boreInfo.dotColor}`} />
                        <span>{boreInfo.label}</span>
                      </span>
                    </>
                  )}
                  {isCallFirst && (
                    <>
                      <span className="text-slate-500">•</span>
                      <span className="text-amber-400 font-semibold">Llamar 1ro</span>
                    </>
                  )}
                </div>
                <p 
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowFullRemark(prev => !prev);
                  }}
                  className={`text-[10.5px] text-slate-300 mt-0.5 font-medium leading-snug cursor-pointer transition-all ${showFullRemark ? 'break-words' : 'line-clamp-2'}`}
                  title={selectedRemark ? "Toca para ver / contraer texto completo" : undefined}
                >
                  {selectedRemark || '🟢 Acceso libre'}
                </p>
              </div>

              {/* Pencil Edit Icon - Único disparador para editar trabajo */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenEditModal(selectedOrder, 'edit');
                }}
                className="w-8 h-8 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/35 flex items-center justify-center transition active:scale-90 shrink-0 cursor-pointer shadow-xs"
                title="Editar este trabajo"
              >
                <Pencil className="h-3.5 w-3.5 stroke-[2.2]" />
              </button>
            </div>

            {/* ROW 4: BOTTOM CONTROL BAR (NO REALIZADO | $SALDO EN MEDIO | 3 BOTONES MILESTONES) */}
            <div className="flex items-center justify-between gap-2 pt-1 pb-0.5">
              {/* 1. Left: Estado del Trabajo Uniforme (Pendiente / Reportar / Reportado) */}
              {isSelectedCancelled ? (
                isSelectedShared ? (
                  <button
                    type="button"
                    onClick={() => onOpenShareModal(selectedOrder)}
                    className="px-3 py-1.5 rounded-full text-xs font-bold flex items-center justify-center min-w-[96px] gap-1.5 bg-slate-800/80 text-rose-300/80 border border-rose-500/30 shadow-xs cursor-pointer hover:bg-slate-800 transition shrink-0 active:scale-95"
                    title={`No Realizado: Reportado por WhatsApp${selectedOrder.whatsapp_shared_at ? ` (${selectedOrder.whatsapp_shared_at.slice(11, 16)})` : ''}. Toca para abrir.`}
                  >
                    <CheckCheck className="h-3.5 w-3.5 stroke-[2.5] text-emerald-400" />
                    <span>Reportado</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenShareModal(selectedOrder)}
                    className="px-3 py-1.5 rounded-full text-xs font-bold flex items-center justify-center min-w-[96px] gap-1.5 bg-rose-500/25 text-rose-300 border border-rose-500/60 shadow-md shadow-rose-500/30 animate-pulse cursor-pointer hover:bg-rose-500/35 transition shrink-0 active:scale-95"
                    title="No Realizado: Reportar - Toca para enviar constancia por WhatsApp"
                  >
                    <Share2 className="h-3.5 w-3.5 stroke-[2.2] text-rose-300" />
                    <span>Reportar</span>
                  </button>
                )
              ) : isSelectedCompleted && isSelectedShared ? (
                <button
                  type="button"
                  onClick={() => onOpenShareModal(selectedOrder)}
                  className="px-3 py-1.5 rounded-full text-xs font-bold flex items-center justify-center min-w-[96px] gap-1.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-xs cursor-pointer hover:bg-emerald-500/30 transition shrink-0 active:scale-95"
                  title="Estado: Reportado y confirmado exitosamente. Toca para ver reporte."
                >
                  <CheckCheck className="h-3.5 w-3.5 stroke-[2.5] text-emerald-400" />
                  <span>Reportado</span>
                </button>
              ) : isSelectedCompleted ? (
                <button
                  type="button"
                  onClick={() => onOpenShareModal(selectedOrder)}
                  className="px-3 py-1.5 rounded-full text-xs font-bold flex items-center justify-center min-w-[96px] gap-1.5 bg-cyan-500/25 text-cyan-300 border border-cyan-400 shadow-md shadow-cyan-500/30 animate-pulse cursor-pointer hover:bg-cyan-500/35 transition shrink-0 active:scale-95"
                  title="Estado: Reportar - Toca para enviar reporte por WhatsApp"
                >
                  <Share2 className="h-3.5 w-3.5 stroke-[2.2] text-cyan-300" />
                  <span>Reportar</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenPhotos(selectedOrder)}
                  className="px-3 py-1.5 rounded-full text-xs font-bold flex items-center justify-center min-w-[96px] gap-1.5 bg-amber-500/15 text-amber-300 border border-amber-500/35 shadow-xs cursor-pointer hover:bg-amber-500/25 transition shrink-0 active:scale-95"
                  title="Estado: Pendiente - Toca para abrir fotos y comenzar"
                >
                  <Clock className="h-3.5 w-3.5 stroke-[2.5] text-amber-400" />
                  <span>Pendiente</span>
                </button>
              )}

              {/* 2. Center: Saldo prominently in neon green monospace */}
              <div 
                className="flex items-center justify-center cursor-pointer select-none"
                onClick={() => onOpenAdjustModal ? onOpenAdjustModal(selectedOrder) : null}
                title="Toca para ajustar tarifa"
              >
                <span className={`font-mono font-black text-xl sm:text-2xl tracking-tight transition hover:scale-105 ${
                  isSelectedCancelled
                    ? 'text-slate-500 line-through'
                    : 'text-emerald-400 drop-shadow-[0_0_10px_rgba(52,211,153,0.4)]'
                }`}>
                  ${selectedOrder.rate_calculated ?? 100}
                </span>
              </div>

              {/* 3. Right: Cápsula con los 3 botones (1. Iniciar/Fotos -> 2. Compartir -> 3. Reportado) */}
              <div 
                className="flex items-center gap-1 rounded-full px-2 py-1 shadow-sm shrink-0 border transition-all bg-[#182332] border-white/10"
                title={
                  isSelectedCancelled
                    ? 'Historial: Trabajo no realizado'
                    : isSelectedCompleted && isSelectedShared
                    ? 'Historial: Proceso completado y reportado'
                    : isSelectedCompleted
                    ? 'Historial: Trabajo completado (pendiente de compartir)'
                    : 'Historial: Trabajo pendiente'
                }
              >
                {/* 1. Paso Iniciar / Motivo (si Cancelado) o Tirar Fotos de Evidencia */}
                {isSelectedCancelled ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenCancelDetail) onOpenCancelDetail(selectedOrder);
                      else if (onOpenPhotos) onOpenPhotos(selectedOrder);
                    }}
                    className="p-1.5 rounded-full transition active:scale-90 cursor-pointer flex items-center justify-center relative text-rose-300 bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 shadow-xs"
                    title={`Motivo: ${selectedOrder.cancel_reason || 'Sin motivo detallado'} - Toca para ver detalle y fotos`}
                  >
                    <AlertTriangle className="h-4 w-4 text-rose-400 stroke-[2.2]" />
                    {(selectedOrder.cancel_photos_count > 0 || (selectedOrder.photos_count > 0 && (!selectedOrder.work_photos_count || selectedOrder.work_photos_count === 0))) && (
                      <span className="absolute -top-1 -right-1 px-1 min-w-[14px] h-[14px] bg-rose-500 text-slate-950 text-[8.5px] font-black rounded-full flex items-center justify-center leading-none shadow-xs">
                        {selectedOrder.cancel_photos_count || 1}
                      </span>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenPhotos(selectedOrder)}
                    className={`p-1.5 rounded-full transition active:scale-90 cursor-pointer flex items-center justify-center relative ${
                      isSelectedCompleted
                        ? 'text-emerald-400 bg-emerald-500/20 border border-emerald-500/40 shadow-xs'
                        : activePhotosCount > 0
                        ? 'text-emerald-400 bg-emerald-500/15 border border-emerald-500/35 animate-pulse shadow-xs'
                        : 'text-cyan-300 bg-cyan-500/20 border border-cyan-400/80 shadow-md shadow-cyan-500/30 animate-pulse'
                    }`}
                    title={
                      isSelectedCompleted
                        ? 'Paso 1: Fotos listas y trabajo completado'
                        : activePhotosCount > 0
                        ? `${activePhotosCount} foto(s) tomada(s) - Toca para ver o agregar más`
                        : 'Paso 1: Solicita fotos de evidencia. Toca para tomar fotos'
                    }
                  >
                    <Camera className="h-4 w-4 stroke-[2.2]" />
                    {activePhotosCount > 0 && (
                      <span className="absolute -top-1 -right-1 px-1 min-w-[14px] h-[14px] bg-emerald-500 text-slate-950 text-[8.5px] font-black rounded-full flex items-center justify-center leading-none shadow-xs">
                        {activePhotosCount}
                      </span>
                    )}
                  </button>
                )}

                {/* 2. Paso Compartir por WhatsApp */}
                {isSelectedCancelled ? (
                  <button
                    type="button"
                    onClick={() => onOpenShareModal(selectedOrder)}
                    className={`p-1.5 rounded-full transition active:scale-90 cursor-pointer ${
                      isSelectedShared
                        ? 'text-rose-400 bg-rose-500/15 border border-rose-500/30 shadow-xs'
                        : 'text-rose-300 bg-rose-500/25 border border-rose-400 shadow-md shadow-rose-500/40 animate-pulse'
                    }`}
                    title={
                      isSelectedShared
                        ? 'Constancia compartida por WhatsApp (Toca para volver a compartir)'
                        : 'Toca para compartir constancia de no realizado por WhatsApp'
                    }
                  >
                    <Share2 className="h-4 w-4 stroke-[2.2]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!isSelectedCompleted}
                    onClick={() => {
                      if (isSelectedCompleted) {
                        onOpenShareModal(selectedOrder);
                      }
                    }}
                    className={`p-1.5 rounded-full transition active:scale-90 ${
                      isSelectedShared
                        ? 'text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 shadow-xs cursor-pointer'
                        : isSelectedCompleted
                        ? 'text-cyan-300 bg-cyan-500/25 border border-cyan-400 shadow-md shadow-cyan-500/40 animate-pulse cursor-pointer'
                        : 'text-slate-500/30 border border-transparent cursor-not-allowed opacity-40'
                    }`}
                    title={
                      isSelectedShared
                        ? 'Paso 2: Compartido por WhatsApp (Hecho - Toca para volver a compartir)'
                        : isSelectedCompleted
                        ? 'Paso 2: ¡Trabajo completado! Toca para compartir reporte por WhatsApp'
                        : 'Paso 2: Compartir reporte (Se habilita al completar el trabajo)'
                    }
                  >
                    <Share2 className="h-4 w-4 stroke-[2.2]" />
                  </button>
                )}

                {/* 3. Paso Reportado / Confirmar Reportado (Dos palomitas) */}
                {isSelectedCancelled ? (
                  <button
                    type="button"
                    onClick={() => onOpenShareModal(selectedOrder)}
                    className={`p-1.5 rounded-full transition active:scale-90 cursor-pointer ${
                      isSelectedShared
                        ? 'text-rose-400 bg-rose-500/20 border border-rose-500/40 shadow-xs'
                        : 'text-rose-400/30 border border-transparent cursor-default opacity-40'
                    }`}
                    title={
                      isSelectedShared
                        ? 'No Realizado: ¡Constancia reportada y confirmada!'
                        : 'No Realizado: Se marca reportado al compartir la constancia por WhatsApp'
                    }
                  >
                    <CheckCheck className="h-4 w-4 stroke-[2.5]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isSelectedCompleted) {
                        onMarkCompleted(selectedOrder);
                      } else {
                        onOpenShareModal(selectedOrder);
                      }
                    }}
                    className={`p-1.5 rounded-full transition active:scale-90 ${
                      isSelectedCompleted && isSelectedShared
                        ? 'text-emerald-400 bg-emerald-500/20 border border-emerald-500/40 shadow-xs cursor-pointer'
                        : 'text-slate-500/30 border border-transparent cursor-default'
                    }`}
                    title={
                      isSelectedCompleted && isSelectedShared
                        ? 'Paso 3: ¡Reportado y confirmado exitosamente!'
                        : 'Paso 3: Se marca completo automáticamente al compartir el reporte'
                    }
                  >
                    <CheckCheck className="h-4 w-4 stroke-[2.5]" />
                  </button>
                )}
              </div>
            </div>

            {/* EXPANDED SECTION */}
            {drawerState === 'expanded' && (
              <div ref={drawerScrollRef} className="flex-1 overflow-y-auto mt-2 pt-2 border-t border-slate-700/60 space-y-3 scrollbar-none pr-1">
                {showMoreActions && (
                  <div className="bg-[#121922] border border-white/10 rounded-2xl p-2 grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreActions(false);
                        onOpenEditModal(selectedOrder);
                      }}
                      className="p-2 bg-[#243140] rounded-xl text-slate-200 text-[10px] font-bold text-center hover:bg-[#344558]"
                    >
                      Editar Orden
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreActions(false);
                        onOpenAdjustModal(selectedOrder);
                      }}
                      className="p-2 bg-[#243140] rounded-xl text-slate-200 text-[10px] font-bold text-center hover:bg-[#344558]"
                    >
                      Ajustar Precio
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreActions(false);
                        onOpenCancelModal(selectedOrder);
                      }}
                      className="p-2 bg-rose-500/20 text-rose-300 rounded-xl text-[10px] font-bold text-center hover:bg-rose-500/30"
                    >
                      Cancelar Orden
                    </button>
                  </div>
                )}

                <div className="bg-[#1b2533] border border-white/5 rounded-2xl p-3 space-y-2.5">
                  <h3 className="text-xs font-black text-white uppercase tracking-wider">
                    Detalles del Trabajo
                  </h3>
                  
                  <div className="flex justify-between items-start text-xs border-b border-white/5 pb-2">
                    <span className="text-slate-400 font-medium">Dirección</span>
                    <div className="text-right text-slate-100 font-semibold leading-tight">
                      <div>{selectedOrder.address}</div>
                      <div className="text-[11px] text-slate-400">
                        {selectedOrder.city || 'Skokie'}, {detectOrderState(selectedOrder.address, selectedOrder.city, selectedOrder.zip_code)} {selectedOrder.zip_code || ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-white/5 pb-2">
                    <span className="text-slate-400 font-medium">Coordenadas</span>
                    <span className="text-slate-200 font-mono text-[11px] flex items-center gap-1.5">
                      <span>{formatCoordinates(selectedOrder.latitude, selectedOrder.longitude)}</span>
                      {selectedOrder.is_approx_geo && (
                        <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 font-sans font-bold">
                          ⚠️ Aprox.
                        </span>
                      )}
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-white/5 pb-2">
                    <span className="text-slate-400 font-medium">Número de Trabajo</span>
                    <span className="text-slate-200 font-mono font-semibold text-[11px]">
                      #{selectedOrder.job_id || 'S/N'}
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-white/5 pb-2">
                    <span className="text-slate-400 font-medium">Metraje</span>
                    <span className="text-slate-200 font-mono font-semibold text-[11px]">
                      {selectedOrder.drop_footage || 0} ft
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-xs border-b border-white/5 pb-2">
                    <span className="text-slate-400 font-medium">Tipo de Cable</span>
                    <span className="text-slate-200 font-mono font-semibold text-[11px]">
                      {formatCableType(selectedOrder.cable_type)}
                    </span>
                  </div>

                  {selectedOrder.phone && (
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-400 font-medium">Teléfono Cliente</span>
                      <span className="text-slate-200 font-mono font-semibold text-[11px]">
                        {formatPhoneDisplay(selectedOrder.phone)}
                      </span>
                    </div>
                  )}

                  <div className="flex justify-between items-start text-xs border-t border-white/5 pt-2">
                    <span className="text-slate-400 font-medium">Condición / Acceso</span>
                    <span className="text-right text-slate-200 font-medium text-[11px] max-w-[240px] leading-tight">
                      {selectedRemark || '🟢 Acceso libre'}
                    </span>
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  {/* AVISO: JORNADA DE UN DÍA ANTERIOR SIN CERRAR */}
                  {isMileageEnabled && isViewingToday && unclosedPastWorkday && (
                    <div className="p-2.5 rounded-2xl bg-amber-950/40 border border-amber-500/40 flex items-center justify-between gap-2 shadow-sm animate-fade-in">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-amber-200 truncate">
                          ⚠️ Jornada del {formatDateFriendly(unclosedPastWorkday.date)} sin cerrar
                        </p>
                        <p className="text-[9.5px] text-amber-300/70 truncate">Ciérrala para registrar sus millas finales</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          openCloseForDateRef.current = unclosedPastWorkday.date;
                          if (onSelectDate) onSelectDate(unclosedPastWorkday.date);
                        }}
                        className="px-2.5 py-1 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/40 font-bold text-[10px] transition active:scale-95 cursor-pointer shrink-0"
                      >
                        Cerrar ahora
                      </button>
                    </div>
                  )}

                  {/* WORKDAY CONTROL FISCAL Y MILLAJE BANNER */}
                  {isMileageEnabled && (
                    (!workday || workday.status === 'none' || !workday.start_time) ? (
                      isViewingToday ? (
                        <div className="p-2.5 rounded-2xl bg-cyan-950/40 border border-cyan-500/35 flex items-center justify-between gap-2 shadow-sm animate-fade-in">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-7 h-7 rounded-xl bg-cyan-500/20 text-cyan-300 flex items-center justify-center shrink-0">
                              <Zap className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] font-bold text-cyan-200 truncate">Jornada aún no iniciada</p>
                              <p className="text-[9.5px] text-cyan-300/70 truncate">
                                {Number(workday?.extra_miles || 0) > 0
                                  ? `Logística extra: +${Number(workday.extra_miles).toFixed(1)} mi • Registra salida inicial`
                                  : 'Registra salida inicial para cálculo de regreso'}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setPendingNavOrder(selectedOrder || activeOrders[0]);
                              setShowStartWorkdayPrompt(true);
                            }}
                            className="px-3 py-1 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-black text-[10.5px] transition active:scale-95 cursor-pointer shrink-0 shadow-sm"
                          >
                            🚀 Iniciar
                          </button>
                        </div>
                      ) : Number(workday?.extra_miles || 0) > 0 ? (
                        <div className="p-2 rounded-2xl bg-slate-900/60 border border-cyan-500/25 flex items-center justify-between gap-2 shadow-sm animate-fade-in">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-6 h-6 rounded-lg bg-cyan-500/20 text-cyan-300 flex items-center justify-center shrink-0">
                              <Route className="h-3.5 w-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[10.5px] font-bold text-slate-200 truncate">
                                Solo logística ({Number(workday.extra_miles).toFixed(1)} mi registradas)
                              </p>
                              <p className="text-[9px] text-slate-400 truncate">Sin jornada de ruta iniciada en esta fecha</p>
                            </div>
                          </div>
                        </div>
                      ) : null
                    ) : workday.status === 'in_progress' && workday.start_time ? (
                      <div className={`p-2.5 rounded-2xl bg-slate-900/80 border flex items-center justify-between gap-2 shadow-sm animate-fade-in ${
                        pendingJobsCount === 0 ? 'border-amber-500/45' : 'border-emerald-500/35'
                      }`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full animate-pulse shrink-0 ${
                            pendingJobsCount === 0 ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]' : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]'
                          }`} />
                          <div className="min-w-0">
                            <p className={`text-[11px] font-bold truncate ${pendingJobsCount === 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
                              {pendingJobsCount === 0
                                ? '🏁 Finalizar jornada pendiente'
                                : `Jornada en curso • Salida: ${workday.start_time}`}
                            </p>
                            <p className="text-[9.5px] text-slate-400 truncate">
                              {pendingJobsCount === 0
                                ? 'Confirma a dónde te diriges para sumar las millas finales'
                                : `${computedTravesia.totalMiles.toFixed(1)} mi acumuladas entre paradas`}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={isClosingWorkday}
                          onClick={handleOpenClosePrompt}
                          className="px-2.5 py-1 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-[10px] transition active:scale-95 cursor-pointer shrink-0"
                          title="Cerrar la jornada y elegir el destino final"
                        >
                          {isClosingWorkday ? 'Cerrando...' : '🏁 Finalizar'}
                        </button>
                      </div>
                    ) : workday.status === 'completed' ? (
                      <div className="p-2 rounded-2xl bg-slate-900/60 border border-white/10 flex items-center justify-between gap-2 shadow-sm animate-fade-in">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-6 h-6 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                            <CheckCheck className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-[10.5px] font-bold text-slate-200 truncate">
                              Jornada cerrada ({Number(workday.total_miles || 0).toFixed(1)} mi • {formatWorkdayHours(workday.total_minutes)})
                            </p>
                            <p className="text-[9px] text-slate-400 truncate">
                              Salida: {workday.start_time} • Fin: {workday.end_time} • Retorno: +{Number(workday.return_miles || 0).toFixed(1)} mi
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleReopenWorkday}
                          className="px-2 py-0.5 rounded-lg text-[9px] font-bold text-slate-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition active:scale-95 cursor-pointer shrink-0"
                          title="Reabrir jornada si necesitas continuar trabajando hoy"
                        >
                          Reabrir
                        </button>
                      </div>
                    ) : null
                  )}

                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-black text-white uppercase tracking-wider">
                      Cola del Día ({activeOrders.length} trabajos)
                    </h3>
                  </div>

                  <div className="grid grid-cols-4 gap-1 bg-[#131b26] p-1 rounded-2xl border border-white/10 text-[10px] font-bold text-center shadow-md">
                    <button
                      type="button"
                      onClick={() => setStatusFilter('ALL')}
                      className={`py-1.5 rounded-xl transition font-black cursor-pointer ${
                        statusFilter === 'ALL'
                          ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                          : 'text-slate-400 hover:text-white border border-transparent'
                      }`}
                    >
                      Todos ({activeOrders.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('Completado')}
                      className={`py-1.5 rounded-xl transition font-black cursor-pointer ${
                        statusFilter === 'Completado'
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                          : 'text-slate-400 hover:text-white border border-transparent'
                      }`}
                    >
                      <span className="sm:hidden">Realiz. ({dayCompleted.length})</span>
                      <span className="hidden sm:inline">Realizados ({dayCompleted.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('Pendiente')}
                      className={`py-1.5 rounded-xl transition font-black cursor-pointer ${
                        statusFilter === 'Pendiente'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
                          : 'text-slate-400 hover:text-white border border-transparent'
                      }`}
                    >
                      <span className="sm:hidden">Pend. ({dayPending.length})</span>
                      <span className="hidden sm:inline">Pendientes ({dayPending.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('No Realizado')}
                      className={`py-1.5 rounded-xl transition font-black cursor-pointer ${
                        statusFilter === 'No Realizado'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
                          : 'text-slate-400 hover:text-white border border-transparent'
                      }`}
                    >
                      <span className="sm:hidden">Canc. ({dayCancelled.length})</span>
                      <span className="hidden sm:inline">Cancelados ({dayCancelled.length})</span>
                    </button>
                  </div>

                  <div className="space-y-2">
                    {activeOrders.filter(o => statusFilter === 'ALL' || o.status === statusFilter || (statusFilter === 'No Realizado' && o.status === 'Cancelado')).length === 0 ? (
                      <div className="bg-[#131b26] border border-white/10 rounded-2xl p-6 text-center space-y-2 select-none shadow-md my-4">
                        <p className="text-xs font-bold text-slate-300">
                          No se encontraron trabajos con el filtro "{statusFilter}"
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Prueba seleccionando otro estado para ver las órdenes del día.
                        </p>
                        <button
                          type="button"
                          onClick={() => setStatusFilter('ALL')}
                          className="mt-1 px-3 py-1 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/30 rounded-xl text-[11px] font-bold transition cursor-pointer"
                        >
                          Ver todos los trabajos ({activeOrders.length})
                        </button>
                      </div>
                    ) : (
                      activeOrders
                        .filter(o => statusFilter === 'ALL' || o.status === statusFilter || (statusFilter === 'No Realizado' && o.status === 'Cancelado'))
                        .map((ord, idx) => {
                        const isTarget = String(selectedOrder?.id) === String(ord.id);
                        const isCompleted = ord.status === 'Completado';
                        const isCancelled = ord.status === 'No Realizado' || ord.status === 'Cancelado';
                        const realStopNumber = Number(ord.route_order) > 0 ? Number(ord.route_order) : (activeOrders.findIndex(o => String(o.id) === String(ord.id)) + 1);
                        const stopIndex = activeOrders.findIndex(o => String(o.id) === String(ord.id));
                        const isFirstStop = stopIndex <= 0;
                        const isLastStop = stopIndex >= activeOrders.length - 1;
                        const legInfo = getLegInfoForOrder(ord, stopIndex >= 0 ? stopIndex : idx);

                        return (
                          <div
                            key={ord.id || idx}
                            onClick={() => handleSelectJob(ord)}
                            className={`p-3 rounded-2xl border cursor-pointer transition select-none flex items-center justify-between gap-2.5 ${
                              isTarget ? 'bg-[#152e4d]' : 'bg-[#1b2533]'
                            } ${
                              isCompleted
                                ? 'border-emerald-500/35 hover:border-emerald-500/50 shadow-emerald-500/5'
                                : isCancelled
                                ? 'border-rose-500/35 hover:border-rose-500/50 shadow-rose-500/5'
                                : 'border-amber-500/35 hover:border-amber-500/50 shadow-amber-500/5'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <span className={`w-6 h-6 rounded-full font-black text-xs flex items-center justify-center font-mono shrink-0 shadow-xs ${
                                isCompleted
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                                  : isCancelled
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/45'
                                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/45'
                              }`}>
                                {realStopNumber > 0 ? realStopNumber : idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-[10px] font-mono leading-tight">
                                  <span className="text-cyan-300 font-semibold">#{ord.job_id}</span>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                  <span className="text-xs font-bold truncate leading-tight text-white">
                                    {ord.address}
                                  </span>
                                  <span className="text-[10px] text-slate-400 font-mono shrink-0">
                                    {ord.city || 'Skokie'}
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5 font-mono truncate">
                                  <span>{ord.drop_footage || 0} ft</span>
                                  <span>•</span>
                                  <span className={ord.cable_type === 'EPON' ? 'text-amber-400 font-bold' : 'text-slate-300'}>{formatCableType(ord.cable_type)}</span>
                                  {(() => {
                                    const b = getBoreInfo(ord.bore_type);
                                    if (!b) return null;
                                    return (
                                      <>
                                        <span>•</span>
                                        <span className="text-[9px] font-medium text-slate-300 inline-flex items-center gap-1">
                                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${b.dotColor}`} />
                                          <span>{b.label}</span>
                                        </span>
                                      </>
                                    );
                                  })()}
                                </div>

                                {legInfo && (
                                  <div className={`mt-1 inline-flex items-center gap-1 text-[9.5px] font-bold px-1.5 py-0.5 rounded-md max-w-full truncate ${
                                    legInfo.isFirst
                                      ? 'text-cyan-300 bg-cyan-500/15 border border-cyan-400/30'
                                      : 'text-sky-300 bg-sky-500/15 border border-sky-400/30'
                                  }`}>
                                    <Car className={`h-2.5 w-2.5 shrink-0 ${legInfo.isFirst ? 'text-cyan-400' : 'text-sky-400'}`} />
                                    <span className="truncate">{legInfo.text}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <div className="text-right shrink-0">
                                <div className={`text-xs font-mono font-black ${
                                  isCancelled ? 'text-rose-400 line-through' : isCompleted ? 'text-emerald-400' : 'text-amber-400'
                                }`}>
                                  ${ord.rate_calculated ?? 100}
                                </div>
                                <span className={`text-[9px] font-bold uppercase ${
                                  isCompleted ? 'text-emerald-400' : isCancelled ? 'text-rose-400' : 'text-amber-400'
                                }`}>
                                  {ord.status}
                                </span>
                              </div>

                              {/* Tactile Up/Down Buttons directly in Drawer */}
                              <div 
                                className="flex flex-col gap-0.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  disabled={isFirstStop}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMoveStopUp(ord.id);
                                  }}
                                  className={`w-6 h-5 rounded-md flex items-center justify-center border text-[10px] font-bold transition ${
                                    isFirstStop
                                      ? 'opacity-20 border-slate-800 text-slate-600'
                                      : 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200 active:scale-90 cursor-pointer'
                                  }`}
                                  title="Subir parada en la ruta"
                                >
                                  <MoveUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isLastStop}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMoveStopDown(ord.id);
                                  }}
                                  className={`w-6 h-5 rounded-md flex items-center justify-center border text-[10px] font-bold transition ${
                                    isLastStop
                                      ? 'opacity-20 border-slate-800 text-slate-600'
                                      : 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200 active:scale-90 cursor-pointer'
                                  }`}
                                  title="Bajar parada en la ruta"
                                >
                                  <MoveDown className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

              </div>
            )}

          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
            {isMileageEnabled && isViewingToday && unclosedPastWorkday && (
              <div className="w-full max-w-xs sm:max-w-sm mb-4 p-2.5 rounded-2xl bg-amber-950/40 border border-amber-500/40 flex items-center justify-between gap-2 text-left">
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-amber-200 truncate">
                    ⚠️ Jornada del {formatDateFriendly(unclosedPastWorkday.date)} sin cerrar
                  </p>
                  <p className="text-[9.5px] text-amber-300/70 truncate">Ciérrala para registrar sus millas finales</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    openCloseForDateRef.current = unclosedPastWorkday.date;
                    if (onSelectDate) onSelectDate(unclosedPastWorkday.date);
                  }}
                  className="px-2.5 py-1 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/40 font-bold text-[10px] transition active:scale-95 cursor-pointer shrink-0"
                >
                  Cerrar ahora
                </button>
              </div>
            )}
            <MapPin className="h-8 w-8 text-slate-500 mb-2" />
            <p className="text-sm font-bold text-white">No hay órdenes para este día</p>
            <p className="text-xs text-slate-400 mt-1 mb-3">Escanea la foto de tu hoja o añade un trabajo manual.</p>
            <div className="grid grid-cols-2 gap-2.5 w-full max-w-xs sm:max-w-sm mx-auto pt-1">
              {onOpenScan && (
                <button
                  type="button"
                  onClick={onOpenScan}
                  className="py-2.5 px-3 bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-extrabold text-xs rounded-2xl shadow-lg shadow-cyan-500/20 flex items-center justify-center gap-1.5 transition active:scale-[0.98] cursor-pointer"
                >
                  <Camera className="h-4 w-4 stroke-[2.5]" />
                  <span>Escanear Foto</span>
                </button>
              )}
              <button
                type="button"
                onClick={onOpenAddJob}
                className="py-2.5 px-3 bg-[#182332] hover:bg-[#243140] text-slate-100 border border-white/10 font-extrabold text-xs rounded-2xl flex items-center justify-center gap-1.5 transition active:scale-[0.98] shadow-sm cursor-pointer"
              >
                <Plus className="h-4 w-4 stroke-[3] text-cyan-400" />
                <span>Añadir Trabajo</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 6. MODAL UNIFICADO: LISTA DE TRABAJOS Y ORGANIZADOR DE TRAVESÍA DEL DÍA */}
      {showDayJobsOverlay && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in modal-overlay-safe"
          style={{
            paddingTop: 'max(env(safe-area-inset-top, 0px) + 16px, 1.25rem)',
            paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 16px, 1.25rem)'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDayJobsOverlay(false);
          }}
        >
          <div className="bg-[#101722] border border-white/10 rounded-3xl w-full max-w-sm sm:max-w-md h-[80dvh] sm:h-[82dvh] modal-sheet-compact flex flex-col overflow-hidden shadow-2xl text-white transition-all">
            {/* Header */}
            <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between bg-slate-900/80 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-slate-950 shrink-0 shadow-md shadow-cyan-500/20">
                  <Route className="h-4 w-4 stroke-[2.5]" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-black text-white truncate">
                    Travesía y Trabajos del Día
                  </h3>
                  <p className="text-[10.5px] text-slate-400 font-semibold truncate">
                    {formatDateFriendly(activeDate)} • {tempOrdersList.length} {tempOrdersList.length === 1 ? 'parada' : 'paradas'}
                    {computedTravesia.totalMinutes > 0 && ` • 🚗 ${formatRouteDuration(computedTravesia.totalMinutes, false)} (${computedTravesia.totalMiles.toFixed(1)} mi)`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDayJobsOverlay(false)}
                className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-400 hover:text-white flex items-center justify-center transition cursor-pointer"
                title="Cerrar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Quick KPI Bar with Travesía Summary */}
            <div className="grid grid-cols-3 gap-2 px-4 py-2.5 bg-[#0d141e] border-b border-white/5 shrink-0 text-center">
              <div className="bg-[#16202c] p-2 rounded-xl border border-white/5">
                <span className="text-[9px] uppercase tracking-wider text-slate-400 font-bold block">
                  Total Estimado
                </span>
                <span className="text-sm font-black text-emerald-400 font-mono">
                  ${tempOrdersList
                    .filter((o) => o.status !== 'No Realizado' && o.status !== 'Cancelado')
                    .reduce((sum, o) => sum + (parseFloat(o.rate_calculated) || 0), 0)
                    .toFixed(2)}
                </span>
              </div>
              <div className="bg-[#16202c] p-2 rounded-xl border border-white/5">
                <span className="text-[9px] uppercase tracking-wider text-slate-400 font-bold block">
                  Travesía Total
                </span>
                <span className="text-xs sm:text-[13px] font-black text-sky-300 font-mono truncate block">
                  {computedTravesia.totalMinutes > 0
                    ? formatRouteDuration(computedTravesia.totalMinutes, false)
                    : tempOrdersList.length > 1
                    ? `${Math.round(tempOrdersList.length * 8)} min`
                    : '0 min'}
                </span>
                <span className="text-[9.5px] text-slate-400 font-mono block mt-0.5">
                  {computedTravesia.totalMiles > 0
                    ? `${computedTravesia.totalMiles.toFixed(1)} mi`
                    : tempOrdersList.length > 1
                    ? `${(tempOrdersList.length * 3.2).toFixed(1)} mi`
                    : '0.0 mi'}
                </span>
              </div>
              <div className="bg-[#16202c] p-2 rounded-xl border border-white/5">
                <span className="text-[9px] uppercase tracking-wider text-slate-400 font-bold block">
                  Realizados
                </span>
                <span className="text-sm font-black text-white font-mono">
                  {tempOrdersList.filter(o => o.status === 'Completado').length} / {tempOrdersList.length}
                </span>
              </div>
            </div>

            {/* Auto Optimize Shortest / Furthest Route Action Bar */}
            <div className="px-4 py-2 bg-[#0e1622] border-b border-white/5 shrink-0 space-y-1.5">
              <div className="grid grid-cols-2 gap-2">
                {/* Botón 1: Más cercano primero (Azul fuerte) */}
                <button
                  type="button"
                  onClick={() => handleToggleOptimization('nearest')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition active:scale-95 cursor-pointer shadow-sm select-none ${
                    optimizationMode === 'nearest'
                      ? 'bg-blue-600 text-white font-black shadow-md shadow-blue-600/30'
                      : 'bg-[#16202c] hover:bg-[#1e2a3a] text-slate-300 hover:text-white border border-white/10'
                  }`}
                  title="Organizar por la ruta más corta"
                >
                  <Route className="h-4 w-4 shrink-0" />
                  <span>Más cercano</span>
                </button>

                {/* Botón 2: Más lejano primero (Azul claro, eliminando morado) */}
                <button
                  type="button"
                  onClick={() => handleToggleOptimization('furthest')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition active:scale-95 cursor-pointer shadow-sm select-none ${
                    optimizationMode === 'furthest'
                      ? 'bg-sky-400 text-slate-950 font-black shadow-md shadow-sky-400/30'
                      : 'bg-[#16202c] hover:bg-[#1e2a3a] text-slate-300 hover:text-white border border-white/10'
                  }`}
                  title="Organizar del más lejano al más cercano"
                >
                  <ArrowUpDown className="h-4 w-4 shrink-0" />
                  <span>Más lejano</span>
                </button>
              </div>

              {optimizedNotice && (
                <div className={`px-3 py-1.5 rounded-xl border text-[11px] font-bold flex items-center justify-between gap-2 ${
                  optimizedNotice.mode === 'nearest'
                    ? 'bg-blue-950/60 border-blue-500/30 text-blue-300'
                    : 'bg-sky-950/60 border-sky-500/30 text-sky-300'
                }`}>
                  <span className="truncate">
                    {optimizedNotice.mode === 'nearest' ? 'Ruta más cercana organizada' : 'Ruta más lejana organizada'}
                  </span>
                  <span className="font-mono text-white shrink-0 text-xs">
                    {optimizedNotice.totalMiles} mi
                  </span>
                </div>
              )}
            </div>

            {/* Status Filter Tabs - Segmented Grid 4 Columnas: Todos, Realizados, Pendientes, Cancelados */}
            <div className="px-3 sm:px-4 py-2 border-b border-white/10 bg-[#0f1722]/95 shrink-0">
              <div className="grid grid-cols-4 gap-1 bg-[#131b26] p-1 rounded-2xl border border-white/10 text-[10px] font-bold text-center shadow-md">
                {/* 1. Todos */}
                <button
                  type="button"
                  onClick={() => setOverlayStatusFilter('ALL')}
                  className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                    overlayStatusFilter === 'ALL'
                      ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                  title="Ver todos los trabajos"
                >
                  Todos ({tempOrdersList.length})
                </button>

                {/* 2. Realizados */}
                <button
                  type="button"
                  onClick={() => setOverlayStatusFilter('Completado')}
                  className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                    overlayStatusFilter === 'Completado'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                  title="Ver trabajos realizados"
                >
                  <span className="sm:hidden">Realiz. ({tempOrdersList.filter(o => o.status === 'Completado').length})</span>
                  <span className="hidden sm:inline">Realizados ({tempOrdersList.filter(o => o.status === 'Completado').length})</span>
                </button>

                {/* 3. Pendientes */}
                <button
                  type="button"
                  onClick={() => setOverlayStatusFilter('Pendiente')}
                  className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                    overlayStatusFilter === 'Pendiente'
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                  title="Ver trabajos pendientes"
                >
                  <span className="sm:hidden">Pend. ({tempOrdersList.filter(o => o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado').length})</span>
                  <span className="hidden sm:inline">Pendientes ({tempOrdersList.filter(o => o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado').length})</span>
                </button>

                {/* 4. Cancelados */}
                <button
                  type="button"
                  onClick={() => setOverlayStatusFilter('No Realizado')}
                  className={`py-1.5 px-0.5 rounded-xl transition font-black truncate cursor-pointer ${
                    overlayStatusFilter === 'No Realizado'
                      ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                  title="Ver trabajos cancelados"
                >
                  <span className="sm:hidden">Canc. ({tempOrdersList.filter(o => o.status === 'No Realizado' || o.status === 'Cancelado').length})</span>
                  <span className="hidden sm:inline">Cancelados ({tempOrdersList.filter(o => o.status === 'No Realizado' || o.status === 'Cancelado').length})</span>
                </button>
              </div>
            </div>

            {/* Jobs List (Scrollable with Direct Tactile Arrow Position Control) */}
            <div 
              className="p-2.5 sm:p-3 space-y-2.5 overflow-y-auto flex-1 min-h-0 select-none scrollbar-none"
            >
              {tempOrdersList
                .filter(o => {
                  if (overlayStatusFilter === 'ALL') return true;
                  if (overlayStatusFilter === 'Pendiente') return o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado';
                  if (overlayStatusFilter === 'No Realizado') return o.status === 'No Realizado' || o.status === 'Cancelado';
                  return o.status === overlayStatusFilter;
                })
                .map((ord, idx) => {
                  const isCompleted = ord.status === 'Completado';
                  const isCancelled = ord.status === 'No Realizado' || ord.status === 'Cancelado';
                  const isReported = Boolean(ord.whatsapp_shared);
                  
                  const fullIdx = tempOrdersList.findIndex(x => String(x.id) === String(ord.id));
                  const stopNumber = (fullIdx >= 0 ? fullIdx : idx) + 1;
                  const isFirst = fullIdx === 0;
                  const isLast = fullIdx === tempOrdersList.length - 1;
                  const legInfo = getLegInfoForOrder(ord, fullIdx >= 0 ? fullIdx : idx);

                  return (
                    <div
                      key={ord.id || idx}
                      data-stop-idx={fullIdx}
                      className={`p-3 rounded-2xl border transition-all duration-150 select-none flex flex-col gap-2 bg-[#16202c]/90 ${
                        isCompleted
                          ? 'border-emerald-500/35 hover:border-emerald-500/50 shadow-emerald-500/5'
                          : isCancelled
                          ? 'border-rose-500/35 hover:border-rose-500/50 shadow-rose-500/5'
                          : 'border-amber-500/35 hover:border-amber-500/50 shadow-amber-500/5'
                      }`}
                    >
                      {/* Top Row: Position Badge + Address Info + Rate, Status & Up/Down Arrow Buttons */}
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                          {/* Direct Position Indicator Badge */}
                          <div
                            className={`w-7 h-7 rounded-full font-black text-xs font-mono flex items-center justify-center text-center shrink-0 shadow-xs ${
                              isCompleted
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/45'
                                : isCancelled
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/45'
                                : 'bg-amber-500/20 text-amber-300 border border-amber-500/45'
                            }`}
                            title={`Parada #${stopNumber}`}
                          >
                            {stopNumber}
                          </div>

                          {/* Job Details */}
                          <div className="min-w-0 flex-1">
                            <div className="text-[10px] sm:text-[10.5px] font-mono leading-tight">
                              <span className="text-cyan-300 font-semibold">#{ord.job_id}</span>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                              <span className="text-xs font-bold truncate leading-tight text-white">
                                {ord.address}
                              </span>
                              <span className="text-[10px] sm:text-[10.5px] text-slate-400 font-mono shrink-0">
                                {ord.city || 'Skokie'}
                              </span>
                            </div>
                            <div className="text-[10px] sm:text-[10.5px] text-slate-400 flex items-center gap-1.5 mt-0.5 truncate font-mono">
                              <span>{ord.drop_footage || 0} ft</span>
                              <span>•</span>
                              <span className={ord.cable_type === 'EPON' ? 'text-amber-400 font-bold' : 'text-slate-300'}>{formatCableType(ord.cable_type)}</span>
                              {(() => {
                                const b = getBoreInfo(ord.bore_type);
                                if (!b) return null;
                                return (
                                  <>
                                    <span>•</span>
                                    <span className="text-[9px] font-medium text-slate-300 inline-flex items-center gap-1">
                                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${b.dotColor}`} />
                                      <span>{b.label}</span>
                                    </span>
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </div>

                        {/* Right: Rate, Status & Tactile Up/Down Buttons */}
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right flex flex-col items-end">
                            <div className={`text-xs font-mono font-black ${
                              isCancelled ? 'text-rose-400 line-through' : isCompleted ? 'text-emerald-400' : 'text-amber-400'
                            }`}>
                              ${ord.rate_calculated ?? 100}
                            </div>
                            <span className={`text-[9px] font-bold uppercase ${
                              isReported
                                ? 'text-blue-400'
                                : isCompleted
                                ? 'text-emerald-400'
                                : isCancelled
                                ? 'text-rose-400'
                                : 'text-amber-400'
                            }`}>
                              {isReported ? 'Reportado' : (ord.status || 'Pendiente')}
                            </span>
                          </div>

                          <div 
                            className="flex flex-col gap-0.5 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={isFirst}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveStopUp(ord.id);
                              }}
                              className={`w-6 h-5 rounded-md flex items-center justify-center border text-[10px] font-bold transition ${
                                isFirst
                                  ? 'opacity-20 border-slate-800 text-slate-600'
                                  : 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200 active:scale-90 cursor-pointer'
                              }`}
                              title="Subir parada en la ruta"
                            >
                              <MoveUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isLast}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveStopDown(ord.id);
                              }}
                              className={`w-6 h-5 rounded-md flex items-center justify-center border text-[10px] font-bold transition ${
                                isLast
                                  ? 'opacity-20 border-slate-800 text-slate-600'
                                  : 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-slate-200 active:scale-90 cursor-pointer'
                              }`}
                              title="Bajar parada en la ruta"
                            >
                              <MoveDown className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Bottom Sub-row: Inter-Stop Travel Time & Distance + "Ver en Mapa" Button */}
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5">
                        <div className="min-w-0 flex-1 overflow-hidden">
                          {legInfo ? (
                            <div className={`inline-flex items-center gap-1.5 text-[10px] font-bold px-2 py-0.5 rounded-lg max-w-[200px] sm:max-w-xs truncate ${
                              legInfo.isFirst 
                                ? 'text-cyan-300 bg-cyan-500/10 border border-cyan-500/20' 
                                : 'text-sky-300 bg-sky-500/15 border border-sky-400/30'
                            }`}>
                              <Car className="h-3 w-3 text-sky-400 shrink-0" />
                              <span className="truncate">{legInfo.text}</span>
                            </div>
                          ) : (
                            <span className="text-[10px] text-slate-400 font-mono">Punto de ruta</span>
                          )}
                        </div>

                        {/* Explicit button to view on map and close modal */}
                        <button
                          type="button"
                          onClick={() => {
                            handleSelectJob(ord);
                            setShowDayJobsOverlay(false);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-400/30 text-[10.5px] font-bold transition active:scale-95 cursor-pointer shrink-0 shadow-xs whitespace-nowrap"
                          title="Ver y centrar esta parada en el mapa"
                        >
                          <Navigation className="h-3 w-3 fill-cyan-400/20 text-cyan-400 shrink-0" />
                          <span>Ver mapa</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

              {tempOrdersList.length > 0 && tempOrdersList.filter(o => {
                if (overlayStatusFilter === 'ALL') return true;
                if (overlayStatusFilter === 'Pendiente') return o.status !== 'Completado' && o.status !== 'No Realizado' && o.status !== 'Cancelado';
                if (overlayStatusFilter === 'No Realizado') return o.status === 'No Realizado' || o.status === 'Cancelado';
                  return o.status === overlayStatusFilter;
              }).length === 0 && (
                <div className="bg-[#131b26] border border-white/10 rounded-2xl p-6 text-center space-y-2 select-none shadow-md my-4">
                  <p className="text-xs font-bold text-slate-300">
                    No se encontraron trabajos con el filtro "{overlayStatusFilter}"
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Prueba seleccionando otro estado para ver las órdenes del día.
                  </p>
                  <button
                    type="button"
                    onClick={() => setOverlayStatusFilter('ALL')}
                    className="mt-1 px-3 py-1 bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25 border border-cyan-500/30 rounded-xl text-[11px] font-bold transition cursor-pointer"
                  >
                    Ver todos los trabajos ({tempOrdersList.length})
                  </button>
                </div>
              )}

              {tempOrdersList.length === 0 && (
                <EmptyStateCard
                  icon={Clock}
                  iconColor="cyan"
                  title="No hay trabajos registrados"
                  description="No tienes órdenes registradas para esta jornada aún. Escanea una foto o añade un trabajo."
                />
              )}
            </div>

            {/* Footer: Añadir a la izquierda, Guardar Orden a la derecha (Cerrar se retiró pues ya está la X arriba) */}
            <div className="px-4 py-3 border-t border-white/10 bg-slate-900/80 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5">
                {onOpenScan && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowDayJobsOverlay(false);
                      onOpenScan();
                    }}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 text-xs font-black transition active:scale-95 cursor-pointer shadow-sm"
                  >
                    <Camera className="h-3.5 w-3.5 stroke-[2.5]" />
                    <span>Foto</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowDayJobsOverlay(false);
                    if (onOpenAddJob) onOpenAddJob();
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 hover:text-white text-xs font-bold transition active:scale-95 cursor-pointer border border-white/10 shadow-sm"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[3]" />
                  <span>Añadir</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleSaveTripOrder}
                disabled={isSavingTrip}
                className={`px-4 py-2 text-xs font-black rounded-xl shadow-lg transition active:scale-95 flex items-center gap-1.5 cursor-pointer ${
                  hasOrderChanged
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/25 ring-2 ring-emerald-400/30'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700'
                }`}
                title="Guardar orden de paradas"
              >
                <Check className="h-4 w-4 stroke-[3]" />
                <span>{isSavingTrip ? 'Guardando...' : 'Guardar Orden'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. MODAL FINANCIERO Y ARQUEO DE GANANCIAS DEL DÍA */}
      <DayFinancialModal
        isOpen={showFinancialModal}
        onClose={() => setShowFinancialModal(false)}
        activeDate={activeDate}
        orders={activeOrders}
        onSelectJob={handleSelectJob}
        onOpenPhotos={onOpenPhotos}
        onOpenShareModal={onOpenShareModal}
        localSharedMap={localSharedMap}
        workday={workday}
        isMileageEnabled={isMileageEnabled}
        onWorkdayUpdated={(updated) => {
          if (updated) setWorkday(updated);
        }}
      />

      {/* 8. MICRO-MODAL INICIO DE JORNADA (PASO 1) */}
      {showStartWorkdayPrompt && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in select-none"
          onClick={() => setShowStartWorkdayPrompt(false)}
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
                onClick={() => setShowStartWorkdayPrompt(false)}
                className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 flex items-center justify-center transition active:scale-90 cursor-pointer shrink-0 -mr-1 -mt-1"
                title="Cerrar"
              >
                <X className="h-4 w-4 stroke-[2.5]" />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Registraremos tu hora de salida y tu ubicación actual como <span className="text-cyan-300 font-semibold">Punto A</span> para calcular automáticamente las millas de regreso al terminar el día.
            </p>

            <div className="p-3 rounded-2xl bg-slate-900/90 border border-white/10 space-y-1.5 text-xs font-mono">
              <div className="flex items-center justify-between text-slate-400">
                <span>Hora de salida:</span>
                <span className="text-cyan-300 font-bold">{new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })}</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Punto A (Origen):</span>
                <span className="text-slate-200 truncate max-w-[180px]">{userLocation?.lat ? 'Ubicación GPS en vivo' : (pendingNavOrder?.address || 'Ubicación actual')}</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>Destino:</span>
                <span className="text-emerald-400 font-bold truncate max-w-[180px]">{pendingNavOrder?.address || 'Parada seleccionada'}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={handleViewOnlyMap}
                className="py-2.5 px-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white font-bold text-xs transition active:scale-95 cursor-pointer text-center"
              >
                Solo ver en mapa
              </button>
              <button
                type="button"
                onClick={handleStartWorkdayConfirmed}
                className="py-2.5 px-3 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-black text-xs transition active:scale-95 shadow-lg shadow-cyan-500/25 cursor-pointer text-center"
              >
                🚀 Iniciar Jornada
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8b. VENTANA DE CIERRE DE JORNADA (Punto A u otra dirección) */}
      <CloseWorkdayPrompt
        isOpen={showClosePrompt && Boolean(workday && workday.status === 'in_progress' && workday.start_time)}
        onLater={handleCloseLater}
        onConfirm={(destination) => handleExecuteCloseWorkday({ manual: true, destination })}
        isClosing={isClosingWorkday}
        dateLabel={formatDateFriendly(activeDate)}
        isPastDate={!isViewingToday}
        startTime={workday?.start_time || ''}
        startAddress={workday?.start_address || ''}
        lastStopAddress={(() => {
          const visited = orderVisitedStopsForIrs(activeOrders);
          const last = visited[visited.length - 1];
          return last ? `${last.address || ''}${last.city ? `, ${last.city}` : ''}` : '';
        })()}
        pendingCount={pendingJobsCount}
        proximity={userLocation?.lat ? { lat: userLocation.lat, lng: userLocation.lng } : null}
        fromCoords={closePromptFromCoords}
        pointACoords={
          workday?.start_latitude && workday?.start_longitude
            ? { lat: Number(workday.start_latitude), lng: Number(workday.start_longitude) }
            : null
        }
      />

      {/* 9. NOTIFICACIÓN TOAST DE JORNADA */}
      {workdayToast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-sm w-[90%] px-4 py-2.5 rounded-2xl bg-slate-900/95 border border-cyan-500/40 text-cyan-200 text-xs font-semibold shadow-2xl flex items-center gap-2 animate-fade-in backdrop-blur-md">
          <Sparkles className="h-4 w-4 text-cyan-400 shrink-0" />
          <span className="flex-1 leading-snug">{workdayToast.message}</span>
          <button 
            type="button" 
            onClick={() => setWorkdayToast(null)} 
            className="text-slate-400 hover:text-white shrink-0 p-1"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

    </div>
  );
}
