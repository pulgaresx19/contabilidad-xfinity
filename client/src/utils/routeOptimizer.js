// High-precision geographic distance and TSP sequence optimizer for dispatch routes

export const DEFAULT_LNG_LAT = [-87.734557, 42.033592]; // Skokie / Chicago

// Haversine formula distance with road detour factor (~1.25x direct flight line)
export function getEstimatedDrivingMiles(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 0;
  const R = 3958.8; // Radius of Earth in miles
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c * 1.25;
}

// Helper to get cached real road miles if available, otherwise Haversine road estimate
export function getBestPairMiles(lat1, lng1, lat2, lng2, routeCache = null) {
  if (!lat1 || !lng1 || !lat2 || !lng2) return 0;
  if (routeCache) {
    const key = `${Number(lng1).toFixed(5)},${Number(lat1).toFixed(5)}->${Number(lng2).toFixed(5)},${Number(lat2).toFixed(5)}`;
    const cached = routeCache.get(key);
    if (cached && cached.shortest && cached.shortest.miles > 0) {
      return cached.shortest.miles;
    }
  }
  return getEstimatedDrivingMiles(lat1, lng1, lat2, lng2);
}

// Calculate total driving distance for a full journey
export function calculateTotalTripMiles(ordersList, startPoint, routeCache = null) {
  if (!ordersList || ordersList.length === 0) return 0;
  let total = 0;
  let prev = startPoint;
  for (const ord of ordersList) {
    if (ord.latitude && ord.longitude) {
      if (prev && prev.lat && prev.lng) {
        total += getBestPairMiles(prev.lat, prev.lng, ord.latitude, ord.longitude, routeCache);
      }
      prev = { lat: ord.latitude, lng: ord.longitude };
    }
  }
  return total;
}

// Smart Travesía Optimizer: Keeps completed/cancelled jobs locked at top and optimizes remaining pending stops
export function optimizeStopsSequence(ordersList, startPoint, mode = 'nearest', routeCache = null) {
  if (!ordersList || ordersList.length <= 1) return ordersList;

  const isDone = (o) => o.status === 'Completado' || o.status === 'No Realizado' || o.status === 'Cancelado';
  const doneOrders = ordersList.filter(isDone);
  const pendingOrders = ordersList.filter(o => !isDone(o));

  // If there are both finished jobs and pending jobs, keep finished jobs locked at the top
  const shouldLockDone = doneOrders.length > 0 && pendingOrders.length > 0;
  const lockedPrefix = shouldLockDone ? doneOrders : [];
  const poolToOptimize = shouldLockDone ? pendingOrders : ordersList;

  const valid = poolToOptimize.filter(o => o.latitude && o.longitude);
  const invalid = poolToOptimize.filter(o => !o.latitude || !o.longitude);

  if (valid.length <= 1) {
    return [...lockedPrefix, ...valid, ...invalid].map((ord, idx) => ({
      ...ord,
      route_order: idx + 1
    }));
  }

  // Determine starting position for the next pending stop
  const lastLockedWithCoords = [...lockedPrefix].reverse().find(o => o.latitude && o.longitude);
  let currentPos = startPoint || (
    lastLockedWithCoords
      ? { lat: lastLockedWithCoords.latitude, lng: lastLockedWithCoords.longitude }
      : (valid[0] ? { lat: valid[0].latitude, lng: valid[0].longitude } : null)
  );

  const unvisited = [...valid];
  const optimized = [];

  while (unvisited.length > 0) {
    let bestIdx = 0;
    let minDistance = Infinity;

    for (let i = 0; i < unvisited.length; i++) {
      const ord = unvisited[i];
      const dist = currentPos 
        ? getBestPairMiles(currentPos.lat, currentPos.lng, ord.latitude, ord.longitude, routeCache)
        : 0;
      if (dist < minDistance) {
        minDistance = dist;
        bestIdx = i;
      }
    }

    const nextStop = unvisited.splice(bestIdx, 1)[0];
    optimized.push(nextStop);
    currentPos = { lat: nextStop.latitude, lng: nextStop.longitude };
  }

  const finalValid = mode === 'furthest' ? [...optimized].reverse() : optimized;

  return [...lockedPrefix, ...finalValid, ...invalid].map((ord, idx) => ({
    ...ord,
    route_order: idx + 1
  }));
}
