/**
 * Reglas de millas IRS para paradas de la jornada.
 */

/**
 * Lee el ajuste "Control de millas" desde la caché local de ajustes.
 * La pregunta "¿Llegaste al lugar?" solo se muestra cuando está activado.
 */
export function isMileageTrackingEnabled() {
  try {
    const cached = localStorage.getItem('xfinity_cached_settings');
    if (!cached) return false;
    const s = JSON.parse(cached);
    return s?.mileage_tracking_enabled === '1' || s?.mileage_tracking_enabled === true || s?.mileage_tracking_enabled === 1;
  } catch (_) {
    return false;
  }
}

/**
 * ¿Esta parada suma millas al cierre de jornada?
 * - Completado: siempre.
 * - No Realizado / Cancelado: sí, salvo que se respondiera "No, nunca fui" (visited_site === 0).
 *   Sin respuesta (históricos) se trata como "Sí fui".
 * - Pendiente: nunca.
 */
export function countsForIrsMileage(order) {
  if (!order) return false;
  if (order.status === 'Completado') return true;
  if (order.status === 'No Realizado' || order.status === 'Cancelado') {
    return !(order.visited_site === 0 || order.visited_site === '0' || order.visited_site === false);
  }
  return false;
}

/**
 * Paradas que cuentan para millas IRS, en el ORDEN REAL en que se hicieron.
 * - Si todas tienen hora de terminado (completed_at), se ordenan por esa hora.
 * - Si alguna no la tiene (trabajos viejos), se usa el orden de la travesía recibido (igual que antes).
 * @param {Array} ordersInTravesiaOrder Órdenes del día ya ordenadas por route_order.
 */
export function orderVisitedStopsForIrs(ordersInTravesiaOrder) {
  const visited = (Array.isArray(ordersInTravesiaOrder) ? ordersInTravesiaOrder : []).filter(countsForIrsMileage);
  const ts = (o) => {
    const t = o?.completed_at ? new Date(o.completed_at).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  };
  if (visited.length < 2 || visited.some((o) => ts(o) === null)) return visited;
  return visited
    .map((o, idx) => ({ o, idx, t: ts(o) }))
    .sort((a, b) => (a.t - b.t) || (a.idx - b.idx))
    .map((x) => x.o);
}
