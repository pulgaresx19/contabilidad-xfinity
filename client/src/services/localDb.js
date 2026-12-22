import { initialSeedData } from '../data/seedData';
import { calcOrderRate, normalizeRateCard, DEFAULT_RATE_CARD } from '../utils/rateUtils';

const DB_NAME = 'ContabilidadXfinityDB';
const DB_VERSION = 5;

let dbPromise = null;
let dbInstance = null;

export function isConnectionClosingError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || err).toLowerCase();
  return (
    name === 'InvalidStateError' ||
    msg.includes('connection is closing') ||
    msg.includes('database connection is closed') ||
    msg.includes('has been closed')
  );
}

export function resetDbConnection() {
  dbInstance = null;
  dbPromise = null;
}

function isDbConnectionAlive(db) {
  if (!db) return false;
  try {
    const storeName = db.objectStoreNames.contains('settings')
      ? 'settings'
      : db.objectStoreNames[0];
    if (!storeName) return false;
    const probeTx = db.transaction([storeName], 'readonly');
    probeTx.onabort = () => {};
    probeTx.onerror = () => {};
    probeTx.abort();
    return true;
  } catch (err) {
    if (isConnectionClosingError(err)) return false;
    return true;
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const probeOnResume = () => {
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    if (dbInstance && !isDbConnectionAlive(dbInstance)) {
      resetDbConnection();
    }
  };
  document.addEventListener('visibilitychange', probeOnResume);
  window.addEventListener('pageshow', probeOnResume);
}

export async function getDb() {
  if (dbInstance) {
    if (isDbConnectionAlive(dbInstance)) {
      return dbInstance;
    }
    resetDbConnection();
  }

  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        // 1. work_orders store
        if (!db.objectStoreNames.contains('work_orders')) {
          const ordersStore = db.createObjectStore('work_orders', { keyPath: 'id', autoIncrement: true });
          ordersStore.createIndex('work_date', 'work_date', { unique: false });
          ordersStore.createIndex('job_id', 'job_id', { unique: true });
          ordersStore.createIndex('status', 'status', { unique: false });
        }

        // 2. job_photos store
        if (!db.objectStoreNames.contains('job_photos')) {
          const photosStore = db.createObjectStore('job_photos', { keyPath: 'id', autoIncrement: true });
          photosStore.createIndex('work_order_id', 'work_order_id', { unique: false });
        }

        // 3. monthly_expenses store
        if (!db.objectStoreNames.contains('monthly_expenses')) {
          const expensesStore = db.createObjectStore('monthly_expenses', { keyPath: 'id', autoIncrement: true });
          expensesStore.createIndex('month_key', 'month_key', { unique: false });
          expensesStore.createIndex('expense_date', 'expense_date', { unique: false });
        }

        // 4. dispatch_sheets store
        if (!db.objectStoreNames.contains('dispatch_sheets')) {
          const sheetsStore = db.createObjectStore('dispatch_sheets', { keyPath: 'id', autoIncrement: true });
          sheetsStore.createIndex('sheet_date', 'sheet_date', { unique: false });
        }

        // 5. settings store
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }

        // 6. week_receipts store
        if (!db.objectStoreNames.contains('week_receipts')) {
          db.createObjectStore('week_receipts', { keyPath: 'week_key' });
        }

        // 7. daily_workdays store (v5: migrado desde localStorage para nunca perder millas por cuota de 5MB)
        if (!db.objectStoreNames.contains('daily_workdays')) {
          db.createObjectStore('daily_workdays', { keyPath: 'date' });
        }
      };

      request.onsuccess = async (event) => {
        const db = event.target.result;
        dbInstance = db;

        const clearIfCurrent = () => {
          if (dbInstance === db) {
            resetDbConnection();
          }
        };

        db.onclose = clearIfCurrent;
        db.onerror = clearIfCurrent;

        // Si otra pestaña/PWA abre una versión más nueva, liberar esta conexión para no bloquear la actualización
        db.onversionchange = () => {
          clearIfCurrent();
          try { db.close(); } catch (_) {}
          try { if (typeof window !== 'undefined') window.location.reload(); } catch (_) {}
        };
        try {
          if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(() => {});
          }
        } catch (_) {}
        try {
          await checkAndSeedInitialData(db);
          await migrateLegacyLocalStorageData(db);
        } catch (initErr) {
          console.warn('IndexedDB init/migration warning:', initErr);
        }
        resolve(db);
      };

      // Actualización bloqueada por una pestaña vieja abierta (ej. PWA instalada + navegador): avisar en vez de colgarse
      request.onblocked = () => {
        console.warn('IndexedDB upgrade blocked by another open tab of the app.');
        try {
          if (typeof window !== 'undefined' && !window.__xfinityBlockedNotice) {
            window.__xfinityBlockedNotice = true;
            window.alert('Hay otra ventana de la app abierta con una versión anterior. Ciérrala para terminar de actualizar tus datos.');
          }
        } catch (_) {}
      };

      request.onerror = (event) => {
        console.error('IndexedDB open error:', event.target.error);
        resetDbConnection();
        reject(event.target.error);
      };
    });
  }
  return dbPromise;
}

export async function withDbRetry(operation) {
  const db = await getDb();
  try {
    return await operation(db);
  } catch (err) {
    if (isConnectionClosingError(err)) {
      resetDbConnection();
      const freshDb = await getDb();
      return await operation(freshDb);
    }
    throw err;
  }
}

// Migración automática 100% compatible hacia atrás: pasa jornadas y recibos antiguos de localStorage a IndexedDB
async function migrateLegacyLocalStorageData(db) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const legacyWorkdays = [];
    const legacyReceipts = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('xfinity_workday_')) {
        try {
          const parsed = JSON.parse(localStorage.getItem(k) || 'null');
          if (parsed && parsed.date) legacyWorkdays.push({ key: k, data: parsed });
        } catch (_) {}
      } else if (k.startsWith('receipt_') && !k.startsWith('receipt_fn_') && !k.startsWith('receipt_audit_')) {
        const wKey = k.replace('receipt_', '');
        const photo = localStorage.getItem(k);
        if (photo) {
          legacyReceipts.push({
            week_key: wKey,
            receipt_photo: photo,
            receipt_filename: localStorage.getItem('receipt_fn_' + wKey) || null,
            audit_summary: localStorage.getItem('receipt_audit_' + wKey) || null
          });
        }
      }
    }

    if (legacyWorkdays.length === 0 && legacyReceipts.length === 0) return;

    const stores = [];
    if (legacyWorkdays.length > 0 && db.objectStoreNames.contains('daily_workdays')) stores.push('daily_workdays');
    if (legacyReceipts.length > 0 && db.objectStoreNames.contains('week_receipts')) stores.push('week_receipts');
    if (stores.length === 0) return;

    await new Promise((resolve) => {
      const tx = db.transaction(stores, 'readwrite');
      if (stores.includes('daily_workdays')) {
        const wdStore = tx.objectStore('daily_workdays');
        for (const item of legacyWorkdays) {
          const checkReq = wdStore.get(item.data.date);
          checkReq.onsuccess = () => {
            if (!checkReq.result) {
              wdStore.put(item.data);
            }
          };
        }
      }
      if (stores.includes('week_receipts')) {
        const rStore = tx.objectStore('week_receipts');
        for (const rec of legacyReceipts) {
          const checkReq = rStore.get(rec.week_key);
          checkReq.onsuccess = () => {
            if (!checkReq.result) {
              rStore.put({ ...rec, updated_at: new Date().toISOString() });
            }
          };
        }
      }
      tx.oncomplete = () => {
        // Liberar espacio de localStorage una vez respaldado con éxito en IndexedDB
        try {
          for (const item of legacyWorkdays) localStorage.removeItem(item.key);
          for (const rec of legacyReceipts) {
            localStorage.removeItem('receipt_' + rec.week_key);
            localStorage.removeItem('receipt_fn_' + rec.week_key);
            localStorage.removeItem('receipt_audit_' + rec.week_key);
          }
        } catch (_) {}
        resolve();
      };
      tx.onerror = () => resolve();
    });
  } catch (e) {
    console.warn('Legacy localStorage migration note:', e);
  }
}

// Initialize default settings if the database is newly created (starts 100% clean with 0 orders)
async function checkAndSeedInitialData(db) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(['settings'], 'readwrite');
      const settingsStore = tx.objectStore('settings');
      const countReq = settingsStore.count();

      countReq.onsuccess = () => {
        if (countReq.result === 0) {
          console.log('Initializing fresh system settings (clean state)...');
          const defaultSettings = {
            tech_default: 'Javier (P0G1)',
            base_rate: '100.00',
            bore_dw_bonus: '30.00',
            cutoff_day: '0',
            footage_base: '300',
            footage_extra_rate: '25.00',
            sms_template:
              "Xfinity / Comcast Notice for (Dirección): Hi, this is (Operador), your Drop Bury technician. I'll be working outside shortly to bury your exterior cable line. You do not need to be home or come outside—this is just a courtesy notice. Please text back ONLY if you have a locked gate, pets in the yard, or private sprinklers/invisible dog fences. Thank you!"
          };
          for (const [key, value] of Object.entries(defaultSettings)) {
            settingsStore.put({ key, value: String(value) });
          }
        }
        resolve();
      };

      countReq.onerror = () => resolve();
    } catch (e) {
      console.warn('Error during settings initialization:', e);
      resolve();
    }
  });
}

