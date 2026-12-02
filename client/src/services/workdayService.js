import { getLocalDateStr } from '../utils/dateUtils';
import { reverseGeocodeCoords, MAPBOX_TOKEN } from '../utils/mapboxGeocode';
import { orderVisitedStopsForIrs, isMileageTrackingEnabled } from '../utils/irsMileage';
import { getEstimatedDrivingMiles } from '../utils/routeOptimizer';

export async function getAllWorkdays(year = 'ALL') {
  try {
    const query = year && year !== 'ALL' ? `?year=${encodeURIComponent(year)}` : '';
    const res = await fetch(`/api/workdays${query}`);
    if (res.ok) {
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    }
  } catch (err) {
    console.warn('Error fetching all workdays:', err);
  }
  return [];
}

export async function getWorkday(date = getLocalDateStr()) {
  try {
    const res = await fetch(`/api/workdays/${date}`);
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.warn('Error fetching workday:', err);
  }
  return { date, status: 'none' };
}

export async function startWorkday({ date = getLocalDateStr(), startTime, latitude, longitude, address }) {
  try {
    const res = await fetch('/api/workdays/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        start_time: startTime || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
        start_latitude: latitude,
        start_longitude: longitude,
        start_address: address
      })
    });
    if (res.ok) {
      const data = await res.json();
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: data } }));
      } catch (_) {}
      return data;
    }
  } catch (err) {
    console.error('Error starting workday:', err);
  }
  return null;
}

/**
 * Obtiene la ubicación GPS actual (si no se pasó una) e inicia la jornada fiscal.
 * Punto A SOLO con GPS real; sin señal, se guarda vacío para no inventar millas.
 */
export async function startWorkdayWithGps({ date = getLocalDateStr(), liveGps = null, resolvedAddress = null } = {}) {
  let resolvedGps = liveGps;
  if ((!resolvedGps || !resolvedGps.lat) && typeof navigator !== 'undefined' && navigator.geolocation) {
    try {
      resolvedGps = await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve(null),
          { enableHighAccuracy: true, timeout: 3000, maximumAge: 60000 }
        );
      });
    } catch (_) {}
  }

  const hasRealGps = Boolean(resolvedGps && resolvedGps.lat && resolvedGps.lng);
  const startLat = hasRealGps ? resolvedGps.lat : null;
  const startLng = hasRealGps ? resolvedGps.lng : null;
  let startAddress = 'Sin GPS al iniciar';
  if (hasRealGps) {
    startAddress = resolvedAddress || (await reverseGeocodeCoords(startLat, startLng)) || 'Punto de Salida (GPS)';
  }
  const nowTime = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

  const workday = await startWorkday({
    date,
    startTime: nowTime,
    latitude: startLat,
    longitude: startLng,
    address: startAddress
  });

  const toastMessage = workday
    ? (hasRealGps
        ? `🚀 Jornada iniciada (${nowTime}). Punto A guardado para cálculo de regreso.`
        : `🚀 Jornada iniciada (${nowTime}). Sin GPS: al cerrar, elige "Otra dirección" para el regreso.`)
    : null;

  return { workday, hasRealGps, nowTime, toastMessage };
}

export async function closeWorkday({
  date = getLocalDateStr(),
  endTime,
  endLatitude,
  endLongitude,
  endAddress,
  returnMiles = 0,
  returnMinutes = 0,
  driveMiles = 0,
  totalMiles = 0,
  totalMinutes = 0,
  routeLegs = null,
  returnLeg = null
}) {
  try {
    const res = await fetch('/api/workdays/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        end_time: endTime || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
        end_latitude: endLatitude,
        end_longitude: endLongitude,
        end_address: endAddress,
        return_miles: returnMiles,
        return_minutes: returnMinutes,
        drive_miles: driveMiles,
        total_miles: totalMiles,
        total_minutes: totalMinutes,
        route_legs: routeLegs,
        return_leg: returnLeg
      })
    });
    if (res.ok) {
      const data = await res.json();
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: data } }));
      } catch (_) {}
      return data;
    }
  } catch (err) {
    console.error('Error closing workday:', err);
  }
  return null;
}

