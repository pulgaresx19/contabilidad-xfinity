import * as localDb from './localDb';
import { compressImage, dataUrlToBlob } from './imageUtils';
import { recognizeDispatchSheet, parseDispatchLine } from './ocrService';
import { getAuraCoreUrl } from './auraService';
import { DEFAULT_RATE_CARD, normalizeRateCard } from '../utils/rateUtils';
import { isAuraPinAuthorized } from '../utils/pinAuth';
import { getLocalDateStr } from '../utils/dateUtils';

// Save reference to native fetch
const originalFetch = window.fetch;

// Create standard JSON Response
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Global fetch interceptor for /api/ and /uploads/
export function initApiAdapter() {
  window.fetch = async function (input, init = {}) {
    let url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();

    // 1. Intercept /uploads/ files
    if (url.startsWith('/uploads/')) {
      const filename = url.replace('/uploads/', '').split('?')[0];
      try {
        const db = await localDb.getDb();
        const tx = db.transaction(['job_photos', 'monthly_expenses', 'dispatch_sheets'], 'readonly');

        // Check job_photos
        const photos = await new Promise((res) => {
          const req = tx.objectStore('job_photos').getAll();
          req.onsuccess = () => res(req.result || []);
          req.onerror = () => res([]);
        });

        const match = photos.find((p) => p.filename === filename || p.filename.endsWith(filename));
        if (match && match.photo_data) {
          const blob = dataUrlToBlob(match.photo_data);
          return new Response(blob, {
            status: 200,
            headers: { 'Content-Type': blob.type || 'image/jpeg' }
          });
        }

        // Check monthly_expenses (tickets y comprobantes de gastos)
        const expenses = await new Promise((res) => {
          const req = tx.objectStore('monthly_expenses').getAll();
          req.onsuccess = () => res(req.result || []);
          req.onerror = () => res([]);
        });

        const cleanTarget = filename.replace(/^expenses\//, '');
        for (const exp of expenses) {
          if (!exp.receipt_photo || !exp.receipt_data) continue;
          let photoNames = [];
          let photoDataList = [];

          try {
            if (typeof exp.receipt_photo === 'string' && exp.receipt_photo.startsWith('[')) {
              photoNames = JSON.parse(exp.receipt_photo);
              photoDataList = typeof exp.receipt_data === 'string' && exp.receipt_data.startsWith('[')
                ? JSON.parse(exp.receipt_data)
                : [exp.receipt_data];
            } else {
              photoNames = [exp.receipt_photo];
              photoDataList = [exp.receipt_data];
            }
          } catch (e) {
            photoNames = [exp.receipt_photo];
            photoDataList = [exp.receipt_data];
          }

          const idx = photoNames.findIndex((name) => {
            if (!name) return false;
            const cleanName = String(name).replace(/^expenses\//, '');
            return cleanName === cleanTarget || name === filename || name.endsWith(cleanTarget);
          });

          if (idx !== -1 && photoDataList[idx]) {
            const blob = dataUrlToBlob(photoDataList[idx]);
            return new Response(blob, {
              status: 200,
              headers: { 'Content-Type': blob.type || 'image/jpeg' }
            });
          }
        }
      } catch (err) {
        console.warn('Local uploads fallback to network:', err);
      }
      return originalFetch(input, init);
    }

    // 2. Intercept /api/ routes
    if (url.startsWith('/api/')) {
      try {
        const cleanUrl = url.split('?')[0];
        const searchParams = new URL(url, window.location.origin).searchParams;

        // --- SETTINGS RESET RATE CARD ---
        if (cleanUrl === '/api/settings/reset-rate-card' && method === 'POST') {
          const updated = await localDb.updateSettings({ rate_card: DEFAULT_RATE_CARD });
          try { localStorage.setItem('xfinity_cached_settings', JSON.stringify(updated)); } catch (_) {}
          try {
            if (originalFetch) {
              await originalFetch('/api/settings/reset-rate-card', { method: 'POST' });
            }
          } catch (netErr) {}
          return jsonResponse({ success: true, rate_card: DEFAULT_RATE_CARD, settings: updated });
        }

        // --- WORKDAYS & MILEAGE ---
        if (cleanUrl === '/api/workdays' && method === 'GET') {
          const yearFilter = searchParams.get('year');
          const mergedMap = new Map();

          // 1. Recolectar jornadas almacenadas en localStorage
          try {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              if (k && k.startsWith('xfinity_workday_')) {
                const raw = localStorage.getItem(k);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (parsed && parsed.date) {
                  mergedMap.set(parsed.date, parsed);
                }
              }
            }
          } catch (_) {}

          // 2. Sincronizar con backend SQLite si está disponible
          if (originalFetch) {
            try {
              const res = await originalFetch(input, init);
              if (res.ok) {
                const rows = await res.json();
                if (Array.isArray(rows)) {
                  rows.forEach((row) => {
                    if (row && row.date) {
                      mergedMap.set(row.date, row);
                      try { localStorage.setItem(`xfinity_workday_${row.date}`, JSON.stringify(row)); } catch (_) {}
                    }
                  });
                }
              }
            } catch (_) {}
          }

          let result = Array.from(mergedMap.values());
          if (yearFilter && yearFilter !== 'ALL') {
            result = result.filter((r) => String(r.date || '').startsWith(`${yearFilter}-`));
          }
          result.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
          return jsonResponse(result);
        }

        const workdayMatch = cleanUrl.match(/^\/api\/workdays\/([^/]+)$/);
        if (workdayMatch && method === 'GET') {
          const dateParam = workdayMatch[1];
          let localWorkday = null;
          try {
            const cached = localStorage.getItem(`xfinity_workday_${dateParam}`);
            if (cached) localWorkday = JSON.parse(cached);
          } catch (_) {}

          if (originalFetch) {
            try {
              const res = await originalFetch(cleanUrl, init);
              if (res.ok) {
                const data = await res.json();
                if (data && data.status !== 'none') {
                  try { localStorage.setItem(`xfinity_workday_${dateParam}`, JSON.stringify(data)); } catch (_) {}
                  return jsonResponse(data);
                }
              }
            } catch (_) {}
          }
          return jsonResponse(localWorkday || { date: dateParam, status: 'none' });
        }

        if (cleanUrl === '/api/workdays/start' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          let existing = {};
          try {
            existing = JSON.parse(localStorage.getItem(`xfinity_workday_${body.date}`) || '{}');
          } catch (_) {}

          const existingExtra = Number(existing.extra_miles) || 0;
          const workdayRecord = {
            ...existing,
            date: body.date,
            start_time: body.start_time || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
            start_latitude: body.start_latitude,
            start_longitude: body.start_longitude,
            start_address: body.start_address,
            status: 'in_progress',
            extra_miles: existingExtra,
            total_miles: Number(existing.total_miles) || existingExtra,
            total_minutes: Number(existing.total_minutes) || 0
          };
          try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(workdayRecord)); } catch (_) {}

          if (originalFetch) {
            try {
              const res = await originalFetch(cleanUrl, init);
              if (res.ok) {
                const data = await res.json();
                try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(data)); } catch (_) {}
                return jsonResponse(data);
              }
            } catch (_) {}
          }
          return jsonResponse(workdayRecord);
        }

        if (cleanUrl === '/api/workdays/close' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          let existing = {};
          try {
            existing = JSON.parse(localStorage.getItem(`xfinity_workday_${body.date}`) || '{}');
          } catch (_) {}

          const existingExtra = Number(existing.extra_miles) || 0;
          const driveM = Number(body.drive_miles) || 0;
          const returnM = Number(body.return_miles) || 0;
          const baseRouteMiles = (driveM > 0 || returnM > 0) ? (driveM + returnM) : (Number(body.total_miles) || 0);
          const finalTotalMiles = Number((baseRouteMiles + existingExtra).toFixed(1));

          const closedRecord = {
            ...existing,
            ...body,
            extra_miles: existingExtra,
            total_miles: finalTotalMiles,
            status: 'completed'
          };
          try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(closedRecord)); } catch (_) {}

          if (originalFetch) {
            try {
              const res = await originalFetch(cleanUrl, init);
              if (res.ok) {
                const data = await res.json();
                try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(data)); } catch (_) {}
                return jsonResponse(data);
              }
            } catch (_) {}
          }
          return jsonResponse(closedRecord);
        }

        if (cleanUrl === '/api/workdays/trip' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          let existing = {};
          try {
            existing = JSON.parse(localStorage.getItem(`xfinity_workday_${body.date}`) || '{}');
          } catch (_) {}

          let trips = [];
          if (existing.extra_trips) {
            try { trips = typeof existing.extra_trips === 'string' ? JSON.parse(existing.extra_trips) : existing.extra_trips; } catch (_) { trips = []; }
          }
          const tripMiles = Number(body.miles) || 0;
          const newTrip = {
            id: Date.now().toString(),
            destination: body.destination || 'Viaje de logística / material',
            miles: tripMiles,
            trip_type: body.trip_type || 'round_trip',
            reason: body.reason || 'Carga de material Drop Bury',
            minutes: Number(body.minutes) || Math.round(tripMiles * 2.2),
            time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
          };
          trips.push(newTrip);

          const prevExtra = Number(existing.extra_miles) || 0;
          const newExtra = Number((prevExtra + tripMiles).toFixed(1));
          const driveMiles = Number(existing.drive_miles) || 0;
          const returnMiles = Number(existing.return_miles) || 0;
          const totalMiles = Number((driveMiles + returnMiles + newExtra).toFixed(1));

          const updatedRecord = {
            ...existing,
            date: body.date,
            extra_miles: newExtra,
            extra_trips: JSON.stringify(trips),
            total_miles: totalMiles,
            status: existing.status && existing.status !== 'none' ? existing.status : 'in_progress'
          };
          try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(updatedRecord)); } catch (_) {}

          if (originalFetch) {
            try {
              const res = await originalFetch(cleanUrl, init);
              if (res.ok) {
                const data = await res.json();
                try { localStorage.setItem(`xfinity_workday_${body.date}`, JSON.stringify(data)); } catch (_) {}
                return jsonResponse(data);
              }
            } catch (_) {}
          }
          return jsonResponse(updatedRecord);
        }

        const deleteTripMatch = cleanUrl.match(/^\/api\/workdays\/trip\/([^/]+)\/([^/]+)$/);
        if (deleteTripMatch && method === 'DELETE') {
          const dateParam = decodeURIComponent(deleteTripMatch[1]);
          const tripIdParam = decodeURIComponent(deleteTripMatch[2]);
          let existing = {};
          try {
            existing = JSON.parse(localStorage.getItem(`xfinity_workday_${dateParam}`) || '{}');
          } catch (_) {}

          let trips = [];
          if (existing.extra_trips) {
            try { trips = typeof existing.extra_trips === 'string' ? JSON.parse(existing.extra_trips) : existing.extra_trips; } catch (_) { trips = []; }
          }
          const filteredTrips = trips.filter((t, idx) => {
            if (tripIdParam.startsWith('idx_')) {
              return `idx_${idx}` !== tripIdParam;
            }
            return String(t.id) !== String(tripIdParam);
          });

          const newExtra = Number(filteredTrips.reduce((sum, t) => sum + (Number(t.miles) || 0), 0).toFixed(1));
          const driveMiles = Number(existing.drive_miles) || 0;
          const returnMiles = Number(existing.return_miles) || 0;
          const totalMiles = Number((driveMiles + returnMiles + newExtra).toFixed(1));
          const nextStatus = (!existing.start_time && filteredTrips.length === 0) ? 'none' : (existing.status || 'in_progress');

          const updatedRecord = {
            ...existing,
            date: dateParam,
            extra_miles: newExtra,
            extra_trips: JSON.stringify(filteredTrips),
            total_miles: totalMiles,
            status: nextStatus
          };
          try { localStorage.setItem(`xfinity_workday_${dateParam}`, JSON.stringify(updatedRecord)); } catch (_) {}

          if (originalFetch) {
            try {
              const res = await originalFetch(cleanUrl, init);
              if (res.ok) {
                const data = await res.json();
                try { localStorage.setItem(`xfinity_workday_${dateParam}`, JSON.stringify(data)); } catch (_) {}
                return jsonResponse(data);
              }
            } catch (_) {}
          }
          return jsonResponse(updatedRecord);
        }

        // --- SETTINGS ---
        if (cleanUrl === '/api/settings') {
          if (method === 'GET') {
            const settings = await localDb.getSettings();
            try { localStorage.setItem('xfinity_cached_settings', JSON.stringify(settings)); } catch (_) {}
            return jsonResponse(settings);
          } else if (method === 'POST') {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            const updated = await localDb.updateSettings(body);
            try { localStorage.setItem('xfinity_cached_settings', JSON.stringify(updated)); } catch (_) {}
            try {
              if (originalFetch) {
                await originalFetch('/api/settings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(body)
                });
              }
            } catch (netErr) {}
            return jsonResponse({ success: true, settings: updated });
          }
        }

        // --- ORDERS LIST & CREATION ---
        if (cleanUrl === '/api/orders') {
          if (method === 'GET') {
            const filters = {
              search: searchParams.get('search'),
              cable_type: searchParams.get('cable_type'),
              status: searchParams.get('status'),
              payment_status: searchParams.get('payment_status'),
              date: searchParams.get('date')
            };
            const orders = await localDb.getOrders(filters);
            return jsonResponse(orders);
          } else if (method === 'POST') {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            const created = await localDb.createOrder(body);
            try { originalFetch(input, init).catch(() => {}); } catch (e) {}
            return jsonResponse(created, 201);
          }
        }

        // --- REORDER ROUTE (Persist live order in IndexedDB & forward to Express SQLite) ---
        if (cleanUrl === '/api/orders/reorder-route' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const items = body.orders || body.orderedIds || [];
          await localDb.reorderRoute(items);
          try {
            await originalFetch(input, init);
          } catch (e) {}
          return jsonResponse({ success: true });
        }

        // --- SINGLE ORDER & ACTIONS ---
        const orderMatch = cleanUrl.match(/^\/api\/orders\/(\d+)(\/.*)?$/);
        if (orderMatch) {
          const orderId = orderMatch[1];
          const subAction = orderMatch[2] || '';

          // /api/orders/:id/coords
          if (subAction === '/coords' && method === 'PATCH') {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            await localDb.updateOrder(orderId, { latitude: body.latitude, longitude: body.longitude });
            try { await originalFetch(input, init); } catch (e) {}
            return jsonResponse({ success: true });
          }

          // /api/orders/:id/adjust
          if (subAction === '/adjust' && method === 'POST') {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            const updated = await localDb.adjustOrder(orderId, body.manual_adjustment, body.adjustment_reason);
            try { originalFetch(input, init).catch(() => {}); } catch (e) {}
            return jsonResponse({ success: true, order: updated });
          }

          // /api/orders/:id/whatsapp-shared
          if (subAction === '/whatsapp-shared') {
            const body = init.body ? (typeof init.body === 'string' ? JSON.parse(init.body) : init.body) : {};
            const updated = await localDb.setWhatsappShared(orderId, body.shared !== undefined ? body.shared : true);
            try { originalFetch(input, init).catch(() => {}); } catch (e) {}
            return jsonResponse({ success: true, order: updated });
          }

          // /api/orders/:id/reactivate (Reset a Pendiente desde cero: borrar fotos y reporte)
          if (subAction === '/reactivate' && method === 'POST') {
            const updated = await localDb.reactivateOrder(orderId);
            try {
              if (originalFetch) {
                await originalFetch(input, init);
              }
            } catch (netErr) {
              console.warn('Network sync for reactivate failed (offline mode):', netErr);
            }
            return jsonResponse({ success: true, order: updated });
          }

          // /api/orders/:id/photos (GET & POST)
          if (subAction === '/photos' && method === 'GET') {
            const localOrder = await localDb.getOrderById(orderId);
            const localPhotos = Array.isArray(localOrder?.photos) ? localOrder.photos : [];
            if (localPhotos.length > 0) {
              return jsonResponse({ photos: localPhotos });
            }
            try {
              const netRes = await originalFetch(input, init);
              if (netRes && netRes.ok) {
                const netData = await netRes.json();
                if (netData && Array.isArray(netData.photos)) {
                  return jsonResponse({ photos: netData.photos });
                }
              }
            } catch (_) {}
            return jsonResponse({ photos: localPhotos });
          }

          if (subAction === '/photos' && method === 'POST') {
            const formData = init.body; // FormData
            let category = 'General';
            const uploadedPhotos = [];

            if (formData instanceof FormData) {
              category = formData.get('category') || 'General';
              const fileList = formData.getAll('photos');
              const singleFile = formData.get('photo');
              const allFiles = [...fileList, ...(singleFile ? [singleFile] : [])];

              for (const file of allFiles) {
                if (file && file.size > 0) {
                  // Compress photo in client
                  const { dataUrl } = await compressImage(file, 1280, 1280, 0.75);
                  const ext = (file.name || 'photo.jpg').split('.').pop();
                  const filename = `job-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;

                  const photoRecord = await localDb.addOrderPhoto(orderId, {
                    filename,
                    original_name: file.name || 'photo.jpg',
                    category,
                    photo_data: dataUrl
                  });
                  uploadedPhotos.push(photoRecord);
                }
              }
            }

            // Sincronizar también al servidor Express en segundo plano
            try { originalFetch(input, init).catch(() => {}); } catch (_) {}

            return jsonResponse({ success: true, photos: uploadedPhotos });
          }

          // /api/orders/:id (GET, PUT, DELETE)
          if (subAction === '') {
            if (method === 'GET') {
              const order = await localDb.getOrderById(orderId);
              if (!order) return jsonResponse({ error: 'Order not found' }, 404);
              return jsonResponse(order);
            } else if (method === 'PUT') {
              const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
              const updated = await localDb.updateOrder(orderId, body);
              try { originalFetch(input, init).catch(() => {}); } catch (e) {}
              return jsonResponse(updated);
            } else if (method === 'DELETE') {
              await localDb.deleteOrder(orderId);
              try {
                if (originalFetch) {
                  await originalFetch(input, init);
                }
              } catch (netErr) {}
              return jsonResponse({ success: true });
            }
          }
        }

        // --- DELETE PHOTO ---
        const photoMatch = cleanUrl.match(/^\/api\/photos\/(\d+)$/);
        if (photoMatch && method === 'DELETE') {
          const photoId = photoMatch[1];
          await localDb.deletePhoto(photoId);
          try {
            if (originalFetch) {
              await originalFetch(input, init);
            }
          } catch (netErr) {}
          return jsonResponse({ success: true });
        }

        // --- WEEKLY SUMMARY (Sincroniza comprobantes con IndexedDB week_receipts) ---
        if (cleanUrl === '/api/weekly-summary') {
          let backendReceipts = {};
          try {
            const netRes = await originalFetch(input, init);
            if (netRes && netRes.ok) {
              const netData = await netRes.json();
              if (netData?.weeks) {
                for (const w of netData.weeks) {
                  if (w.key && w.receipt_photo) {
                    backendReceipts[w.key] = {
                      receipt_photo: w.receipt_photo,
                      receipt_filename: w.receipt_filename || null,
                      audit_summary: w.audit_summary || null
                    };
                    await localDb.saveWeekReceipt(w.key, backendReceipts[w.key]);
                  }
                }
              }
            }
          } catch (e) {}

          const summary = await localDb.getWeeklySummary(backendReceipts);
          return jsonResponse(summary);
        }

        // --- WEEK RECONCILE (Auditoría IA de PDF de cobro directo desde el teléfono) ---
        const weekReconcileMatch = cleanUrl.match(/^\/api\/weeks\/(.+)\/reconcile$/);
        if (weekReconcileMatch && method === 'POST') {
          if (!isAuraPinAuthorized()) {
            return jsonResponse({
              ok: false,
              error: 'Conexión IA bloqueada: autoriza primero el código PIN de 6 cifras en Ajustes (⚙️) → Auracore IA.'
            }, 403);
          }
          const weekKey = decodeURIComponent(weekReconcileMatch[1]);
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : (init.body || {});
          const summary = await localDb.getWeeklySummary();
          const targetWeek = summary.weeks.find((w) => w.key === weekKey);
          const currentSettings = await localDb.getSettings();
          const rateCard = normalizeRateCard(currentSettings?.rate_card);

          const completedOrders = (targetWeek?.orders || []).filter((o) => o.status === 'Completado');
          const nonCancelledOrders = (targetWeek?.orders || []).filter(
            (o) => o.status !== 'No Realizado' && o.status !== 'Cancelado'
          );
          const ordersToAudit = completedOrders.length > 0 ? completedOrders : nonCancelledOrders;

          const activeOrders = ordersToAudit
            .map((o) => ({
              id: o.id,
              job_id: o.job_id,
              address: o.address,
              city: o.city,
              work_date: o.work_date,
              drop_footage: o.drop_footage,
              cable_type: o.cable_type,
              bore_type: o.bore_type,
              road_bore_ft: o.road_bore_ft || 0,
              rate_calculated: o.rate_calculated,
              manual_adjustment: o.manual_adjustment,
              total_rate: Number(o.rate_calculated || 0)
            }));

          const expectedTotal = activeOrders.reduce((sum, o) => sum + (o.total_rate || 0), 0);
          const forwardPayload = {
            file: body.file || null,
            filename: body.filename || 'comprobante.pdf',
            weekKey,
            orders: activeOrders,
            expectedTotal,
            rateCard
          };

          const auraBase = getAuraCoreUrl();
          try {
            const auraRes = await originalFetch(`${auraBase}/api/reconcile-settlement`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(forwardPayload)
            });
            const auditData = await auraRes.json();
            return jsonResponse(auditData, auraRes.status);
          } catch (auraErr) {
            return jsonResponse({
              ok: false,
              error: 'No se pudo conectar con AuraCore IA: ' + auraErr.message
            }, 502);
          }
        }

        // --- WEEK STATUS UPDATE ---
        const weekStatusMatch = cleanUrl.match(/^\/api\/weeks\/(.+)\/status$/);
        if (weekStatusMatch && method === 'POST') {
          const weekKey = decodeURIComponent(weekStatusMatch[1]);
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const result = await localDb.updateWeekStatus(
            weekKey,
            body.payment_status,
            body.receipt_photo !== undefined ? body.receipt_photo : undefined,
            body.receipt_filename !== undefined ? body.receipt_filename : undefined,
            body.audit_summary !== undefined ? body.audit_summary : undefined
          );
          try {
            await originalFetch(input, init);
          } catch (e) {}
          return jsonResponse(result);
        }

        // --- WEEK RECEIPT UPDATE & DELETE ---
        const weekReceiptMatch = cleanUrl.match(/^\/api\/weeks\/(.+)\/receipt$/);
        if (weekReceiptMatch && method === 'POST') {
          const weekKey = decodeURIComponent(weekReceiptMatch[1]);
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const result = await localDb.saveWeekReceipt(weekKey, body);
          try {
            await originalFetch(input, init);
          } catch (e) {}
          return jsonResponse(result);
        }
        if (weekReceiptMatch && method === 'DELETE') {
          const weekKey = decodeURIComponent(weekReceiptMatch[1]);
          await localDb.deleteWeekReceipt(weekKey);
          try {
            await originalFetch(input, init);
          } catch (e) {}
          return jsonResponse({ success: true });
        }

        // --- MONTHLY SUMMARY ---
        if (cleanUrl === '/api/monthly-summary') {
          const monthParam = searchParams.get('month');
          let backendReceipts = {};
          try {
            const rawRes = await originalFetch(input, init);
            if (rawRes && rawRes.ok) {
              const bData = await rawRes.clone().json();
              if (bData && bData.weeks) {
                for (const w of bData.weeks) {
                  if (w.key && w.receipt_photo) {
                    backendReceipts[w.key] = {
                      receipt_photo: w.receipt_photo,
                      receipt_filename: w.receipt_filename || null,
                      audit_summary: w.audit_summary || null
                    };
                    await localDb.saveWeekReceipt(w.key, backendReceipts[w.key]);
                  }
                }
              }
            }
          } catch (e) {}

          const summary = await localDb.getMonthlySummary(monthParam);
          if (summary && summary.weeks) {
            summary.weeks.forEach(w => {
              const bRec = backendReceipts[w.key];
              if (bRec) {
                if (!w.receipt_photo && bRec.receipt_photo) w.receipt_photo = bRec.receipt_photo;
                if (!w.receipt_filename && bRec.receipt_filename) w.receipt_filename = bRec.receipt_filename;
                if (!w.audit_summary && bRec.audit_summary) w.audit_summary = bRec.audit_summary;
              }
            });
          }
          return jsonResponse(summary);
        }

        // --- EXPENSES ---
        if (cleanUrl === '/api/expenses') {
          if (method === 'GET') {
            const monthParam = searchParams.get('month');
            let list = await localDb.getExpenses(monthParam);
            if ((!list || list.length === 0) && originalFetch) {
              try {
                const sRes = await originalFetch(input, init);
                if (sRes.ok) {
                  const sList = await sRes.json();
                  if (Array.isArray(sList) && sList.length > 0) {
                    list = sList;
                  }
                }
              } catch (_) {}
            }
            return jsonResponse(list || []);
          } else if (method === 'POST') {
            const formData = init.body;
            let expenseData = {};

            if (formData instanceof FormData) {
              const dateVal = formData.get('expense_date') || getLocalDateStr();
              const catVal = formData.get('category') || 'Combustible Van';
              const typeVal = formData.get('expense_type') || (
                [
                  'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
                  'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
                  'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
                ].includes(catVal) ? 'personal' : 'business'
              );
              expenseData = {
                month_key: formData.get('month_key') || dateVal.substring(0, 7),
                expense_date: dateVal,
                category: catVal,
                expense_type: typeVal,
                description: formData.get('description') || '',
                amount: parseFloat(formData.get('amount')) || 0
              };

              // Collect files from 'receipt_photos' (or fallback 'receipt_photo')
              const photosArr = formData.getAll('receipt_photos');
              const allFiles = (photosArr.length > 0 ? photosArr : formData.getAll('receipt_photo')).filter(
                (f) => f && f.size > 0
              );

              const photosList = [];
              if (allFiles.length > 0) {
                for (const rf of allFiles) {
                  const { dataUrl } = await compressImage(rf, 1280, 1280, 0.75);
                  const ext = (rf.name || 'receipt.jpg').split('.').pop() || 'jpg';
                  const storedFilename = `expenses/expense-${Date.now()}-${Math.round(Math.random() * 1e9)}.${ext}`;
                  photosList.push({
                    filename: storedFilename,
                    dataUrl
                  });
                }
                expenseData.receipt_photo = photosList.length === 1 
                  ? photosList[0].filename 
                  : JSON.stringify(photosList.map(p => p.filename));
                expenseData.receipt_data = photosList.length === 1
                  ? photosList[0].dataUrl
                  : JSON.stringify(photosList.map(p => p.dataUrl));
              }
            } else {
              expenseData = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            }

            // Forward to Express SQLite backend first so the real server filename is synchronized
            let serverCreated = null;
            try {
              if (originalFetch) {
                const sRes = await originalFetch('/api/expenses', {
                  method: 'POST',
                  body: init.body
                });
                if (sRes.ok) {
                  serverCreated = await sRes.json();
                }
              }
            } catch (netErr) {
              console.warn('Network sync for expense failed (offline mode):', netErr);
            }

            if (serverCreated && serverCreated.id) {
              expenseData.id = serverCreated.id;
            }
            if (serverCreated && serverCreated.receipt_photo) {
              expenseData.receipt_photo = serverCreated.receipt_photo;
            }

            const created = await localDb.createExpense(expenseData);
            return jsonResponse(created, 201);
          }
        }

        const expDeleteMatch = cleanUrl.match(/^\/api\/expenses\/(\d+)$/);
        if (expDeleteMatch && method === 'DELETE') {
          const expId = expDeleteMatch[1];
          await localDb.deleteExpense(expId);
          try {
            if (originalFetch) {
              await originalFetch(`/api/expenses/${expId}`, { method: 'DELETE' });
            }
          } catch (netErr) {}
          return jsonResponse({ success: true });
        }

        // --- DISPATCH SHEETS OCR & PARSING ---
        if (cleanUrl === '/api/dispatch-sheets/scan' && method === 'POST') {
          const formData = init.body;
          if (formData instanceof FormData) {
            const sheetFile = formData.get('sheetPhoto') || formData.get('sheet_photo');
            const sheetDate = formData.get('sheetDate') || formData.get('sheet_date') || new Date().toISOString().split('T')[0];
            const techId = formData.get('techId') || formData.get('tech_id') || 'Javier (P0G1)';

            if (!sheetFile) {
              return jsonResponse({ error: 'No se subió ninguna imagen de la hoja de despacho' }, 400);
            }

            let text = '';
            let parsedOrders = [];
            let serverSuccess = false;

            // 1. Try server OCR first if available
            try {
              const serverRes = await originalFetch(input, init);
              if (serverRes.ok) {
                const serverData = await serverRes.json();
                text = serverData.extractedText || '';
                parsedOrders = serverData.parsedOrders || [];
                serverSuccess = true;
              }
            } catch (netErr) {
              console.warn('Servidor no disponible para OCR, ejecutando OCR local en cliente:', netErr);
            }

            const ocrInputFile = formData.get('ocrPhoto') || sheetFile;

            // 2. Client-side OCR with Tesseract fallback if server failed or detected 0 orders
            if (!serverSuccess || parsedOrders.length === 0) {
              try {
                const ocrResult = await recognizeDispatchSheet(ocrInputFile, sheetDate, techId);
                if (ocrResult.parsedOrders && ocrResult.parsedOrders.length > 0) {
                  text = ocrResult.text || text;
                  parsedOrders = ocrResult.parsedOrders;
                } else if (!serverSuccess) {
                  text = ocrResult.text || '';
                  parsedOrders = [];
                }
              } catch (ocrErr) {
                console.error('Error en OCR local del cliente:', ocrErr);
              }
            }

            // Compress image for local IndexedDB storage
            const { dataUrl } = await compressImage(sheetFile, 1280, 1280, 0.75);
            const ext = (sheetFile.name || 'sheet.jpg').split('.').pop();
            const filename = `sheet-${Date.now()}.${ext}`;

            const sheetRecord = await localDb.createDispatchSheet({
              sheet_date: sheetDate,
              filename,
              original_name: sheetFile.name || 'sheet.jpg',
              extracted_text: text,
              orders_count: parsedOrders.length,
              photo_data: dataUrl
            });

            return jsonResponse({
              sheetId: sheetRecord.id,
              filename,
              extractedText: text,
              ordersCount: parsedOrders.length,
              parsedOrders
            });
          }
        }

        if (cleanUrl === '/api/parse-dispatch' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const text = body.rawText || body.text || '';
          const defaultDate = body.defaultDate || null;
          const defaultTech = body.defaultTech || null;
          const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
          const parsed = [];
          const seenJobs = new Set();
          const seenAddrs = new Set();
          for (const line of lines) {
            const p = parseDispatchLine(line, defaultDate, defaultTech);
            if (p) {
              const addrKey = (p.address || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
              if (addrKey && addrKey !== 'DIRECCIONPORVERIFICAR') {
                if (seenAddrs.has(addrKey)) continue;
                seenAddrs.add(addrKey);
              }
              if (seenJobs.has(p.job_id)) continue;
              seenJobs.add(p.job_id);
              parsed.push(p);
            }
          }
          return jsonResponse({
            count: parsed.length,
            parsed,
            parsedOrders: parsed
          });
        }

        if (cleanUrl === '/api/batch-import' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const ordersList = body.orders || [];
          const results = await localDb.batchImportOrders(ordersList);
          try { originalFetch(input, init).catch(() => {}); } catch (e) {}
          return jsonResponse({
            success: true,
            ...results
          });
        }

        if (cleanUrl === '/api/dispatch-sheets') {
          if (method === 'GET') {
            const sheets = await localDb.getDispatchSheets();
            return jsonResponse(sheets);
          } else if (method === 'POST') {
            const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
            const result = await localDb.createDispatchSheet(body);
            try { originalFetch(input, init).catch(() => {}); } catch (e) {}
            return jsonResponse({ success: true, ...result });
          }
        }

        const sheetByDateMatch = cleanUrl.match(/^\/api\/dispatch-sheets\/by-date\/(.+)$/);
        if (sheetByDateMatch && method === 'GET') {
          const sDate = decodeURIComponent(sheetByDateMatch[1]);
          const sheet = await localDb.getSheetByDate(sDate);
          return jsonResponse(sheet || null);
        }

        const sheetDeleteMatch = cleanUrl.match(/^\/api\/dispatch-sheets\/(\d+)$/);
        if (sheetDeleteMatch && method === 'DELETE') {
          const sheetId = sheetDeleteMatch[1];
          await localDb.deleteDispatchSheet(sheetId);
          try { originalFetch(input, init).catch(() => {}); } catch (_) {}
          return jsonResponse({ success: true });
        }

        // --- BACKUP & RESTORE (Directamente desde IndexedDB del teléfono) ---
        if (cleanUrl === '/api/backup/export' && method === 'GET') {
          const jsonStr = await localDb.exportAllData();
          return new Response(jsonStr, {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (cleanUrl === '/api/backup/restore' && method === 'POST') {
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
          const result = await localDb.importAllData(body);
          try { await originalFetch(input, init); } catch (e) {}
          return jsonResponse(result);
        }

        if (cleanUrl === '/api/backup/clear' && method === 'POST') {
          const result = await localDb.clearAllData();
          try {
            await originalFetch(input, init);
          } catch (e) {
            console.warn('Backend clear error:', e);
          }
          return jsonResponse(result);
        }

      } catch (err) {
        console.error('API Adapter error handling ' + url + ':', err);
        return jsonResponse({ error: err.message }, 500);
      }
    }

    // Default fallback to native fetch
    return originalFetch(input, init);
  };

  console.log('⚡ Contabilidad Xfinity API Adapter initialized in Local-First Mode');
}