// Optional helper: Load sample orders if requested by user
export async function loadSampleData() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(['work_orders', 'settings', 'job_photos', 'monthly_expenses', 'dispatch_sheets'], 'readwrite');
      const ordersStore = tx.objectStore('work_orders');
      const photosStore = tx.objectStore('job_photos');
      const expStore = tx.objectStore('monthly_expenses');
      const sheetsStore = tx.objectStore('dispatch_sheets');

      // Orders
      if (Array.isArray(initialSeedData.orders)) {
        initialSeedData.orders.forEach((o) => {
          ordersStore.put({
            ...o,
            rate_calculated: parseFloat(o.rate_calculated) || 100,
            manual_adjustment: parseFloat(o.manual_adjustment) || 0,
            drop_footage: parseFloat(o.drop_footage) || 0
          });
        });
      }

      // Photos
      if (Array.isArray(initialSeedData.photos)) {
        initialSeedData.photos.forEach((p) => {
          photosStore.put(p);
        });
      }

      // Expenses
      if (Array.isArray(initialSeedData.expenses)) {
        initialSeedData.expenses.forEach((e) => {
          expStore.put({
            ...e,
            amount: parseFloat(e.amount) || 0
          });
        });
      }

      // Sheets
      if (Array.isArray(initialSeedData.sheets)) {
        initialSeedData.sheets.forEach((s) => {
          sheetsStore.put(s);
        });
      }

      tx.oncomplete = () => resolve({ success: true, count: initialSeedData.orders?.length || 0 });
      tx.onerror = () => reject(tx.error);
    } catch (e) {
      reject(e);
    }
  });
}

// -------------------------------------------------------------
// HELPER: Date and Week Calculations (Mirrors server logic exactly)
// -------------------------------------------------------------
export function parseCutoffDay(val) {
  if (val === undefined || val === null || val === '') return 0;
  const num = parseInt(val, 10);
  if (!isNaN(num) && num >= 0 && num <= 6) return num;
  const map = {
    sunday: 0, domingo: 0, sun: 0, dom: 0,
    monday: 1, lunes: 1, mon: 1, lun: 1,
    tuesday: 2, martes: 2, tue: 2, mar: 2,
    wednesday: 3, miercoles: 3, miércoles: 3, wed: 3, mie: 3,
    thursday: 4, jueves: 4, thu: 4, jue: 4,
    friday: 5, viernes: 5, fri: 5, vie: 5,
    saturday: 6, sabado: 6, sábado: 6, sat: 6, sab: 6
  };
  return map[String(val).trim().toLowerCase()] ?? 0;
}

export function parseDateParts(dateStr) {
  if (!dateStr) return new Date();
  const clean = String(dateStr).trim().split('T')[0];
  const sep = clean.includes('-') ? '-' : clean.includes('/') ? '/' : null;
  if (sep) {
    const parts = clean.split(sep);
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
      } else if (parts[2].length === 4) {
        return new Date(parseInt(parts[2], 10), parseInt(parts[0], 10) - 1, parseInt(parts[1], 10), 12, 0, 0);
      }
    }
  }
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? new Date() : d;
}

export function getWeekInfo(dateStr, cutoffSetting = 0) {
  const d = parseDateParts(dateStr);
  const cutoffDay = parseCutoffDay(cutoffSetting);
  const currentDay = d.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat

  const daysUntilEnd = (cutoffDay - currentDay + 7) % 7;
  const end = new Date(d);
  end.setDate(d.getDate() + daysUntilEnd);

  const start = new Date(end);
  start.setDate(end.getDate() - 6);

  const fmt = (dt) => {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const startDate = fmt(start);
  const endDate = fmt(end);
  const startShort = `${start.getMonth() + 1}/${start.getDate()}`;
  const endShort = `${end.getMonth() + 1}/${end.getDate()}`;
  const displayLabel = `${startShort} al ${endShort}`;
  const key = `${startDate}_al_${endDate}`;

  return {
    key,
    displayLabel,
    year: end.getFullYear(),
    startDate,
    endDate
  };
}

// -------------------------------------------------------------
// SETTINGS
// -------------------------------------------------------------
export async function getSettings() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly');
    const store = tx.objectStore('settings');
    const req = store.getAll();

    req.onsuccess = () => {
      const result = {
        tech_default: 'Javier (P0G1)',
        base_rate: '100.00',
        bore_dw_bonus: '30.00',
        cutoff_day: '0',
        footage_base: '300',
        footage_extra_rate: '25.00',
        rate_card: DEFAULT_RATE_CARD,
        sms_template:
          "Xfinity / Comcast Notice for (Dirección): Hi, this is (Operador), your Drop Bury technician. I'll be working outside shortly to bury your exterior cable line. You do not need to be home or come outside—this is just a courtesy notice. Please text back ONLY if you have a locked gate, pets in the yard, or private sprinklers/invisible dog fences. Thank you!"
      };
      if (req.result) {
        req.result.forEach((item) => {
          if (item.key === 'rate_card') {
            result.rate_card = normalizeRateCard(item.value);
          } else {
            result[item.key] = item.value;
          }
        });
      }
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('xfinity_cached_settings', JSON.stringify(result));
        }
      } catch (_) {}
      resolve(result);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function updateSettings(newSettings) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite');
    const store = tx.objectStore('settings');
    for (const [key, value] of Object.entries(newSettings)) {
      const serialized =
        value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
      store.put({ key, value: serialized });
    }
    tx.oncomplete = async () => {
      const updated = await getSettings();
      resolve(updated);
    };
    tx.onerror = () => reject(tx.error);
  });
}

// -------------------------------------------------------------
// ORDERS & RATE CALCULATION
// -------------------------------------------------------------
export function calculateOrderRate(order, settings = {}) {
  const rateCard = normalizeRateCard(settings?.rate_card);
  const res = calcOrderRate(order, rateCard);
  const manual = parseFloat(order.manual_adjustment) || 0;
  return Math.max(0, parseFloat((res.total + manual).toFixed(2)));
}

function getLocalTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeDateStr(d) {
  if (!d) return '';
  const str = String(d).trim().split('T')[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    const mm = m[1].padStart(2, '0');
    const dd = m[2].padStart(2, '0');
    return `${m[3]}-${mm}-${dd}`;
  }
  return str;
}

export async function getOrders(filters = {}) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(['work_orders', 'job_photos'], 'readonly');
      const ordersStore = tx.objectStore('work_orders');
      const photosStore = tx.objectStore('job_photos');
      const photosByOrderIdx = photosStore.index('work_order_id');

      const ordersReq = ordersStore.getAll();

      ordersReq.onsuccess = () => {
        let rawOrders = ordersReq.result || [];

        // Filter before fetching photos so date-filtered views never load unrelated base64 photos into RAM
        if (filters.date) {
          const targetNorm = normalizeDateStr(filters.date);
          rawOrders = rawOrders.filter((o) => normalizeDateStr(o.work_date) === targetNorm);
        }
        if (filters.cable_type) {
          rawOrders = rawOrders.filter((o) => o.cable_type === filters.cable_type);
        }
        if (filters.status && filters.status !== 'Todos') {
          rawOrders = rawOrders.filter((o) => o.status === filters.status);
        }
        if (filters.payment_status) {
          rawOrders = rawOrders.filter((o) => o.payment_status === filters.payment_status);
        }
        if (filters.search) {
          const s = filters.search.toLowerCase().trim();
          rawOrders = rawOrders.filter(
            (o) =>
              (o.job_id && o.job_id.toLowerCase().includes(s)) ||
              (o.address && o.address.toLowerCase().includes(s)) ||
              (o.city && o.city.toLowerCase().includes(s)) ||
              (o.phone && o.phone.toLowerCase().includes(s)) ||
              (o.cable_type && o.cable_type.toLowerCase().includes(s))
          );
        }

        const photosByOrder = {};
        if (rawOrders.length === 0) {
          resolve([]);
          return;
        }

        // If a narrow filter matched a subset, query only those order IDs via index; otherwise scan once
        if (filters.date || filters.search || filters.status) {
          let remaining = rawOrders.length;
          rawOrders.forEach((o) => {
            const pReq = photosByOrderIdx.getAll(Number(o.id));
            pReq.onsuccess = () => {
              photosByOrder[o.id] = pReq.result || [];
              remaining--;
              if (remaining === 0) finalize();
            };
            pReq.onerror = () => {
              photosByOrder[o.id] = [];
              remaining--;
              if (remaining === 0) finalize();
            };
          });
        } else {
          const allPhotosReq = photosStore.getAll();
          allPhotosReq.onsuccess = () => {
            (allPhotosReq.result || []).forEach((p) => {
              if (!photosByOrder[p.work_order_id]) photosByOrder[p.work_order_id] = [];
              photosByOrder[p.work_order_id].push(p);
            });
            finalize();
          };
          allPhotosReq.onerror = () => finalize();
        }

        function finalize() {
          const orders = rawOrders.map((o) => {
            const rawPhotos = photosByOrder[o.id] || [];
            rawPhotos.sort((a, b) => (a.id || 0) - (b.id || 0));
            // Omit photo_data base64 strings from list queries so iOS Safari never loads all historical photos into RAM
            const photos = filters.includePhotoData
              ? rawPhotos
              : rawPhotos.map(({ photo_data, ...meta }) => meta);
            return {
              ...o,
              photos,
              photos_count: photos.length,
              work_photos_count: photos.filter((p) => p.category !== 'Constancia No Realizado').length,
              cancel_photos_count: photos.filter((p) => p.category === 'Constancia No Realizado').length
            };
          });

          orders.sort((a, b) => {
            const dateA = normalizeDateStr(a.work_date);
            const dateB = normalizeDateStr(b.work_date);
            if (dateB !== dateA) return dateB.localeCompare(dateA);
            const orderA = Number(a.route_order) > 0 ? Number(a.route_order) : 9999;
            const orderB = Number(b.route_order) > 0 ? Number(b.route_order) : 9999;
            if (orderA !== orderB) return orderA - orderB;
            return (a.id || 0) - (b.id || 0);
          });

          resolve(orders);
        }
      };

      tx.onerror = () => reject(tx.error);
    } catch (e) {
      reject(e);
    }
  });
}

