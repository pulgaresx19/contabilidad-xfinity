import { getLocalDateStr } from '../utils/dateUtils';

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
      return await res.json();
    }
  } catch (err) {
    console.error('Error starting workday:', err);
  }
  return null;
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
  totalMinutes = 0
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
        total_minutes: totalMinutes
      })
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('Error closing workday:', err);
  }
  return null;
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
