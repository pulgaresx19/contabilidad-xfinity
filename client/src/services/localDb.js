import { initialSeedData } from '../data/seedData';
import { calcOrderRate, normalizeRateCard, DEFAULT_RATE_CARD } from '../utils/rateUtils';

const DB_NAME = 'ContabilidadXfinityDB';
const DB_VERSION = 4;

let dbPromise = null;

export function getDb() {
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
      };

      request.onsuccess = async (event) => {
        const db = event.target.result;
        try {
          if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(() => {});
          }
        } catch (_) {}
        await checkAndSeedInitialData(db);
        resolve(db);
      };

      request.onerror = (event) => {
        console.error('IndexedDB open error:', event.target.error);
        reject(event.target.error);
      };
    });
  }
  return dbPromise;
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

      const ordersReq = ordersStore.getAll();
      const photosReq = photosStore.getAll();

      tx.oncomplete = () => {
        const allPhotos = photosReq.result || [];
        const photosByOrder = {};
        allPhotos.forEach((p) => {
          if (!photosByOrder[p.work_order_id]) photosByOrder[p.work_order_id] = [];
          photosByOrder[p.work_order_id].push(p);
        });

        let orders = (ordersReq.result || []).map((o) => {
          const photos = photosByOrder[o.id] || [];
          return {
            ...o,
            photos,
            photos_count: photos.length,
            work_photos_count: photos.filter((p) => p.category !== 'Constancia No Realizado').length,
            cancel_photos_count: photos.filter((p) => p.category === 'Constancia No Realizado').length
          };
        });

        // Filter: Date
        if (filters.date) {
          const targetNorm = normalizeDateStr(filters.date);
          orders = orders.filter((o) => normalizeDateStr(o.work_date) === targetNorm);
        }

        // Filter: Cable Type
        if (filters.cable_type) {
          orders = orders.filter((o) => o.cable_type === filters.cable_type);
        }

        // Filter: Status
        if (filters.status && filters.status !== 'Todos') {
          orders = orders.filter((o) => o.status === filters.status);
        }

        // Filter: Payment Status
        if (filters.payment_status) {
          orders = orders.filter((o) => o.payment_status === filters.payment_status);
        }

        // Filter: Search
        if (filters.search) {
          const s = filters.search.toLowerCase().trim();
          orders = orders.filter(
            (o) =>
              (o.job_id && o.job_id.toLowerCase().includes(s)) ||
              (o.address && o.address.toLowerCase().includes(s)) ||
              (o.city && o.city.toLowerCase().includes(s)) ||
              (o.phone && o.phone.toLowerCase().includes(s)) ||
              (o.cable_type && o.cable_type.toLowerCase().includes(s))
          );
        }

        // Sort: work_date DESC, (CASE WHEN route_order > 0 THEN route_order ELSE 9999) ASC, id ASC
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
    const orderReq = tx.objectStore('work_orders').get(Number(id));
    const photosReq = tx.objectStore('job_photos').getAll();

    tx.oncomplete = () => {
      const order = orderReq.result;
      if (!order) return resolve(null);

      const photos = (photosReq.result || []).filter((p) => Number(p.work_order_id) === Number(id));
      photos.sort((a, b) => (a.id || 0) - (b.id || 0));

      resolve({
        ...order,
        photos,
        photos_count: photos.length,
        work_photos_count: photos.filter((p) => p.category !== 'Constancia No Realizado').length,
        cancel_photos_count: photos.filter((p) => p.category === 'Constancia No Realizado').length
      });
    };
    tx.onerror = () => reject(tx.error);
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
  if (data.rate_calculated === undefined) {
    merged.rate_calculated = calculateOrderRate(merged, settings);
  } else {
    merged.rate_calculated = parseFloat(data.rate_calculated) || 0;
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
      const updated = await getOrderById(id);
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

    if (!isNaN(Number(id))) {
      ordersStore.delete(Number(id));
    }

    const ordersReq = ordersStore.getAll();
    ordersReq.onsuccess = () => {
      const allOrders = ordersReq.result || [];
      const match = allOrders.find((o) => String(o.id) === String(id) || String(o.job_id) === String(id));
      if (match && match.id) {
        ordersStore.delete(match.id);
      }
    };

    const photosReq = photosStore.getAll();
    photosReq.onsuccess = () => {
      (photosReq.result || []).forEach((p) => {
        if (Number(p.work_order_id) === Number(id) || String(p.work_order_id) === String(id)) {
          photosStore.delete(p.id);
        }
      });
    };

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

    const getReq = ordersStore.get(Number(id));
    getReq.onsuccess = () => {
      const order = getReq.result;
      if (order) {
        order.status = 'Pendiente';
        order.cancel_reason = '';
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

    const photosReq = photosStore.getAll();
    photosReq.onsuccess = () => {
      (photosReq.result || []).forEach((p) => {
        if (Number(p.work_order_id) === Number(id)) {
          photosStore.delete(p.id);
        }
      });
    };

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
export async function addOrderPhoto(orderId, photoRecord) {
  const db = await getDb();
  const newPhoto = {
    work_order_id: Number(orderId),
    filename: photoRecord.filename || `job-${Date.now()}-${Math.round(Math.random() * 1e6)}.jpg`,
    original_name: photoRecord.original_name || 'photo.jpg',
    category: photoRecord.category || 'General',
    photo_data: photoRecord.photo_data || photoRecord.dataUrl || null,
    created_at: new Date().toISOString()
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction('job_photos', 'readwrite');
    const store = tx.objectStore('job_photos');
    const req = store.add(newPhoto);

    req.onsuccess = () => {
      newPhoto.id = req.result;
      resolve(newPhoto);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deletePhoto(photoId) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('job_photos', 'readwrite');
    const store = tx.objectStore('job_photos');
    const req = store.delete(Number(photoId));

    req.onsuccess = () => resolve({ success: true });
    req.onerror = () => reject(req.error);
  });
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

      const settlementEarnings = Number(auditData?.reported_total ?? auditData?.totalPay ?? 0);

      weeksMap[weekKey] = {
        key: weekKey,
        displayLabel,
        year: eD.getFullYear() || new Date().getFullYear(),
        startDate,
        endDate,
        totalJobs: 0,
        completedCount: 0,
        pendingJobsCount: 0,
        cancelledCount: 0,
        totalFootage: 0,
        totalEarnings: settlementEarnings,
        pendingEarnings: 0,
        paidEarnings: settlementEarnings,
        rg6Count: 0,
        rg11Count: 0,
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
      let effectiveEarnings = w.totalEarnings;
      let effectivePaid = w.paidEarnings;

      if (isPaid && reportedPay > 0) {
        effectivePaid = reportedPay;
        effectiveEarnings = Math.max(w.totalEarnings, reportedPay);
      }

      return {
        ...w,
        totalEarnings: effectiveEarnings,
        paidEarnings: effectivePaid,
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

  // Global KPIs
  let totalAllEarnings = 0;
  let totalPending = 0;
  let totalPaid = 0;
  let totalFeetAll = 0;
  let totalCompletedCount = 0;

  for (const o of allOrders) {
    if (o.status === 'Completado') {
      totalCompletedCount++;
      totalFeetAll += o.drop_footage || 0;
      const val = o.rate_calculated || 0;
      totalAllEarnings += val;
      if (o.payment_status === 'Cobrado') {
        totalPaid += val;
      } else {
        totalPending += val;
      }
    }
  }

  return {
    cutoffDay: cutoffSetting,
    weeks,
    summary: {
      totalAllEarnings,
      totalPending,
      totalPaid,
      totalFeetAll,
      totalOrdersCount: allOrders.length,
      totalCompletedCount,
      cutoffDay: cutoffSetting
    }
  };
}

export async function updateWeekStatus(weekKey, paymentStatus, receiptPhoto = undefined, receiptFilename = undefined, auditSummary = undefined) {
  const db = await getDb();
  const summary = await getWeeklySummary();
  const targetWeek = summary.weeks.find((w) => w.key === weekKey);

  // 1. Siempre guardar o actualizar el comprobante en IndexedDB y localStorage como garantía
  const auditString = auditSummary ? (typeof auditSummary === 'string' ? auditSummary : JSON.stringify(auditSummary)) : null;
  if (receiptPhoto) {
    if (db.objectStoreNames.contains('week_receipts')) {
      try {
        const rTx = db.transaction('week_receipts', 'readwrite');
        rTx.objectStore('week_receipts').put({
          week_key: weekKey,
          receipt_photo: receiptPhoto,
          receipt_filename: receiptFilename || null,
          audit_summary: auditString,
          updated_at: new Date().toISOString()
        });
      } catch (e) {
        console.warn('Error guardando en week_receipts:', e);
      }
    }
    if (typeof window !== 'undefined') {
      try {
        // Preservar cuota de localStorage: solo almacenar si es menor a 500KB
        if (typeof receiptPhoto === 'string' && receiptPhoto.length < 500000) {
          localStorage.setItem('receipt_' + weekKey, receiptPhoto);
        }
        if (receiptFilename) localStorage.setItem('receipt_fn_' + weekKey, receiptFilename);
        if (auditString) localStorage.setItem('receipt_audit_' + weekKey, auditString);
      } catch (lsErr) {
        console.warn('localStorage error:', lsErr);
      }
    }
  } else if (receiptPhoto === null || receiptPhoto === '') {
    if (db.objectStoreNames.contains('week_receipts')) {
      try {
        const rTx = db.transaction('week_receipts', 'readwrite');
        rTx.objectStore('week_receipts').delete(weekKey);
      } catch (e) {}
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

export async function saveWeekReceipt(weekKey, receiptData) {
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

  if (typeof window !== 'undefined' && photo) {
    try {
      if (typeof photo === 'string' && photo.length < 500000) {
        localStorage.setItem('receipt_' + weekKey, photo);
      }
      if (filename) localStorage.setItem('receipt_fn_' + weekKey, filename);
      if (auditStr) localStorage.setItem('receipt_audit_' + weekKey, auditStr);
    } catch (_) {}
  }

  if (!db.objectStoreNames.contains('week_receipts')) return { success: true };
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('week_receipts', 'readwrite');
      const store = tx.objectStore('week_receipts');
      store.put({
        week_key: weekKey,
        receipt_photo: photo,
        receipt_filename: filename,
        audit_summary: auditStr,
        updated_at: new Date().toISOString()
      });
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

  // Fetch expenses for this month
  const expenses = await getExpenses(selectedMonth);
  let totalExpenses = 0;
  const expensesByCategory = {};
  for (const exp of expenses) {
    const amt = parseFloat(exp.amount) || 0;
    totalExpenses += amt;
    expensesByCategory[exp.category] = (expensesByCategory[exp.category] || 0) + amt;
  }

  const netPaidBalance = totalMonthPaid - totalExpenses;
  const netProjectedBalance = totalMonthEarnings - totalExpenses;
  const marginPercent = totalMonthPaid > 0 ? Math.round((netPaidBalance / totalMonthPaid) * 100) : 0;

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
    else if (e.expense_date) monthsSet.add(e.expense_date.substring(0, 7));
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
    netPaidBalance: Math.round(netPaidBalance * 100) / 100,
    netProjectedBalance: Math.round(netProjectedBalance * 100) / 100,
    marginPercent
  };

  return {
    targetMonth: selectedMonth,
    selectedMonth,
    availableMonths,
    weeks: monthWeeks,
    expenses,
    expensesByCategory,
    totals,
    kpis: {
      totalBilled: totals.totalEarnings,
      totalPaid: totals.totalPaid,
      totalPending: totals.totalPending,
      totalJobs: totals.totalJobs,
      completedJobs: totals.totalJobs,
      totalFootage: totals.totalFootage,
      totalExpenses: totals.totalExpenses,
      netEarnings: totals.netPaidBalance,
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
          const mKey = e.month_key || (e.expense_date ? e.expense_date.substring(0, 7) : '');
          return mKey === monthKey;
        });
      }
      list.sort((a, b) => {
        if (b.expense_date !== a.expense_date) return b.expense_date.localeCompare(a.expense_date);
        return (b.id || 0) - (a.id || 0);
      });
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function createExpense(data) {
  const db = await getDb();
  const expDate = data.expense_date || getLocalTodayStr();
  const newExp = {
    month_key: data.month_key || expDate.substring(0, 7),
    expense_date: expDate,
    category: data.category || 'Combustible',
    expense_type: data.expense_type || 'business',
    description: data.description || '',
    amount: parseFloat(data.amount) || 0,
    receipt_photo: data.receipt_photo || null,
    receipt_data: data.receipt_data || null,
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
    sheet_date: data.sheet_date || new Date().toISOString().split('T')[0],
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

export async function deleteDispatchSheet(id) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dispatch_sheets', 'readwrite');
    const store = tx.objectStore('dispatch_sheets');
    const req = store.delete(Number(id));

    req.onsuccess = () => resolve({ success: true });
    req.onerror = () => reject(req.error);
  });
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
    const o = {
      ...raw,
      job_id: cleanJobId || `SIN-ID-${Date.now()}-${i + 1}`,
      work_date: normalizeDateStr(raw.work_date) || getLocalTodayStr(),
      status: raw.status || 'Pendiente',
      payment_status: raw.payment_status || 'Pendiente'
    };
    try {
      const existing = await getOrderByJobId(o.job_id);
      if (existing) {
        // Preserve already completed, cancelled, or paid orders on accidental re-scans
        const isLockedState =
          existing.status === 'Completado' ||
          existing.status === 'No Realizado' ||
          existing.payment_status === 'Cobrado';
        const mergedInput = isLockedState
          ? {
              ...o,
              is_priority: o.is_priority !== undefined ? (o.is_priority ? 1 : 0) : (existing.is_priority ? 1 : 0),
              status: existing.status,
              payment_status: existing.payment_status,
              manual_adjustment: existing.manual_adjustment,
              adjustment_reason: existing.adjustment_reason,
              cancel_reason: existing.cancel_reason,
              route_order: existing.route_order
            }
          : {
              ...o,
              is_priority: o.is_priority !== undefined ? (o.is_priority ? 1 : 0) : (existing.is_priority ? 1 : 0),
              manual_adjustment: existing.manual_adjustment || o.manual_adjustment || 0,
              adjustment_reason: existing.adjustment_reason || o.adjustment_reason || '',
              route_order: existing.route_order || o.route_order || 0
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
    const tx = db.transaction(storeNames, 'readonly');

    const ordersReq = tx.objectStore('work_orders').getAll();
    const photosReq = tx.objectStore('job_photos').getAll();
    const expReq = tx.objectStore('monthly_expenses').getAll();
    const sheetsReq = tx.objectStore('dispatch_sheets').getAll();
    const settingsReq = tx.objectStore('settings').getAll();
    const receiptsReq = db.objectStoreNames.contains('week_receipts')
      ? tx.objectStore('week_receipts').getAll()
      : { result: [] };

    tx.oncomplete = () => {
      // Recolectar jornadas (daily_workdays) y destinos frecuentes desde localStorage
      const workdays = [];
      let frequent_destinations = null;
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('xfinity_workday_')) {
            const raw = localStorage.getItem(k);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed && parsed.date) workdays.push(parsed);
            }
          }
        }
        const rawFreq = localStorage.getItem('xfinity_saved_frequent_destinations_v1');
        if (rawFreq) frequent_destinations = JSON.parse(rawFreq);
      } catch (_) {}

      const backup = {
        version: 2,
        exported_at: new Date().toISOString(),
        settings: settingsReq.result || [],
        orders: ordersReq.result || [],
        photos: photosReq.result || [],
        expenses: expReq.result || [],
        sheets: sheetsReq.result || [],
        week_receipts: receiptsReq.result || [],
        workdays,
        frequent_destinations
      };
      resolve(JSON.stringify(backup, null, 2));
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
    if (hasReceiptsStore) storeNames.push('week_receipts');

    const tx = db.transaction(storeNames, 'readwrite');

    const ordersStore = tx.objectStore('work_orders');
    const photosStore = tx.objectStore('job_photos');
    const expStore = tx.objectStore('monthly_expenses');
    const sheetsStore = tx.objectStore('dispatch_sheets');
    const settingsStore = tx.objectStore('settings');
    const receiptsStore = hasReceiptsStore ? tx.objectStore('week_receipts') : null;

    // Clear existing stores
    ordersStore.clear();
    photosStore.clear();
    expStore.clear();
    sheetsStore.clear();
    settingsStore.clear();
    if (receiptsStore) receiptsStore.clear();

    // Restore Settings
    if (Array.isArray(data.settings)) {
      data.settings.forEach((s) => settingsStore.put(s));
    }

    // Restore Orders
    if (Array.isArray(data.orders)) {
      data.orders.forEach((o) => {
        delete o.photos;
        ordersStore.put(o);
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

    // Restore Daily Workdays & Frequent Destinations in localStorage
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith('xfinity_workday_')) {
          localStorage.removeItem(k);
        }
      }
      if (Array.isArray(data.workdays)) {
        data.workdays.forEach((w) => {
          if (w && w.date) {
            localStorage.setItem(`xfinity_workday_${w.date}`, JSON.stringify(w));
          }
        });
      }
      if (Array.isArray(data.frequent_destinations) && data.frequent_destinations.length > 0) {
        localStorage.setItem('xfinity_saved_frequent_destinations_v1', JSON.stringify(data.frequent_destinations));
      }
    } catch (_) {}

    tx.oncomplete = () => resolve({ success: true, count: data.orders?.length || 0 });
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllData() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const storeNames = ['work_orders', 'job_photos', 'monthly_expenses', 'dispatch_sheets', 'settings'];
    const hasReceiptsStore = db.objectStoreNames.contains('week_receipts');
    if (hasReceiptsStore) storeNames.push('week_receipts');

    const tx = db.transaction(storeNames, 'readwrite');
    tx.objectStore('work_orders').clear();
    tx.objectStore('job_photos').clear();
    tx.objectStore('monthly_expenses').clear();
    tx.objectStore('dispatch_sheets').clear();
    tx.objectStore('settings').clear();
    if (hasReceiptsStore) tx.objectStore('week_receipts').clear();

    // Limpiar localStorage completamente (preservando únicamente PIN de seguridad y modo de tema)
    try {
      const preserveKeys = new Set(['XFINITY_APP_PIN_HASH', 'XFINITY_AURA_PIN_HASH', 'theme_mode']);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && !preserveKeys.has(k)) {
          localStorage.removeItem(k);
        }
      }
    } catch (_) {}

    tx.oncomplete = () => resolve({ success: true });
    tx.onerror = () => reject(tx.error);
  });
}