export async function getOrderById(id) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['work_orders', 'job_photos'], 'readonly');
    const ordersStore = tx.objectStore('work_orders');
    const photosByOrderIdx = tx.objectStore('job_photos').index('work_order_id');

    const finishWithOrder = (order) => {
      if (!order) return resolve(null);
      const pReq = photosByOrderIdx.getAll(Number(order.id));
      pReq.onsuccess = () => {
        const photos = (pReq.result || []).sort((a, b) => (a.id || 0) - (b.id || 0));
        resolve({
          ...order,
          photos,
          photos_count: photos.length,
          work_photos_count: photos.filter((p) => p.category !== 'Constancia No Realizado').length,
          cancel_photos_count: photos.filter((p) => p.category === 'Constancia No Realizado').length
        });
      };
      pReq.onerror = () => resolve({ ...order, photos: [], photos_count: 0, work_photos_count: 0, cancel_photos_count: 0 });
    };

    const numId = Number(id);
    if (!isNaN(numId) && String(id).trim() !== '') {
      const orderReq = ordersStore.get(numId);
      orderReq.onsuccess = () => {
        if (orderReq.result) {
          finishWithOrder(orderReq.result);
        } else {
          const jobReq = ordersStore.index('job_id').get(String(id).trim());
          jobReq.onsuccess = () => finishWithOrder(jobReq.result || null);
          jobReq.onerror = () => resolve(null);
        }
      };
      orderReq.onerror = () => reject(orderReq.error);
    } else {
      const jobReq = ordersStore.index('job_id').get(String(id || '').trim());
      jobReq.onsuccess = () => finishWithOrder(jobReq.result || null);
      jobReq.onerror = () => reject(jobReq.error);
    }
  });
}

export async function createOrder(data) {
  const db = await getDb();
  const settings = await getSettings();

  const hasExplicitRate =
    data.rate_calculated !== undefined &&
    data.rate_calculated !== null &&
    data.rate_calculated !== '' &&
    !isNaN(Number(data.rate_calculated));
  const calculatedRate = hasExplicitRate ? Number(data.rate_calculated) : calculateOrderRate(data, settings);

  const orderRecord = {
    work_date: normalizeDateStr(data.work_date) || getLocalTodayStr(),
    tech_id: data.tech_id || settings.tech_default || 'Javier (P0G1)',
    job_id: String(data.job_id || '').trim(),
    address: data.address || '',
    is_priority: data.is_priority ? 1 : 0,
    city: data.city || '',
    zip_code: data.zip_code || '',
    phone: data.phone || '',
    call_first: data.call_first ? 1 : 0,
    drop_footage: parseFloat(data.drop_footage) || 0,
    cable_type: data.cable_type || 'RG-6',
    bore_type: data.bore_type || 'N',
    road_bore_ft: parseFloat(data.road_bore_ft) || 0,
    is_direct_bury: data.is_direct_bury ? 1 : 0,
    is_temp: data.is_temp ? 1 : 0,
    obstacles: data.obstacles || 'N',
    premise_access: data.premise_access || 'N',
    neighbor_notice: data.neighbor_notice || 'N',
    raw_notes: data.raw_notes || '',
    rate_calculated: calculatedRate,
    route_order: data.route_order !== undefined ? Number(data.route_order) : 0,
    latitude: data.latitude !== undefined ? data.latitude : null,
    longitude: data.longitude !== undefined ? data.longitude : null,
    manual_adjustment: parseFloat(data.manual_adjustment) || 0,
    adjustment_reason: data.adjustment_reason || '',
    cancel_reason: data.cancel_reason || '',
    status: data.status || 'Pendiente',
    payment_status: data.payment_status || 'Pendiente',
    visited_site: data.visited_site === undefined ? null : data.visited_site,
    completed_at: data.completed_at || (['Completado', 'No Realizado', 'Cancelado'].includes(data.status) ? new Date().toISOString() : null),
    whatsapp_shared: 0,
    whatsapp_shared_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction('work_orders', 'readwrite');
    const store = tx.objectStore('work_orders');
    const req = store.add(orderRecord);

    req.onsuccess = () => {
      orderRecord.id = req.result;
      orderRecord.photos = [];
      resolve(orderRecord);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function updateOrder(id, data) {
  const db = await getDb();
  const settings = await getSettings();
  const existing = await getOrderById(id);
  if (!existing) throw new Error('Order not found');

  const merged = { ...existing, ...data };
  merged.work_date = normalizeDateStr(merged.work_date || existing.work_date) || getLocalTodayStr();

  // Hora exacta en que el trabajo se terminó (Completado / No Realizado): define el orden real de las paradas para millas IRS
  const FINISHED = ['Completado', 'No Realizado', 'Cancelado'];
  const wasFinished = FINISHED.includes(existing.status);
  const isFinished = FINISHED.includes(merged.status);
  if (isFinished && !wasFinished) {
    merged.completed_at = data.completed_at || new Date().toISOString();
  } else if (!isFinished) {
    merged.completed_at = null;
  } else {
    merged.completed_at = existing.completed_at || data.completed_at || null;
  }

  // Precio: solo se recalcula si cambió algo que afecta la tarifa.
  // Compartir por WhatsApp, fijar coordenadas, notas, etc. NUNCA deben re-tarifar un trabajo viejo o cobrado.
  const PRICING_FIELDS = ['drop_footage', 'bore_type', 'cable_type', 'road_bore_ft', 'is_direct_bury', 'manual_adjustment'];
  const pricingChanged = PRICING_FIELDS.some(
    (k) => Object.prototype.hasOwnProperty.call(data, k) && data[k] !== undefined && String(data[k] ?? '') !== String(existing[k] ?? '')
  );
  const hasExplicitRate = data.rate_calculated !== undefined && data.rate_calculated !== null && data.rate_calculated !== '' && !isNaN(Number(data.rate_calculated));
  if (hasExplicitRate) {
    merged.rate_calculated = Math.max(0, Number(data.rate_calculated) || 0);
  } else if (pricingChanged || Object.prototype.hasOwnProperty.call(data, 'rate_calculated') || existing.rate_calculated === undefined || existing.rate_calculated === null) {
    merged.rate_calculated = calculateOrderRate(merged, settings);
  } else {
    merged.rate_calculated = existing.rate_calculated;
  }
  merged.updated_at = new Date().toISOString();

  // Strip non-column props before saving
  delete merged.photos;
  delete merged.photos_count;
  delete merged.work_photos_count;
  delete merged.cancel_photos_count;

  return new Promise((resolve, reject) => {
    const tx = db.transaction('work_orders', 'readwrite');
    const store = tx.objectStore('work_orders');
    const req = store.put(merged);

    req.onsuccess = async () => {
      const updated = await getOrderById(existing.id);
      resolve(updated);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteOrder(id) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['work_orders', 'job_photos'], 'readwrite');
    const ordersStore = tx.objectStore('work_orders');
    const photosStore = tx.objectStore('job_photos');
    const photosIdx = photosStore.index('work_order_id');

    const deleteOrderAndPhotos = (targetOrderId) => {
      if (targetOrderId === undefined || targetOrderId === null) return;
      const numericId = Number(targetOrderId);
      if (!isNaN(numericId)) {
        ordersStore.delete(numericId);
        // Borrado indexado por work_order_id sin cargar base64 a RAM
        const keyCursorReq = photosIdx.openKeyCursor(IDBKeyRange.only(numericId));
        keyCursorReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            photosStore.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      }
    };

    const numId = Number(id);
    if (!isNaN(numId) && String(id).trim() !== '') {
      const getReq = ordersStore.get(numId);
      getReq.onsuccess = () => {
        if (getReq.result) {
          deleteOrderAndPhotos(getReq.result.id);
        } else {
          // Fallback: búsqueda por job_id usando índice único
          const byJobReq = ordersStore.index('job_id').get(String(id).trim());
          byJobReq.onsuccess = () => {
            if (byJobReq.result) {
              deleteOrderAndPhotos(byJobReq.result.id);
            }
          };
        }
      };
    } else {
      const byJobReq = ordersStore.index('job_id').get(String(id || '').trim());
      byJobReq.onsuccess = () => {
        if (byJobReq.result) {
          deleteOrderAndPhotos(byJobReq.result.id);
        }
      };
    }

    tx.oncomplete = () => resolve({ success: true });
    tx.onerror = () => reject(tx.error);
  });
}

export async function reactivateOrder(id) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['work_orders', 'job_photos'], 'readwrite');
    const ordersStore = tx.objectStore('work_orders');
    const photosStore = tx.objectStore('job_photos');
    const photosIdx = photosStore.index('work_order_id');

    const targetId = Number(id);
    const getReq = ordersStore.get(targetId);
    getReq.onsuccess = () => {
      const order = getReq.result;
      if (order) {
        order.status = 'Pendiente';
        order.cancel_reason = '';
        order.visited_site = null;
        order.completed_at = null;
        order.whatsapp_shared = 0;
        order.whatsapp_shared_at = null;
        order.updated_at = new Date().toISOString();
        delete order.photos;
        delete order.photos_count;
        delete order.work_photos_count;
        delete order.cancel_photos_count;
        ordersStore.put(order);
      }
    };

    if (!isNaN(targetId)) {
      const keyCursorReq = photosIdx.openKeyCursor(IDBKeyRange.only(targetId));
      keyCursorReq.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (cursor) {
          photosStore.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    }

    tx.oncomplete = async () => {
      const updated = await getOrderById(id);
      resolve(updated);
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function adjustOrder(id, manual_adjustment, adjustment_reason) {
  const existing = await getOrderById(id);
  if (!existing) throw new Error('Order not found');

  const settings = await getSettings();
  const updatedOrder = {
    ...existing,
    manual_adjustment: parseFloat(manual_adjustment) || 0,
    adjustment_reason: adjustment_reason || ''
  };

  updatedOrder.rate_calculated = calculateOrderRate(updatedOrder, settings);
  return updateOrder(id, updatedOrder);
}

export async function setWhatsappShared(id, shared = true) {
  const existing = await getOrderById(id);
  if (!existing) throw new Error('Order not found');

  const isShared = shared ? 1 : 0;
  const now = isShared ? new Date().toISOString() : null;

  return updateOrder(id, {
    whatsapp_shared: isShared,
    whatsapp_shared_at: now
  });
}

export async function reorderRoute(ordersOrIds = []) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(['work_orders'], 'readwrite');
      const store = tx.objectStore('work_orders');
      const getAllReq = store.getAll();

      getAllReq.onsuccess = () => {
        const allOrders = getAllReq.result || [];
        ordersOrIds.forEach((item, idx) => {
          const id = typeof item === 'object' ? item.id : item;
          const jobId = typeof item === 'object' ? String(item.job_id || '') : String(item || '');
          const match = allOrders.find(o => 
            String(o.id) === String(id) || 
            (jobId && String(o.job_id) === jobId)
          );
          if (match) {
            match.route_order = idx + 1;
            match.updated_at = new Date().toISOString();
            store.put(match);
          }
        });
      };

      tx.oncomplete = () => resolve({ success: true });
      tx.onerror = () => reject(tx.error);
    } catch (e) {
      reject(e);
    }
  });
}