async function computeLegDistance(fromLat, fromLng, toLat, toLng) {
  if (!fromLat || !fromLng || !toLat || !toLng) {
    return { miles: 0, minutes: 0, estimated: true };
  }
  if (MAPBOX_TOKEN) {
    try {
      const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${Number(fromLng).toFixed(5)},${Number(fromLat).toFixed(5)};${Number(toLng).toFixed(5)},${Number(toLat).toFixed(5)}?overview=false&access_token=${MAPBOX_TOKEN}`;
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
  const est = Number((getEstimatedDrivingMiles(fromLat, fromLng, toLat, toLng) || 0).toFixed(1));
  return { miles: est, minutes: Math.round(est * 2.2), estimated: true };
}

function formatStopLabel(stop) {
  if (!stop) return 'Parada';
  return [stop.address, stop.city].filter(Boolean).join(', ') || 'Parada';
}

async function buildRouteLegsList(workday, orders = []) {
  const completedStops = orderVisitedStopsForIrs(orders);
  const geoCompleted = completedStops.filter(o => o.latitude && o.longitude && !o.is_approx_geo);
  const existingLegs = Array.isArray(workday?.legs)
    ? workday.legs.filter(l => l.leg_type === 'route')
    : [];

  const points = [];
  if (workday?.start_latitude && workday?.start_longitude) {
    points.push({
      label: workday.start_address || 'Punto A',
      lat: Number(workday.start_latitude),
      lng: Number(workday.start_longitude),
      orderId: null
    });
  }
  geoCompleted.forEach((s) => {
    points.push({
      label: formatStopLabel(s),
      lat: Number(s.latitude),
      lng: Number(s.longitude),
      orderId: s.id != null ? Number(s.id) : null
    });
  });

  if (points.length < 2) return [];

  const legs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const fromPt = points[i];
    const toPt = points[i + 1];
    // Reutilizar tramo exacto ya calculado si origen/destino/orden coinciden
    const cached = existingLegs.find(
      (l) =>
        !l.estimated &&
        Number(l.order_id || 0) === Number(toPt.orderId || 0) &&
        Math.abs(Number(l.from_lat) - fromPt.lat) < 0.0002 &&
        Math.abs(Number(l.from_lng) - fromPt.lng) < 0.0002 &&
        Math.abs(Number(l.to_lat) - toPt.lat) < 0.0002 &&
        Math.abs(Number(l.to_lng) - toPt.lng) < 0.0002
    );

    const dist = cached
      ? { miles: Number(cached.miles) || 0, minutes: Number(cached.minutes) || 0, estimated: false }
      : await computeLegDistance(fromPt.lat, fromPt.lng, toPt.lat, toPt.lng);

    legs.push({
      from_label: fromPt.label,
      to_label: toPt.label,
      from_lat: fromPt.lat,
      from_lng: fromPt.lng,
      to_lat: toPt.lat,
      to_lng: toPt.lng,
      order_id: toPt.orderId,
      miles: dist.miles,
      minutes: dist.minutes,
      estimated: dist.estimated
    });
  }
  return legs;
}

/**
 * Sincroniza tramo a tramo en tiempo real cuando una orden cambia a Completado, No Realizado o Pendiente.
 */
export async function syncRouteLegsForDate({ date = getLocalDateStr(), orders = [] } = {}) {
  try {
    if (!isMileageTrackingEnabled()) return null;
    const workday = await getWorkday(date);
    if (!workday || workday.status !== 'in_progress' || !workday.start_time) return null;

    const legs = await buildRouteLegsList(workday, orders);
    const res = await fetch('/api/workdays/legs/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, legs })
    });
    if (res.ok) {
      const updated = await res.json();
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: updated } }));
      } catch (_) {}
      return updated;
    }
  } catch (err) {
    console.warn('Error syncing route legs:', err);
  }
  return null;
}

export async function deleteWorkdayLeg({ date, legId }) {
  try {
    const res = await fetch(`/api/workdays/leg/${encodeURIComponent(date)}/${encodeURIComponent(legId)}`, {
      method: 'DELETE'
    });
    if (res.ok) {
      const updated = await res.json();
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: updated } }));
      } catch (_) {}
      return updated;
    }
  } catch (err) {
    console.error('Error deleting workday leg:', err);
  }
  return null;
}

export async function deleteWorkday(date) {
  try {
    const res = await fetch(`/api/workdays/${encodeURIComponent(date)}`, {
      method: 'DELETE'
    });
    if (res.ok) {
      const emptyWd = { date, status: 'none', legs: [], extra_trips: '[]', total_miles: 0 };
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: emptyWd } }));
      } catch (_) {}
      return true;
    }
  } catch (err) {
    console.error('Error deleting workday:', err);
  }
  return false;
}

export async function clearEntireDay(date) {
  try {
    const res = await fetch(`/api/days/${encodeURIComponent(date)}`, {
      method: 'DELETE'
    });
    if (res.ok) {
      const emptyWd = { date, status: 'none', legs: [], extra_trips: '[]', total_miles: 0 };
      try {
        window.dispatchEvent(new CustomEvent('xfinity-workday-updated', { detail: { date, workday: emptyWd } }));
      } catch (_) {}
      return await res.json();
    }
  } catch (err) {
    console.error('Error clearing entire day:', err);
  }
  return null;
}

/**
 * Calcula las millas reales IRS (Punto A -> paradas visitadas -> destino final) y cierra la jornada.
 */
export async function executeCloseWorkday({
  workday,
  orders = [],
  date = getLocalDateStr(),
  destination = { type: 'pointA' },
  liveGps = null
} = {}) {
  if (!workday || workday.status !== 'in_progress' || !workday.start_time) {
    return { closed: null, toastMessage: null };
  }

  const completedStops = orderVisitedStopsForIrs(orders);
  const geoCompleted = completedStops.filter(o => o.latitude && o.longitude && !o.is_approx_geo);
  const lastCompleted = geoCompleted.length > 0 ? geoCompleted[geoCompleted.length - 1] : null;

  const useLastCompletedCoords = Boolean(lastCompleted?.latitude && lastCompleted?.longitude);
  const fromLat = useLastCompletedCoords ? Number(lastCompleted.latitude) : (liveGps?.lat || null);
  const fromLng = useLastCompletedCoords ? Number(lastCompleted.longitude) : (liveGps?.lng || null);

  const startLat = workday.start_latitude ? Number(workday.start_latitude) : null;
  const startLng = workday.start_longitude ? Number(workday.start_longitude) : null;

  const isCustomDestination = destination?.type === 'custom' && destination.lat && destination.lng;
  const destLat = isCustomDestination ? Number(destination.lat) : startLat;
  const destLng = isCustomDestination ? Number(destination.lng) : startLng;
  const destLabel = isCustomDestination ? (destination.address || 'Otra dirección') : (workday.start_address || 'Punto A');

  let returnMiles = 0;
  let returnMinutes = 0;

  const precomputed = destination?.precomputed;
  if (precomputed && Number(precomputed.miles) > 0) {
    returnMiles = Number(Number(precomputed.miles).toFixed(1));
    returnMinutes = Math.round(Number(precomputed.minutes) || returnMiles * 2.2);
  } else if (destLat && destLng && fromLat && fromLng) {
    try {
      if (MAPBOX_TOKEN) {
        const dirUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${fromLng},${fromLat};${destLng},${destLat}?overview=false&access_token=${MAPBOX_TOKEN}`;
        const res = await fetch(dirUrl);
        if (res.ok) {
          const data = await res.json();
          if (data.routes && data.routes[0]) {
            returnMiles = Number((data.routes[0].distance * 0.000621371).toFixed(1));
            returnMinutes = Math.round(data.routes[0].duration / 60);
          }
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

  const routeLegs = await buildRouteLegsList(workday, orders);
  const driveMiles = Number(routeLegs.reduce((s, l) => s + (Number(l.miles) || 0), 0).toFixed(1));

  const routeTotalMiles = Number((driveMiles + returnMiles).toFixed(1));

  const parseTs = (ts) => {
    if (!ts) return null;
    const s = String(ts);
    const iso = /[TZ]/.test(s) ? s : `${s.replace(' ', 'T')}Z`;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  };
  const parseStartDate = () => {
    const m = String(workday.start_time || '').match(/(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s*m\.?)?/i);
    if (!m) return null;
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const ap = m[3] ? m[3].toLowerCase() : null;
    if (ap === 'p' && h < 12) h += 12;
    if (ap === 'a' && h === 12) h = 0;
    const [y, mo, d] = String(date).split('-').map(Number);
    if (!y || !mo || !d) return null;
    return new Date(y, mo - 1, d, h, min, 0, 0);
  };
  const startDate = parseStartDate();

  const finishedTimes = orders
    .filter(o => o.status === 'Completado' || o.status === 'No Realizado' || o.status === 'Cancelado')
    .map(o => parseTs(o.completed_at || o.updated_at))
    .filter(d => d && (!startDate || (d.getTime() >= startDate.getTime() && d.getTime() - startDate.getTime() <= 24 * 3600000)));
  const lastJobFinish = finishedTimes.length > 0
    ? new Date(Math.max(...finishedTimes.map(d => d.getTime())))
    : null;
  const isTodayClose = date === getLocalDateStr();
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

  const lastStopLabel = lastCompleted
    ? formatStopLabel(lastCompleted)
    : (workday.start_address || 'Última ubicación');

  const closed = await closeWorkday({
    date,
    endTime: nowEndTime,
    endLatitude: destLat,
    endLongitude: destLng,
    endAddress: isCustomDestination ? destLabel : `Punto A: ${destLabel}`,
    returnMiles,
    returnMinutes,
    driveMiles,
    totalMiles: routeTotalMiles,
    totalMinutes,
    routeLegs,
    returnLeg: {
      from_label: lastStopLabel,
      to_label: destLabel,
      from_lat: fromLat,
      from_lng: fromLng,
      estimated: false
    }
  });

  if (!closed) return { closed: null, toastMessage: null };

  try { sessionStorage.removeItem(`xfinity_close_prompt_later_${date}`); } catch (_) {}
  const reportedTotal = Number(closed.total_miles ?? routeTotalMiles).toFixed(1);
  const finalLegLabel = isCustomDestination ? `Hasta ${String(destLabel).split(',')[0]}` : 'Retorno a Punto A';
  const toastMessage = `🎉 ¡Jornada cerrada! ${finalLegLabel}: +${returnMiles} mi (${returnMinutes} min). Total día: ${reportedTotal} mi.`;

  return { closed, toastMessage };
}

export async function adjustWorkday({ date = getLocalDateStr(), startTime, endTime, totalMiles, totalMinutes, status }) {
  try {
    const res = await fetch('/api/workdays/adjust', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        start_time: startTime,
        end_time: endTime,
        total_miles: totalMiles,
        total_minutes: totalMinutes,
        status
      })
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('Error adjusting workday:', err);
  }
  return null;
}

export async function addWorkdayTrip({ date = getLocalDateStr(), destination, miles, tripType = 'round_trip', reason = 'Carga de material Drop Bury', minutes }) {
  try {
    const res = await fetch('/api/workdays/trip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        destination,
        miles,
        trip_type: tripType,
        reason,
        minutes
      })
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('Error adding workday trip:', err);
  }
  return null;
}

export async function deleteWorkdayTrip({ date = getLocalDateStr(), tripId }) {
  try {
    const res = await fetch(`/api/workdays/trip/${encodeURIComponent(date)}/${encodeURIComponent(tripId)}`, {
      method: 'DELETE'
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('Error deleting workday trip:', err);
  }
  return null;
}

// Calculates elapsed minutes between two time strings like "07:15 AM" and "03:45 PM"
export function calculateMinutesBetween(startTimeStr, endTimeStr) {
  if (!startTimeStr) return 0;
  try {
    const parseTime = (str) => {
      const match = String(str || '').match(/(\d+):(\d+)(?:\s*([ap])\.?\s*m\.?)?/i);
      if (!match) return null;
      let hours = parseInt(match[1], 10);
      const minutes = parseInt(match[2], 10);
      const ampm = match[3] ? `${match[3].toUpperCase()}M` : null;
      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;
      return hours * 60 + minutes;
    };

    const startMins = parseTime(startTimeStr);
    const endMins = endTimeStr ? parseTime(endTimeStr) : (new Date().getHours() * 60 + new Date().getMinutes());
    if (startMins == null || endMins == null) return 0;
    let diff = endMins - startMins;
    if (diff < 0) diff += 24 * 60; // Crosses midnight
    return diff;
  } catch (_) {
    return 0;
  }
}

export function formatWorkdayHours(minutes) {
  const mins = Math.max(0, Math.round(minutes || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}