// -------------------------------------------------------------
// PHOTOS (Stored directly as Blobs / Data URLs in IndexedDB)
// -------------------------------------------------------------
function formatTxError(err, fallbackMsg) {
  if (!err) return new Error(fallbackMsg);
  if (err.name === 'QuotaExceededError') {
    return new Error('Almacenamiento del teléfono lleno. Libera espacio o exporta un backup y borra fotos antiguas.');
  }
  return err;
}

export async function addOrderPhoto(orderId, photoRecord) {
  const newPhoto = {
    work_order_id: Number(orderId),
    filename: photoRecord.filename || `job-${Date.now()}-${Math.round(Math.random() * 1e6)}.jpg`,
    original_name: photoRecord.original_name || 'photo.jpg',
    category: photoRecord.category || 'General',
    photo_data: photoRecord.photo_data || photoRecord.dataUrl || null,
    created_at: new Date().toISOString()
  };

  return withDbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction('job_photos', 'readwrite');
        const store = tx.objectStore('job_photos');
        const req = store.add(newPhoto);

        req.onsuccess = () => {
          newPhoto.id = req.result;
        };
        req.onerror = () => reject(formatTxError(req.error, 'Error al guardar la foto'));
        tx.oncomplete = () => resolve(newPhoto);
        tx.onerror = () => reject(formatTxError(tx.error || req.error, 'Error en transacción al guardar la foto'));
        tx.onabort = () => reject(formatTxError(tx.error || req.error, 'Transacción abortada al guardar la foto'));
      })
  );
}

export async function deletePhoto(photoId) {
  return withDbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction('job_photos', 'readwrite');
        const store = tx.objectStore('job_photos');
        const req = store.delete(Number(photoId));

        req.onerror = () => reject(formatTxError(req.error, 'Error al eliminar la foto'));
        tx.oncomplete = () => resolve({ success: true });
        tx.onerror = () => reject(formatTxError(tx.error || req.error, 'Error en transacción al eliminar la foto'));
        tx.onabort = () => reject(formatTxError(tx.error || req.error, 'Transacción abortada al eliminar la foto'));
      })
  );
}

// -------------------------------------------------------------
// WEEKLY SUMMARY & WEEK CLOSURES
// -------------------------------------------------------------
export async function getWeeklySummary(backendReceipts = {}) {
  const db = await getDb();
  const allOrders = await getOrders();
  const settings = await getSettings();
  const cutoffSetting = settings.cutoff_day || '0';

  const weeksMap = {};

  for (const order of allOrders) {
    const weekInfo = getWeekInfo(order.work_date, cutoffSetting);
    const key = weekInfo.key;

    if (!weeksMap[key]) {
      weeksMap[key] = {
        key,
        displayLabel: weekInfo.displayLabel,
        year: weekInfo.year,
        startDate: weekInfo.startDate,
        endDate: weekInfo.endDate,
        totalJobs: 0,
        completedCount: 0,
        pendingJobsCount: 0,
        cancelledCount: 0,
        totalFootage: 0,
        totalEarnings: 0,
        pendingEarnings: 0,
        paidEarnings: 0,
        rg6Count: 0,
        rg11Count: 0,
        eponCount: 0,
        boresCount: 0,
        orders: []
      };
    }

    const w = weeksMap[key];
    w.totalJobs++;
    if (order.status === 'Completado') {
      w.completedCount++;
      w.totalFootage += order.drop_footage || 0;
      const val = order.rate_calculated || 0;
      w.totalEarnings += val;
      if (order.payment_status === 'Cobrado') {
        w.paidEarnings += val;
      } else {
        w.pendingEarnings += val;
      }
    } else if (order.status === 'No Realizado' || order.status === 'Cancelado') {
      w.cancelledCount++;
    } else {
      w.pendingJobsCount++;
    }

    if (order.cable_type === 'RG-11') w.rg11Count++;
    if (order.cable_type === 'RG-6') w.rg6Count++;
    if (order.cable_type === 'EPON') w.eponCount++;
    if (order.bore_type && order.bore_type !== 'N') w.boresCount++;

    w.orders.push(order);
  }

  // Receipts lookup map (almacenado en la Bodega Grande IndexedDB week_receipts y localStorage)
  let receiptsMap = {};
  let receiptsMetaMap = {};

  for (const [k, val] of Object.entries(backendReceipts || {})) {
    if (val && typeof val === 'object') {
      if (val.receipt_photo || val.photo) receiptsMap[k] = val.receipt_photo || val.photo;
      receiptsMetaMap[k] = {
        receipt_filename: val.receipt_filename || val.filename || null,
        audit_summary: val.audit_summary || val.audit || null
      };
    } else if (val) {
      receiptsMap[k] = val;
    }
  }

  try {
    if (db.objectStoreNames.contains('week_receipts')) {
      const rTx = db.transaction('week_receipts', 'readonly');
      const rStore = rTx.objectStore('week_receipts');
      const allR = await new Promise((res) => {
        const req = rStore.getAll();
        req.onsuccess = () => res(req.result || []);
        req.onerror = () => res([]);
      });
      for (const r of allR) {
        if (r && r.week_key) {
          if (r.receipt_photo) receiptsMap[r.week_key] = r.receipt_photo;
          receiptsMetaMap[r.week_key] = {
            receipt_filename: r.receipt_filename || null,
            audit_summary: r.audit_summary || null
          };
        }
      }
    }
  } catch (e) {}

  // Sincronización y respaldo con localStorage
  if (typeof window !== 'undefined') {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('receipt_') && !k.startsWith('receipt_fn_') && !k.startsWith('receipt_audit_')) {
          const wKey = k.replace('receipt_', '');
          const localPhoto = localStorage.getItem(k);
          const localFn = localStorage.getItem('receipt_fn_' + wKey);
          const localAudit = localStorage.getItem('receipt_audit_' + wKey);
          if (localPhoto && !receiptsMap[wKey]) {
            receiptsMap[wKey] = localPhoto;
            receiptsMetaMap[wKey] = {
              receipt_filename: localFn || null,
              audit_summary: localAudit || null
            };
            if (db.objectStoreNames.contains('week_receipts')) {
              try {
                const mTx = db.transaction('week_receipts', 'readwrite');
                mTx.objectStore('week_receipts').put({
                  week_key: wKey,
                  receipt_photo: localPhoto,
                  receipt_filename: localFn || null,
                  audit_summary: localAudit || null,
                  updated_at: new Date().toISOString()
                });
              } catch (_) {}
            }
          }
        }
      }
    } catch (e) {}
  }

  // Incluir semanas que tienen comprobantes/liquidaciones registradas aunque no tengan órdenes todavía
  for (const weekKey of Object.keys(receiptsMap)) {
    if (!weeksMap[weekKey]) {
      const parts = weekKey.split('_al_');
      const startDate = parts[0] || weekKey;
      const endDate = parts[1] || weekKey;
      const sD = new Date(startDate + 'T12:00:00');
      const eD = new Date(endDate + 'T12:00:00');
      const startShort = `${sD.getMonth() + 1}/${sD.getDate()}`;
      const endShort = `${eD.getMonth() + 1}/${eD.getDate()}`;
      const displayLabel = `${startShort} al ${endShort}`;

      let auditData = null;
      try {
        const meta = receiptsMetaMap[weekKey] || {};
        auditData = meta.audit_summary ? (typeof meta.audit_summary === 'string' ? JSON.parse(meta.audit_summary) : meta.audit_summary) : null;
      } catch (e) {}

      const settlementEarnings = Number(auditData?.reported_total ?? auditData?.totalPay ?? auditData?.subtotal ?? 0);
      const settlementJobs = Array.isArray(auditData?.items) ? auditData.items.length : 0;

      weeksMap[weekKey] = {
        key: weekKey,
        displayLabel,
        year: eD.getFullYear() || new Date().getFullYear(),
        startDate,
        endDate,
        totalJobs: settlementJobs,
        completedCount: settlementJobs,
        pendingJobsCount: 0,
        cancelledCount: 0,
        totalFootage: 0,
        totalEarnings: settlementEarnings,
        pendingEarnings: 0,
        paidEarnings: settlementEarnings,
        rg6Count: 0,
        rg11Count: 0,
        eponCount: 0,
        boresCount: 0,
        orders: []
      };
    }
  }

  const weeks = Object.values(weeksMap)
    .map((w) => {
      const completedOrders = w.orders.filter((o) => o.status === 'Completado');
      const activeOrders = w.orders.filter((o) => o.status !== 'No Realizado' && o.status !== 'Cancelado');
      const payableOrders = completedOrders.length > 0 ? completedOrders : activeOrders;
      const meta = receiptsMetaMap[w.key] || {};
      const receiptPhoto = receiptsMap[w.key] || null;
      const isPaid = (w.orders.length === 0 && receiptPhoto) ? true : (payableOrders.length > 0 && payableOrders.every((o) => o.payment_status === 'Cobrado'));

      let auditObj = null;
      try {
        auditObj = meta.audit_summary ? (typeof meta.audit_summary === 'string' ? JSON.parse(meta.audit_summary) : meta.audit_summary) : null;
      } catch (e) {}

      const reportedPay = auditObj ? Number(auditObj.reported_total ?? auditObj.totalPay ?? 0) : 0;
      const auditedDiff = auditObj ? Number(auditObj.difference ?? 0) : 0;
      let effectiveEarnings = Math.round(w.totalEarnings * 100) / 100;
      let effectivePaid = Math.round(w.paidEarnings * 100) / 100;
      let effectivePending = Math.round(w.pendingEarnings * 100) / 100;

      if (isPaid && reportedPay > 0) {
        effectivePaid = Math.round(reportedPay * 100) / 100;
        effectiveEarnings = Math.round(Math.max(w.totalEarnings, reportedPay) * 100) / 100;
        // Si hubo faltante (pagaron menos de lo producido), reflejarlo en saldo pendiente por reclamar
        if (w.totalEarnings > reportedPay + 0.01) {
          effectivePending = Math.round((w.totalEarnings - reportedPay) * 100) / 100;
        }
      }

      return {
        ...w,
        totalFootage: Math.round(w.totalFootage * 100) / 100,
        totalEarnings: effectiveEarnings,
        paidEarnings: effectivePaid,
        pendingEarnings: effectivePending,
        settlementTotal: reportedPay > 0 ? reportedPay : null,
        settlementDifference: auditedDiff,
        isPaid,
        payment_status: isPaid ? 'Cobrado' : 'Pendiente',
        receipt_photo: receiptPhoto,
        receipt_filename: meta.receipt_filename || null,
        audit_summary: meta.audit_summary || null
      };
    })
    .sort((a, b) => b.startDate.localeCompare(a.startDate));

  // Global KPIs consistentes con semanas (incluye liquidaciones ajustadas y semanas solo con comprobante)
  let totalAllEarnings = 0;
  let totalPending = 0;
  let totalPaid = 0;
  let totalFeetAll = 0;
  let totalCompletedCount = 0;

  for (const w of weeks) {
    totalCompletedCount += w.completedCount || 0;
    totalFeetAll += w.totalFootage || 0;
    totalAllEarnings += w.totalEarnings || 0;
    totalPaid += w.paidEarnings || 0;
    totalPending += w.pendingEarnings || 0;
  }

  const parsedCutoff = parseCutoffDay(cutoffSetting);

  const totalOrdersCount = weeks.reduce((sum, w) => sum + (w.totalJobs || 0), 0);

  return {
    cutoffDay: parsedCutoff,
    weeks,
    summary: {
      totalAllEarnings: Math.round(totalAllEarnings * 100) / 100,
      totalPending: Math.round(totalPending * 100) / 100,
      totalPaid: Math.round(totalPaid * 100) / 100,
      totalFeetAll: Math.round(totalFeetAll),
      totalOrdersCount: Math.max(allOrders.length, totalOrdersCount),
      totalCompletedCount,
      cutoffDay: parsedCutoff
    }
  };
}

export async function updateWeekStatus(weekKey, paymentStatus, receiptPhoto = undefined, receiptFilename = undefined, auditSummary = undefined) {
  const db = await getDb();
  const summary = await getWeeklySummary();
  const targetWeek = summary.weeks.find((w) => w.key === weekKey);

  // 1. Guardar o eliminar el comprobante en IndexedDB (esperando confirmación real de la transacción)
  const auditString = auditSummary ? (typeof auditSummary === 'string' ? auditSummary : JSON.stringify(auditSummary)) : null;
  if (receiptPhoto) {
    if (db.objectStoreNames.contains('week_receipts')) {
      await new Promise((resolve) => {
        try {
          const rTx = db.transaction('week_receipts', 'readwrite');
          rTx.objectStore('week_receipts').put({
            week_key: weekKey,
            receipt_photo: receiptPhoto,
            receipt_filename: receiptFilename || null,
            audit_summary: auditString,
            updated_at: new Date().toISOString()
          });
          rTx.oncomplete = () => resolve();
          rTx.onerror = () => resolve();
        } catch (e) {
          console.warn('Error guardando en week_receipts:', e);
          resolve();
        }
      });
    }
    // Liberar cualquier copia heredada en localStorage para proteger la cuota de 5MB
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('receipt_' + weekKey);
        localStorage.removeItem('receipt_fn_' + weekKey);
        localStorage.removeItem('receipt_audit_' + weekKey);
      } catch (_) {}
    }
  } else if (receiptPhoto === null || receiptPhoto === '') {
    if (db.objectStoreNames.contains('week_receipts')) {
      await new Promise((resolve) => {
        try {
          const rTx = db.transaction('week_receipts', 'readwrite');
          rTx.objectStore('week_receipts').delete(weekKey);
          rTx.oncomplete = () => resolve();
          rTx.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('receipt_' + weekKey);
        localStorage.removeItem('receipt_fn_' + weekKey);
        localStorage.removeItem('receipt_audit_' + weekKey);
      } catch (_) {}
    }
  }

  // Si la semana no tiene órdenes registradas aún, terminar exitosamente
  if (!targetWeek || !targetWeek.orders || targetWeek.orders.length === 0) {
    return { success: true, message: 'Week updated', updatedCount: 0 };
  }

  const targetStatus = paymentStatus === 'Cobrado' ? 'Cobrado' : 'Pendiente';
  const completedOrders = targetWeek.orders.filter((o) => o.status === 'Completado');
  const activeOrders = targetWeek.orders.filter(
    (o) => o.status !== 'No Realizado' && o.status !== 'Cancelado'
  );
  // Solo marcar como Cobrado las órdenes ya Completadas
  const targetOrders = targetStatus === 'Cobrado'
    ? (completedOrders.length > 0 ? completedOrders : activeOrders)
    : activeOrders;

  const tx = db.transaction('work_orders', 'readwrite');
  const store = tx.objectStore('work_orders');

  for (const order of targetOrders) {
    const cleanOrder = { ...order };
    delete cleanOrder.photos;
    delete cleanOrder.photos_count;
    delete cleanOrder.work_photos_count;
    delete cleanOrder.cancel_photos_count;
    cleanOrder.payment_status = targetStatus;
    cleanOrder.updated_at = new Date().toISOString();
    store.put(cleanOrder);
  }

  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve({ success: true, updatedCount: targetOrders.length });
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteWeekReceipt(weekKey) {
  const db = await getDb();
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('receipt_' + weekKey);
      localStorage.removeItem('receipt_fn_' + weekKey);
      localStorage.removeItem('receipt_audit_' + weekKey);
    } catch (_) {}
  }
  if (!db.objectStoreNames.contains('week_receipts')) return { success: true };
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('week_receipts', 'readwrite');
      const store = tx.objectStore('week_receipts');
      store.delete(weekKey);
      tx.oncomplete = () => resolve({ success: true });
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      resolve({ success: true });
    }
  });
}

export async function saveWeekReceipt(weekKey, receiptData, options = {}) {
  const db = await getDb();
  const photo = typeof receiptData === 'object' && receiptData !== null
    ? (receiptData.receipt_photo || receiptData.photo || null)
    : receiptData;
  const filename = typeof receiptData === 'object' && receiptData !== null
    ? (receiptData.receipt_filename || receiptData.filename || null)
    : null;
  const audit = typeof receiptData === 'object' && receiptData !== null
    ? (receiptData.audit_summary || null)
    : null;
  const auditStr = audit ? (typeof audit === 'string' ? audit : JSON.stringify(audit)) : null;

  // Liberar copias viejas en localStorage para no consumir la cuota de 5MB
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('receipt_' + weekKey);
      localStorage.removeItem('receipt_fn_' + weekKey);
      localStorage.removeItem('receipt_audit_' + weekKey);
    } catch (_) {}
  }

  if (!db.objectStoreNames.contains('week_receipts')) return { success: true };
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('week_receipts', 'readwrite');
      const store = tx.objectStore('week_receipts');
      const record = {
        week_key: weekKey,
        receipt_photo: photo,
        receipt_filename: filename,
        audit_summary: auditStr,
        updated_at: new Date().toISOString()
      };
      if (options && options.onlyIfMissing) {
        // Copia del servidor: solo rellenar si el teléfono no tiene ya su propio comprobante (el teléfono manda)
        const getReq = store.get(weekKey);
        getReq.onsuccess = () => {
          if (!getReq.result) store.put(record);
        };
      } else {
        store.put(record);
      }
      tx.oncomplete = () => resolve({ success: true });
      tx.onerror = () => reject(tx.error);
    } catch (err) {
      resolve({ success: false, error: err.message });
    }
  });
}

export async function getSheetByDate(sheetDate) {
  if (!sheetDate) return null;
  const db = await getDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('dispatch_sheets', 'readonly');
      const store = tx.objectStore('dispatch_sheets');
      const idx = store.index('sheet_date');
      const req = idx.getAll(sheetDate);
      req.onsuccess = () => {
        const list = req.result || [];
        resolve(list.length > 0 ? list[list.length - 1] : null);
      };
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

// -------------------------------------------------------------
// MONTHLY SUMMARY & EXPENSES
// -------------------------------------------------------------
export async function getMonthlySummary(monthParam) {
  const now = new Date();
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const selectedMonth = monthParam || currentMonthKey;

  const weeklySummary = await getWeeklySummary();
  const allWeeks = weeklySummary.weeks;

  // Assign each week to a single canonical month so straddling weeks are NEVER double-counted across two months
  const getCanonicalWeekMonth = (w) => {
    const startMonth = (w.startDate || '').substring(0, 7);
    const endMonth = (w.endDate || '').substring(0, 7);
    if (startMonth === endMonth) return endMonth;
    const hasOrdersInEndMonth = (w.orders || []).some((o) =>
      normalizeDateStr(o.work_date).startsWith(endMonth)
    );
    return hasOrdersInEndMonth ? endMonth : startMonth;
  };

  const monthWeeks = allWeeks.filter((w) => getCanonicalWeekMonth(w) === selectedMonth);

  let totalMonthEarnings = 0;
  let totalMonthPaid = 0;
  let totalMonthPending = 0;
  let totalMonthCompletedJobs = 0;
  let totalMonthFootage = 0;

  for (const w of monthWeeks) {
    totalMonthEarnings += w.totalEarnings || 0;
    totalMonthPaid += w.paidEarnings || 0;
    totalMonthPending += w.pendingEarnings || 0;
    totalMonthCompletedJobs += w.completedCount || 0;
    totalMonthFootage += w.totalFootage || 0;
  }

  // Fetch expenses for this month (separating business vs personal)
  const PERSONAL_CATS = new Set([
    'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
    'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
    'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
  ]);
  const expenses = await getExpenses(selectedMonth);
  let totalExpenses = 0;
  let totalBusinessExpenses = 0;
  let totalPersonalExpenses = 0;
  const expensesByCategory = {};
  const businessExpensesByCategory = {};
  const personalExpensesByCategory = {};

  for (const exp of expenses) {
    const amt = parseFloat(exp.amount) || 0;
    const isPersonal = exp.expense_type === 'personal' || PERSONAL_CATS.has(exp.category);
    totalExpenses += amt;
    expensesByCategory[exp.category] = (expensesByCategory[exp.category] || 0) + amt;
    if (isPersonal) {
      totalPersonalExpenses += amt;
      personalExpensesByCategory[exp.category] = (personalExpensesByCategory[exp.category] || 0) + amt;
    } else {
      totalBusinessExpenses += amt;
      businessExpensesByCategory[exp.category] = (businessExpensesByCategory[exp.category] || 0) + amt;
    }
  }

  const netPaidBalance = totalMonthPaid - totalExpenses;
  const netBusinessPaidBalance = totalMonthPaid - totalBusinessExpenses;
  const netProjectedBalance = totalMonthEarnings - totalExpenses;
  const marginPercent = totalMonthPaid > 0 ? Math.round((netPaidBalance / totalMonthPaid) * 100) : 0;
  const businessMarginPercent = totalMonthPaid > 0 ? Math.round((netBusinessPaidBalance / totalMonthPaid) * 100) : 0;

  // Available months list
  const monthsSet = new Set();
  monthsSet.add(currentMonthKey);
  allWeeks.forEach((w) => {
    const cMonth = getCanonicalWeekMonth(w);
    if (cMonth) monthsSet.add(cMonth);
  });
  const allExpenses = await getExpenses();
  allExpenses.forEach((e) => {
    if (e.month_key) monthsSet.add(e.month_key);
    else if (e.expense_date) monthsSet.add(normalizeDateStr(e.expense_date).substring(0, 7));
  });

  const availableMonths = Array.from(monthsSet).sort().reverse();

  const totals = {
    totalWeeksCount: monthWeeks.length,
    completedWeeksCount: monthWeeks.filter((w) => w.isPaid).length,
    totalJobs: totalMonthCompletedJobs,
    totalFootage: Math.round(totalMonthFootage),
    totalEarnings: Math.round(totalMonthEarnings * 100) / 100,
    totalPaid: Math.round(totalMonthPaid * 100) / 100,
    totalPending: Math.round(totalMonthPending * 100) / 100,
    totalExpenses: Math.round(totalExpenses * 100) / 100,
    totalBusinessExpenses: Math.round(totalBusinessExpenses * 100) / 100,
    totalPersonalExpenses: Math.round(totalPersonalExpenses * 100) / 100,
    netPaidBalance: Math.round(netPaidBalance * 100) / 100,
    netBusinessPaidBalance: Math.round(netBusinessPaidBalance * 100) / 100,
    netProjectedBalance: Math.round(netProjectedBalance * 100) / 100,
    marginPercent,
    businessMarginPercent
  };

  return {
    targetMonth: selectedMonth,
    selectedMonth,
    availableMonths,
    weeks: monthWeeks,
    expenses,
    expensesByCategory,
    businessExpensesByCategory,
    personalExpensesByCategory,
    totals,
    kpis: {
      totalBilled: totals.totalEarnings,
      totalPaid: totals.totalPaid,
      totalPending: totals.totalPending,
      totalJobs: totals.totalJobs,
      completedJobs: totals.totalJobs,
      totalFootage: totals.totalFootage,
      totalExpenses: totals.totalExpenses,
      totalBusinessExpenses: totals.totalBusinessExpenses,
      totalPersonalExpenses: totals.totalPersonalExpenses,
      netEarnings: totals.netBusinessPaidBalance,
      netMarginPercent: totals.marginPercent
    }
  };
}

export async function getExpenses(monthKey = null) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('monthly_expenses', 'readonly');
    const store = tx.objectStore('monthly_expenses');
    const req = store.getAll();

    req.onsuccess = () => {
      let list = req.result || [];
      if (monthKey) {
        list = list.filter((e) => {
          const mKey = e.month_key || (e.expense_date ? normalizeDateStr(e.expense_date).substring(0, 7) : '');
          return mKey === monthKey;
        });
      }
      list.sort((a, b) => {
        if (b.expense_date !== a.expense_date) return String(b.expense_date || '').localeCompare(String(a.expense_date || ''));
        return (b.id || 0) - (a.id || 0);
      });
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function createExpense(data) {
  const db = await getDb();
  const expDate = normalizeDateStr(data.expense_date) || getLocalTodayStr();
  const PERSONAL_CATS = new Set([
    'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
    'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
    'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
  ]);
  const cat = data.category || 'Combustible';
  const inferredType = PERSONAL_CATS.has(cat) ? 'personal' : 'business';
  const newExp = {
    month_key: data.month_key || expDate.substring(0, 7),
    expense_date: expDate,
    category: cat,
    expense_type: data.expense_type === 'personal' || PERSONAL_CATS.has(cat) ? 'personal' : (data.expense_type || inferredType),
    description: data.description || '',
    amount: parseFloat(data.amount) || 0,
    receipt_photo: data.receipt_photo || null,
    receipt_data: data.receipt_data || null,
    server_id: data.server_id || null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  if (data.id !== undefined && data.id !== null) {
    newExp.id = Number(data.id);
  }

  return new Promise((resolve, reject) => {
    const tx = db.transaction('monthly_expenses', 'readwrite');
    const store = tx.objectStore('monthly_expenses');
    const req = newExp.id ? store.put(newExp) : store.add(newExp);

    req.onsuccess = () => {
      newExp.id = req.result;
      resolve(newExp);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getExpenseById(id) {
  const db = await getDb();
  return new Promise((resolve) => {
    try {
      const req = db.transaction('monthly_expenses', 'readonly').objectStore('monthly_expenses').get(Number(id));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

export async function deleteExpense(id) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('monthly_expenses', 'readwrite');
    const store = tx.objectStore('monthly_expenses');
    const req = store.delete(Number(id));

    req.onsuccess = () => resolve({ success: true });
    req.onerror = () => reject(req.error);
  });
}

// -------------------------------------------------------------
// DISPATCH SHEETS
// -------------------------------------------------------------
export async function getDispatchSheets() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dispatch_sheets', 'readonly');
    const store = tx.objectStore('dispatch_sheets');
    const req = store.getAll();

    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => (b.id || 0) - (a.id || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function createDispatchSheet(data) {
  const db = await getDb();
  const record = {
    sheet_date: normalizeDateStr(data.sheet_date) || getLocalTodayStr(),
    filename: data.filename || `sheet-${Date.now()}.jpg`,
    original_name: data.original_name || 'sheet.jpg',
    extracted_text: data.extracted_text || '',
    orders_count: data.orders_count || 0,
    photo_data: data.photo_data || null,
    created_at: new Date().toISOString()
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction('dispatch_sheets', 'readwrite');
    const store = tx.objectStore('dispatch_sheets');
    const req = store.add(record);

    req.onsuccess = () => {
      record.id = req.result;
      resolve(record);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteDispatchSheet(idOrFilename) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dispatch_sheets', 'readwrite');
    const store = tx.objectStore('dispatch_sheets');
    const raw = String(idOrFilename || '').trim();
    const numId = Number(raw);

    if (!isNaN(numId) && raw !== '' && /^\d+$/.test(raw)) {
      store.delete(numId);
    } else {
      const cleanName = raw.replace(/^sheets\//, '');
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (cursor) {
          const val = cursor.value || {};
          if (val.filename === raw || val.filename === cleanName || val.original_name === raw) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
    }

    tx.oncomplete = () => resolve({ success: true });
    tx.onerror = () => reject(tx.error);
  });
}

// -------------------------------------------------------------
// DAILY WORKDAYS & MILEAGE (IndexedDB v5 - inmune a cuota 5MB de localStorage)
// -------------------------------------------------------------
export async function getAllWorkdaysLocal(year = null) {
  const db = await getDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('daily_workdays', 'readonly');
      const req = tx.objectStore('daily_workdays').getAll();
      req.onsuccess = () => {
        let list = (req.result || []).filter((r) => r && r.date);
        if (year && year !== 'ALL') {
          list = list.filter((r) => String(r.date || '').startsWith(`${year}-`));
        }
        list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch (_) {
      resolve([]);
    }
  });
}

export async function getWorkdayByDateLocal(dateStr) {
  if (!dateStr) return null;
  const db = await getDb();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('daily_workdays', 'readonly');
      const req = tx.objectStore('daily_workdays').get(dateStr);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
}

export async function saveWorkdayLocal(record) {
  if (!record || !record.date) return null;
  const db = await getDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('daily_workdays', 'readwrite');
      tx.objectStore('daily_workdays').put({
        ...record,
        updated_at: new Date().toISOString()
      });
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    } catch (e) {
      reject(e);
    }
  });
}

export async function deleteWorkdayLocal(dateStr) {
  if (!dateStr) return false;
  const db = await getDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('daily_workdays', 'readwrite');
      tx.objectStore('daily_workdays').delete(dateStr);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    } catch (e) {
      reject(e);
    }
  });
}

export async function deleteDayLocal(dateStr) {
  if (!dateStr) return { ok: false, deletedOrders: 0 };
  const allOrders = await getOrders();
  const dayOrders = allOrders.filter((o) => String(o.work_date || '').slice(0, 10) === String(dateStr).slice(0, 10));
  for (const ord of dayOrders) {
    await deleteOrder(ord.id);
  }
  await deleteWorkdayLocal(dateStr);
  return { ok: true, date: dateStr, deletedOrders: dayOrders.length };
}

export async function adjustWorkdayLocal(body = {}) {
  const dateStr = body.date || getLocalTodayStr();
  const existing = (await getWorkdayByDateLocal(dateStr)) || { date: dateStr };
  const nextRecord = {
    ...existing,
    date: dateStr,
    start_time: body.start_time !== undefined ? body.start_time : existing.start_time,
    end_time: body.end_time !== undefined ? body.end_time : existing.end_time,
    total_miles: body.total_miles !== undefined ? Number(body.total_miles) : (Number(existing.total_miles) || 0),
    total_minutes: body.total_minutes !== undefined ? Number(body.total_minutes) : (Number(existing.total_minutes) || 0),
    status: body.status !== undefined ? body.status : (existing.status || 'completed')
  };
  return saveWorkdayLocal(nextRecord);
}

// -------------------------------------------------------------
// BATCH IMPORT ORDERS & LOOKUP BY JOB ID
// -------------------------------------------------------------
export async function getOrderByJobId(jobId) {
  if (!jobId) return null;
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('work_orders', 'readonly');
    const store = tx.objectStore('work_orders');
    const index = store.index('job_id');
    const req = index.get(String(jobId).trim());
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function resolveResendJobId(rawJobId, targetDate, allOrdersCache = null) {
  const trimmed = String(rawJobId || '').trim();
  const baseId = trimmed.replace(/-R[CN]\d+$/i, '');
  if (!baseId) {
    return { original_job_id: '', assigned_job_id: '', suffix: '', is_resend: false, prev_status: null, prev_date: null };
  }

  const allOrders = allOrdersCache || (await getOrders({}));
  const escapedBase = baseId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const suffixRegex = new RegExp(`^${escapedBase}-R[CN]\\d+$`, 'i');

  const matches = allOrders
    .filter((m) => m.job_id === baseId || suffixRegex.test(String(m.job_id || '')))
    .sort((a, b) => {
      const dateCmp = String(b.work_date || '').localeCompare(String(a.work_date || ''));
      if (dateCmp !== 0) return dateCmp;
      return (b.id || 0) - (a.id || 0);
    });

  if (matches.length === 0) {
    return { original_job_id: baseId, assigned_job_id: baseId, suffix: '', is_resend: false, prev_status: null, prev_date: null };
  }

  const normalizedTarget = normalizeDateStr(targetDate) || getLocalTodayStr();
  const sameDay = matches.find((m) => normalizeDateStr(m.work_date) === normalizedTarget);
  if (sameDay) {
    return {
      original_job_id: baseId,
      assigned_job_id: sameDay.job_id,
      suffix: '',
      is_resend: false,
      same_day: true,
      prev_status: sameDay.status,
      prev_date: sameDay.work_date
    };
  }

  const latest = matches[0];
  if (latest.status === 'Pendiente') {
    return {
      original_job_id: baseId,
      assigned_job_id: latest.job_id,
      suffix: '',
      is_resend: false,
      prev_status: latest.status,
      prev_date: latest.work_date
    };
  }

  let maxNum = 0;
  for (const m of matches) {
    const match = String(m.job_id || '').match(/-R[CN](\d+)$/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }

  const nextNum = maxNum + 1;
  const letter = latest.status === 'Completado' ? 'C' : 'N';
  const suffix = `-R${letter}${nextNum}`;
  return {
    original_job_id: baseId,
    assigned_job_id: `${baseId}${suffix}`,
    suffix,
    is_resend: true,
    prev_status: latest.status,
    prev_date: latest.work_date
  };
}

export async function checkOrdersHistory(jobIds = [], workDate = null) {
  const targetDate = normalizeDateStr(workDate) || getLocalTodayStr();
  const allOrders = await getOrders({});
  const results = {};
  for (const rawId of jobIds) {
    const key = String(rawId || '').trim();
    if (!key) continue;
    results[key] = await resolveResendJobId(key, targetDate, allOrders);
  }
  return { results };
}

export async function batchImportOrders(ordersList = []) {
  const results = {
    total: ordersList.length,
    imported: 0,
    updated: 0,
    skipped: 0,
    count: 0,
    errors: []
  };

  for (let i = 0; i < ordersList.length; i++) {
    const raw = ordersList[i] || {};
    const cleanJobId = String(raw.job_id || '').trim();
    const targetDate = normalizeDateStr(raw.work_date) || getLocalTodayStr();
    const resolved = cleanJobId ? await resolveResendJobId(cleanJobId, targetDate) : null;
    const finalJobId = (resolved && resolved.assigned_job_id) ? resolved.assigned_job_id : `SIN-ID-${Date.now()}-${i + 1}`;
    const o = {
      ...raw,
      job_id: finalJobId,
      work_date: targetDate,
      status: raw.status || 'Pendiente',
      payment_status: raw.payment_status || 'Pendiente'
    };
    try {
      const existing = await getOrderByJobId(o.job_id);
      if (existing) {
        // Preserve already completed, cancelled, or paid orders on accidental re-scans (never overwrite footage/bore/rate/adjustments)
        const isLockedState =
          existing.status === 'Completado' ||
          existing.status === 'No Realizado' ||
          existing.status === 'Cancelado' ||
          existing.payment_status === 'Cobrado';
        const { rate_calculated: _ignoredScanRate, ...scanFieldsWithoutRate } = o;
        const mergedInput = isLockedState
          ? {
              ...existing,
              phone: existing.phone || o.phone || '',
              raw_notes: existing.raw_notes || o.raw_notes || '',
              latitude: existing.latitude ?? o.latitude ?? null,
              longitude: existing.longitude ?? o.longitude ?? null,
              is_priority: o.is_priority !== undefined ? (o.is_priority ? 1 : 0) : (existing.is_priority ? 1 : 0),
              rate_calculated: existing.rate_calculated
            }
          : {
              ...scanFieldsWithoutRate,
              // Conservar lo que el técnico ya tenía (pin manual, teléfono, notas, Direct Bury) si existe
              latitude: existing.latitude ?? o.latitude ?? null,
              longitude: existing.longitude ?? o.longitude ?? null,
              phone: existing.phone || o.phone || '',
              raw_notes: existing.raw_notes || o.raw_notes || '',
              is_priority: o.is_priority !== undefined ? (o.is_priority ? 1 : 0) : (existing.is_priority ? 1 : 0),
              is_direct_bury: (existing.is_direct_bury || o.is_direct_bury) ? 1 : 0,
              manual_adjustment: existing.manual_adjustment || o.manual_adjustment || 0,
              adjustment_reason: existing.adjustment_reason || o.adjustment_reason || '',
              route_order: existing.route_order || o.route_order || 0,
              // Dejar undefined para que updateOrder recalcule con tarifa + manual_adjustment preservado
              rate_calculated: undefined
            };
        await updateOrder(existing.id, mergedInput);
        results.updated++;
      } else {
        await createOrder(o);
        results.imported++;
      }
    } catch (err) {
      if (err.name === 'ConstraintError') {
        results.skipped++;
      } else {
        results.errors.push(err.message);
      }
    }
  }

  results.count = results.imported + results.updated;
  return results;
}

// -------------------------------------------------------------
// BACKUP & RESTORE (Full Local-First independence)
// -------------------------------------------------------------
export async function exportAllData() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const storeNames = ['work_orders', 'job_photos', 'monthly_expenses', 'dispatch_sheets', 'settings'];
    if (db.objectStoreNames.contains('week_receipts')) storeNames.push('week_receipts');
    if (db.objectStoreNames.contains('daily_workdays')) storeNames.push('daily_workdays');
    const tx = db.transaction(storeNames, 'readonly');

    const ordersReq = tx.objectStore('work_orders').getAll();
    const photosReq = tx.objectStore('job_photos').getAll();
    const expReq = tx.objectStore('monthly_expenses').getAll();
    const sheetsReq = tx.objectStore('dispatch_sheets').getAll();
    const settingsReq = tx.objectStore('settings').getAll();
    const receiptsReq = db.objectStoreNames.contains('week_receipts')
      ? tx.objectStore('week_receipts').getAll()
      : { result: [] };
    const workdaysReq = db.objectStoreNames.contains('daily_workdays')
      ? tx.objectStore('daily_workdays').getAll()
      : { result: [] };

    tx.oncomplete = () => {
      const workdaysMap = new Map();
      (workdaysReq.result || []).forEach((w) => {
        if (w && w.date) workdaysMap.set(w.date, w);
      });

      let frequent_destinations = null;
      try {
        // Fallback: recoger cualquier jornada heredada si aún quedara en localStorage
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('xfinity_workday_')) {
            const raw = localStorage.getItem(k);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed && parsed.date && !workdaysMap.has(parsed.date)) {
                workdaysMap.set(parsed.date, parsed);
              }
            }
          }
        }
        const rawFreq = localStorage.getItem('xfinity_saved_frequent_destinations_v1');
        if (rawFreq) frequent_destinations = JSON.parse(rawFreq);
      } catch (_) {}

      const backup = {
        version: 3,
        exported_at: new Date().toISOString(),
        settings: settingsReq.result || [],
        orders: ordersReq.result || [],
        photos: photosReq.result || [],
        expenses: expReq.result || [],
        sheets: sheetsReq.result || [],
        week_receipts: receiptsReq.result || [],
        workdays: Array.from(workdaysMap.values()),
        frequent_destinations
      };
      // JSON compacto (sin indentación excesiva) para ahorrar ~30% de memoria en móviles con muchas fotos
      resolve(JSON.stringify(backup));
    };

    tx.onerror = () => reject(tx.error);
  });
}

export async function importAllData(jsonString) {
  const data = typeof jsonString === 'string' ? JSON.parse(jsonString) : jsonString;
  const db = await getDb();

  return new Promise((resolve, reject) => {
    const storeNames = ['work_orders', 'job_photos', 'monthly_expenses', 'dispatch_sheets', 'settings'];
    const hasReceiptsStore = db.objectStoreNames.contains('week_receipts');
    const hasWorkdaysStore = db.objectStoreNames.contains('daily_workdays');
    if (hasReceiptsStore) storeNames.push('week_receipts');
    if (hasWorkdaysStore) storeNames.push('daily_workdays');

    const tx = db.transaction(storeNames, 'readwrite');

    const ordersStore = tx.objectStore('work_orders');
    const photosStore = tx.objectStore('job_photos');
    const expStore = tx.objectStore('monthly_expenses');
    const sheetsStore = tx.objectStore('dispatch_sheets');
    const settingsStore = tx.objectStore('settings');
    const receiptsStore = hasReceiptsStore ? tx.objectStore('week_receipts') : null;
    const workdaysStore = hasWorkdaysStore ? tx.objectStore('daily_workdays') : null;

    // Clear existing stores
    ordersStore.clear();
    photosStore.clear();
    expStore.clear();
    sheetsStore.clear();
    settingsStore.clear();
    if (receiptsStore) receiptsStore.clear();
    if (workdaysStore) workdaysStore.clear();

    // Restore Settings
    if (Array.isArray(data.settings)) {
      data.settings.forEach((s) => settingsStore.put(s));
    }

    // Restore Orders (clonando para no mutar el objeto recibido y limpiando campos derivados)
    if (Array.isArray(data.orders)) {
      data.orders.forEach((o) => {
        if (!o) return;
        const { photos, photos_count, work_photos_count, cancel_photos_count, ...cleanOrder } = o;
        ordersStore.put(cleanOrder);
      });
    }

    // Restore Photos
    if (Array.isArray(data.photos)) {
      data.photos.forEach((p) => photosStore.put(p));
    }

    // Restore Expenses
    if (Array.isArray(data.expenses)) {
      data.expenses.forEach((e) => expStore.put(e));
    }

    // Restore Sheets
    if (Array.isArray(data.sheets)) {
      data.sheets.forEach((s) => sheetsStore.put(s));
    }

    // Restore Week Receipts (Comprobantes de Cierre Semanal y PDFs)
    if (receiptsStore && Array.isArray(data.week_receipts)) {
      data.week_receipts.forEach((r) => {
        if (r && r.week_key) receiptsStore.put(r);
      });
    }

    // Restore Daily Workdays in IndexedDB
    if (workdaysStore && Array.isArray(data.workdays)) {
      data.workdays.forEach((w) => {
        if (w && w.date) workdaysStore.put(w);
      });
    }

    // Limpiar claves obsoletas de localStorage SOLO después de que la restauración se guardó con éxito
    const cleanLocalCachesAfterRestore = () => {
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (
            k &&
            (k.startsWith('xfinity_workday_') ||
              k.startsWith('receipt_') ||
              k.startsWith('xfinity_cached_') ||
              k.startsWith('travesia_mode_'))
          ) {
            localStorage.removeItem(k);
          }
        }
        if (Array.isArray(data.frequent_destinations) && data.frequent_destinations.length > 0) {
          localStorage.setItem('xfinity_saved_frequent_destinations_v1', JSON.stringify(data.frequent_destinations));
        }
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith('xfinity_')) sessionStorage.removeItem(k);
        }
      } catch (_) {}
    };

    tx.oncomplete = () => {
      cleanLocalCachesAfterRestore();
      resolve({ success: true, count: data.orders?.length || 0 });
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllData() {
  const db = await getDb();
  await new Promise((resolve, reject) => {
    const storeNames = ['work_orders', 'job_photos', 'monthly_expenses', 'dispatch_sheets', 'settings'];
    const hasReceiptsStore = db.objectStoreNames.contains('week_receipts');
    const hasWorkdaysStore = db.objectStoreNames.contains('daily_workdays');
    if (hasReceiptsStore) storeNames.push('week_receipts');
    if (hasWorkdaysStore) storeNames.push('daily_workdays');

    const tx = db.transaction(storeNames, 'readwrite');
    tx.objectStore('work_orders').clear();
    tx.objectStore('job_photos').clear();
    tx.objectStore('monthly_expenses').clear();
    tx.objectStore('dispatch_sheets').clear();
    tx.objectStore('settings').clear();
    if (hasReceiptsStore) tx.objectStore('week_receipts').clear();
    if (hasWorkdaysStore) tx.objectStore('daily_workdays').clear();

    // Limpiar localStorage completamente (preservando únicamente PIN de seguridad, URL de AuraCore y modo de tema)
    try {
      const preserveKeys = new Set(['XFINITY_APP_PIN_HASH', 'XFINITY_AURA_PIN_HASH', 'theme_mode', 'XFINITY_AURACORE_URL']);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && !preserveKeys.has(k)) {
          localStorage.removeItem(k);
        }
      }
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('xfinity_')) sessionStorage.removeItem(k);
      }
    } catch (_) {}

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  await checkAndSeedInitialData(db);
  return { success: true };
}
