const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbPath = path.join(__dirname, 'contabilidad.db');
const db = new Database(dbPath);

// Enable WAL mode & foreign key enforcement explicitly
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// Tarifario oficial y motor de cálculo de tasas según Empire Cable / Comcast Xfinity
const DEFAULT_RATE_CARD = {
  B003: {
    code: 'B003',
    name: "Drop Bury In Conduit up to 300' (Sidewalk and Drive Included)",
    price: 100.00,
    category: 'base',
    unit: 'orden'
  },
  '873': {
    code: '873',
    name: 'Drop Bury Direct Bury Coax or Fiber (Entierro directo sin conduit)',
    price: 45.00,
    category: 'base',
    unit: 'orden'
  },
  D20: {
    code: 'D20',
    name: 'Extra Driveways up to two (Bono cruce adicional de entrada)',
    price: 30.00,
    category: 'extra',
    unit: 'cruce'
  },
  B002: {
    code: 'B002',
    name: 'Road Bore Conduit (Perforación bajo carretera)',
    price: 2.50,
    unit: 'pie',
    category: 'extra'
  },
  B005: {
    code: 'B005',
    name: 'Asphalt Cut 50ft max (Corte en asfalto)',
    price: 10.00,
    category: 'corte',
    unit: 'corte'
  },
  B006: {
    code: 'B006',
    name: 'Concrete Cut 50ft max (Corte en concreto)',
    price: 11.00,
    category: 'corte',
    unit: 'corte'
  },
  tiers: [
    { code: 'B003',   minFt: 0,    maxFt: 300,  price: 100.00, label: "Hasta 300' (Base)", fullDesc: "Drop Bury In Conduit up to 300' (Sidewalk and Drive Included)" },
    { code: 'B003.1', minFt: 301,  maxFt: 400,  price: 125.00, label: "301' – 400' (+$25)", fullDesc: "601-874 EPON FIBER Drop Bury with Conduit (301' – 400')" },
    { code: 'B003.2', minFt: 401,  maxFt: 500,  price: 150.00, label: "401' – 500' (+$25)", fullDesc: "601-875 EPON FIBER Drop Bury with Conduit (401' – 500')" },
    { code: 'B003.3', minFt: 501,  maxFt: 600,  price: 180.00, label: "501' – 600' (+$30)", fullDesc: "601-876 EPON FIBER Drop Bury with Conduit (501' – 600')" },
    { code: 'B003.4', minFt: 601,  maxFt: 700,  price: 220.00, label: "601' – 700' (+$40)", fullDesc: "601-877 EPON FIBER Drop Bury with Conduit (601' – 700')" },
    { code: 'B003.5', minFt: 701,  maxFt: 800,  price: 250.00, label: "701' – 800' (+$30)", fullDesc: "601-878 EPON FIBER Drop Bury with Conduit (701' – 800')" },
    { code: 'B003.6', minFt: 801,  maxFt: 900,  price: 280.00, label: "801' – 900' (+$30)", fullDesc: "601-879 EPON FIBER Drop Bury with Conduit (801' – 900')" },
    { code: 'B003.7', minFt: 901,  maxFt: 1000, price: 310.00, label: "901' – 1000' (+$30)", fullDesc: "601-D10 EPON FIBER Drop Bury with Conduit (901' – 1000')" },
    { code: 'B003.8', minFt: 1001, maxFt: 1100, price: 340.00, label: "1001' – 1100' (+$30)", fullDesc: "601-D15 EPON FIBER Drop Bury with Conduit (1001' – 1100')" },
    { code: 'B003.9', minFt: 1101, maxFt: 1200, price: 400.00, label: "1101' – 1200' (+$60)", fullDesc: "601-D20 EPON FIBER Drop Bury with Conduit (1101' – 1200')" }
  ]
};

function normalizeRateCard(input) {
  if (!input) return DEFAULT_RATE_CARD;
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === 'object' && parsed.B003 && parsed.D20) return parsed;
    } catch (e) {
      return DEFAULT_RATE_CARD;
    }
  }
  if (input && typeof input === 'object' && input.B003 && input.D20) return input;
  return DEFAULT_RATE_CARD;
}

function parsePriceOrDefault(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = parseFloat(val);
  return isNaN(n) ? fallback : n;
}

function calcOrderRate(order = {}, rateCard = DEFAULT_RATE_CARD) {
  const card = normalizeRateCard(rateCard);
  const footage = Math.max(0, parseFloat(order.drop_footage ?? order.footage ?? 0) || 0);
  const bore = String(order.bore_type ?? order.bore ?? '').toUpperCase();
  const isDirectBury = Boolean(order.is_direct_bury || order.isDirectBury);
  const matchedCodes = [];
  const basePrice = parsePriceOrDefault(card.B003?.price, 100.00);
  let footageExtra = 0;

  if (isDirectBury) {
    const directPrice = parsePriceOrDefault(card['873']?.price, 45.00);
    matchedCodes.push({
      code: '873',
      price: directPrice,
      label: 'Drop Direct Bury (Entierro directo sin conduit)'
    });
  } else {
    // 1. Primera línea: Trabajo Base en Conduit (B003)
    matchedCodes.push({
      code: 'B003',
      price: basePrice,
      label: "Drop Bury en Conduit (Base hasta 300')"
    });

    // 2. Si excede los 300 pies: se desglosa el código de tramo de metraje extra correspondiente
    // Usamos Math.ceil para evitar huecos decimales (ej. 300.5 ft entra en 301' – 400')
    if (footage > 300) {
      const tiers = Array.isArray(card.tiers) && card.tiers.length > 0 ? card.tiers : DEFAULT_RATE_CARD.tiers;
      const effectiveFootage = Math.ceil(footage);
      let matchedTier = null;
      for (const t of tiers) {
        if (effectiveFootage >= t.minFt && effectiveFootage <= t.maxFt) {
          matchedTier = t;
          break;
        }
      }

      if (!matchedTier) {
        const lastTier = tiers[tiers.length - 1];
        const lastMaxFt = Number(lastTier?.maxFt) || 1200;
        if (footage > lastMaxFt) {
          const extraHundreds = Math.ceil((footage - lastMaxFt) / 100);
          const fullTierPrice = parsePriceOrDefault(lastTier?.price, 400.00) + extraHundreds * 30;
          footageExtra = Math.max(0, fullTierPrice - basePrice);
          matchedCodes.push({
            code: lastTier?.code || 'B003.9',
            price: footageExtra,
            label: `Metraje Extra (>${lastMaxFt}')`
          });
        }
      } else if (matchedTier.code !== 'B003') {
        const fullTierPrice = parsePriceOrDefault(matchedTier.price, basePrice);
        footageExtra = Math.max(0, fullTierPrice - basePrice);
        matchedCodes.push({
          code: matchedTier.code,
          price: footageExtra,
          label: `Metraje Extra (${matchedTier.label || `${matchedTier.minFt}' – ${matchedTier.maxFt}'`})`
        });
      }
    }
  }

  // Extra Driveway Bore (D20) — respetar DW:0 sin cobrar bono erróneo
  if (/\bDW\b|DW[:\s]*\d+/i.test(bore)) {
    const dwMatch = bore.match(/DW[:\s]*(\d+)/i);
    const dwQty = dwMatch ? parseInt(dwMatch[1], 10) : 1;
    if (dwQty > 0) {
      const dwUnitPrice = parsePriceOrDefault(card.D20?.price, 30.00);
      const dwPrice = dwUnitPrice * dwQty;
      matchedCodes.push({
        code: 'D20',
        price: dwPrice,
        label: dwQty > 1 ? `Extra Driveways x${dwQty} (Cruces de entrada vehicular)` : 'Extra Driveways (Cruce de entrada vehicular)'
      });
    }
  }

  // Road Bore (B002) - Solo si el usuario especificó manualmente metraje de perforación bajo calle (inicialmente 0)
  const rdFt = Math.max(0, parseFloat(order.road_bore_ft) || 0);
  if (rdFt > 0) {
    const rdUnitPrice = parsePriceOrDefault(card.B002?.price, 2.50);
    const rdTotal = rdFt * rdUnitPrice;
    matchedCodes.push({
      code: 'B002',
      price: rdTotal,
      label: `Road Bore (${rdFt} ft @ $${rdUnitPrice}/ft)`
    });
  }

  const total = matchedCodes.reduce((sum, c) => sum + c.price, 0);
  const breakdown = matchedCodes.map(c => `${c.code} ($${c.price.toFixed(2)})`).join(' + ');

  return {
    total: parseFloat(total.toFixed(2)),
    baseAmount: isDirectBury ? parsePriceOrDefault(card['873']?.price, 45) : parseFloat((basePrice + footageExtra).toFixed(2)),
    footageExtra: parseFloat(footageExtra.toFixed(2)),
    matchedCodes,
    breakdown
  };
}

// Ensure tables exist
function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work_date TEXT NOT NULL,
      tech_id TEXT NOT NULL,
      job_id TEXT NOT NULL UNIQUE,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      zip_code TEXT,
      phone TEXT,
      call_first INTEGER DEFAULT 0,
      drop_footage REAL DEFAULT 0,
      cable_type TEXT DEFAULT 'RG-6',
      bore_type TEXT DEFAULT 'N',
      is_temp INTEGER DEFAULT 0,
      obstacles TEXT DEFAULT 'N',
      premise_access TEXT DEFAULT 'N',
      neighbor_notice TEXT DEFAULT 'N',
      raw_notes TEXT,
      rate_calculated REAL DEFAULT 0,
      manual_adjustment REAL DEFAULT 0,
      adjustment_reason TEXT DEFAULT '',
      cancel_reason TEXT DEFAULT '',
      status TEXT DEFAULT 'Pendiente',
      payment_status TEXT DEFAULT 'Pendiente',
      whatsapp_shared INTEGER DEFAULT 0,
      whatsapp_shared_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS job_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work_order_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      original_name TEXT,
      category TEXT DEFAULT 'General',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (work_order_id) REFERENCES work_orders(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS dispatch_sheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_date TEXT NOT NULL,
      filename TEXT NOT NULL,
      original_name TEXT,
      extracted_text TEXT,
      orders_count INTEGER DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS monthly_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_key TEXT NOT NULL,
      expense_date TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Combustible',
      description TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      receipt_photo TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS week_receipts (
      week_key TEXT PRIMARY KEY,
      receipt_photo TEXT,
      receipt_filename TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS daily_workdays (
      date TEXT PRIMARY KEY,
      start_time TEXT,
      end_time TEXT,
      start_latitude REAL,
      start_longitude REAL,
      start_address TEXT,
      end_latitude REAL,
      end_longitude REAL,
      end_address TEXT,
      drive_miles REAL DEFAULT 0,
      return_miles REAL DEFAULT 0,
      extra_miles REAL DEFAULT 0,
      extra_trips TEXT DEFAULT '[]',
      total_miles REAL DEFAULT 0,
      total_minutes REAL DEFAULT 0,
      status TEXT DEFAULT 'in_progress',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS workday_legs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work_date TEXT NOT NULL,
      seq INTEGER DEFAULT 1,
      leg_type TEXT NOT NULL DEFAULT 'route',
      from_label TEXT,
      to_label TEXT,
      from_lat REAL,
      from_lng REAL,
      to_lat REAL,
      to_lng REAL,
      order_id INTEGER,
      miles REAL DEFAULT 0,
      minutes INTEGER DEFAULT 0,
      estimated INTEGER DEFAULT 0,
      reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_monthly_expenses_month ON monthly_expenses(month_key);
    CREATE INDEX IF NOT EXISTS idx_workday_legs_date ON workday_legs(work_date);

  `);

  // Ensure extra columns exist
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN is_priority INTEGER DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN cancel_reason TEXT");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN manual_adjustment REAL DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN adjustment_reason TEXT DEFAULT ''");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN whatsapp_shared INTEGER DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN whatsapp_shared_at TEXT");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN latitude REAL");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN longitude REAL");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN route_order INTEGER DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN road_bore_ft REAL DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE work_orders ADD COLUMN is_direct_bury INTEGER DEFAULT 0");
  } catch (e) {}
  try {
    // NULL = sin respuesta (históricos); 1 = llegó al lugar (suma millas IRS); 0 = nunca fue
    db.exec("ALTER TABLE work_orders ADD COLUMN visited_site INTEGER");
  } catch (e) {}
  try {
    // Hora exacta (ISO) en que el trabajo pasó a Completado / No Realizado: orden real de paradas para millas IRS
    db.exec("ALTER TABLE work_orders ADD COLUMN completed_at TEXT");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE dispatch_sheets ADD COLUMN photo_data TEXT");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE week_receipts ADD COLUMN audit_summary TEXT");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE monthly_expenses ADD COLUMN expense_type TEXT DEFAULT 'business'");
  } catch (e) {}

  // Cache for geocoding coordinates so we never re-request the same address
  db.exec(`
    CREATE TABLE IF NOT EXISTS reverse_geocache (
      coord_key TEXT PRIMARY KEY,
      result_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS geocache (
      address_key TEXT PRIMARY KEY,
      lat REAL,
      lng REAL,
      display_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  try {
    db.exec("ALTER TABLE daily_workdays ADD COLUMN extra_miles REAL DEFAULT 0");
  } catch (e) {}
  try {
    db.exec("ALTER TABLE daily_workdays ADD COLUMN extra_trips TEXT DEFAULT '[]'");
  } catch (e) {}

  // Performance indexes for frequent queries
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_work_orders_date ON work_orders(work_date);
    CREATE INDEX IF NOT EXISTS idx_work_orders_status ON work_orders(status);
    CREATE INDEX IF NOT EXISTS idx_job_photos_order ON job_photos(work_order_id);
    CREATE INDEX IF NOT EXISTS idx_dispatch_sheets_date ON dispatch_sheets(sheet_date);
  `);

  // Default settings if not already set
  const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const insertSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  
  if (!getSetting.get('tech_default')) {
    insertSetting.run('tech_default', 'Javier (P0G1)');
  }
  if (!getSetting.get('base_rate')) {
    insertSetting.run('base_rate', '100.00'); // Base pay: $100 por trabajo
  }
  if (!getSetting.get('bore_dw_bonus')) {
    insertSetting.run('bore_dw_bonus', '30.00'); // Driveway bore: $30
  }
  if (!getSetting.get('cutoff_day')) {
    insertSetting.run('cutoff_day', '0'); // 0 = Domingo (Lunes a Domingo por defecto)
  }
  if (!getSetting.get('footage_base')) {
    insertSetting.run('footage_base', '300'); // Metraje base sin cargo extra: 300 ft
  }
  if (!getSetting.get('footage_extra_rate')) {
    insertSetting.run('footage_extra_rate', '25.00'); // +$25 por cada 100 ft extra
  }
  if (!getSetting.get('rate_card')) {
    insertSetting.run('rate_card', JSON.stringify(DEFAULT_RATE_CARD));
  }
  // Clean up obsolete settings
  try {
    db.exec("DELETE FROM settings WHERE key IN ('holdback_weeks', 'rg11_bonus', 'bore_sw_bonus', 'rate_per_foot')");
  } catch (e) {}

  // Check if we should seed with the sample orders from user's dispatch sheet
  const count = db.prepare('SELECT COUNT(*) as count FROM work_orders').get().count;
  if (count === 0) {
    seedInitialData();
  }
}

// Extract and normalize all bore types and quantities (SW, DW, RD) from text
function extractBoreType(str) {
  if (!str) return 'N';
  const s = String(str).toUpperCase().trim();
  if (s === 'N' || s === 'NONE' || s === 'NO' || s.startsWith('N,') || s.startsWith('N/')) return 'N';

  const parts = [];

  // 1. Sidewalk / Acera (SW o SV)
  const swMatch = s.match(/\b(?:SW|SV)[:\s]*(\d+)/i);
  if (swMatch) {
    const qty = parseInt(swMatch[1], 10) || 1;
    parts.push(qty > 1 ? `SW:${qty}` : 'SW:1');
  } else if (/\b(?:SW|SV)\b/i.test(s)) {
    parts.push('SW:1');
  }

  // 2. Driveway / Entrada vehicular (DW o DV)
  const dwMatch = s.match(/\b(?:DW|DV|DOW)[:\s]*(\d+)/i);
  if (dwMatch) {
    const qty = parseInt(dwMatch[1], 10) || 1;
    parts.push(qty > 1 ? `DW:${qty}` : 'DW:1');
  } else if (/\b(?:DW|DV|DOW)\b/i.test(s) || /DRIVEWAY/i.test(s)) {
    parts.push('DW:1');
  }

  // 3. Road Bore / Calle (RD)
  const rdMatch = s.match(/\bRD[:\s]*(\d+)/i);
  if (rdMatch) {
    const qty = parseInt(rdMatch[1], 10) || 1;
    parts.push(qty > 1 ? `RD:${qty}` : 'RD:1');
  } else if (/\bRD\b/i.test(s) || /ROAD/i.test(s)) {
    parts.push('RD:1');
  }

  return parts.length > 0 ? parts.join(',') : 'N';
}

// Clean raw notes utility to prevent duplicating telephone, footage, cable, bore in remarks
function cleanRawNotes(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const text = rawText.trim();
  if (!text) return '';

  const remarkMatch = text.match(/\bREMARKS?[:\s-]+(.*)$/i);
  if (remarkMatch && remarkMatch[1].trim()) {
    let afterRemark = remarkMatch[1].trim();
    afterRemark = afterRemark.replace(/^[\s/|,;:-]+|[\s/|,;:-]+$/g, '').trim();
    if (afterRemark && !/^(?:N|NO|NONE|NULL)$/i.test(afterRemark)) return afterRemark;
  }

  let cleaned = text
    .replace(/\bCALLFIRST\b/gi, ' ')
    .replace(/(?:P#?|TEL|PHONE|CELL)[:\s]*[0-9\s().-]{7,15}/gi, ' ')
    .replace(/(?:DR[O0]{1,2}P|DROP)[:\s->.]*[0-9]+(?:[.,]\d+)?(?:\s*FT)?/gi, ' ')
    .replace(/(?:Type|Cable)[:\s]*(?:RG[- ]?(?:6|11|M|II)|EPON)\b/gi, ' ')
    .replace(/\b(?:RG[- ]?(?:6|11)|EPON)\b/gi, ' ')
    .replace(/BORE[:\s]*(?:[A-Z]{2}[:\s]*\d+(?:,\s*[A-Z]{2,3}[:\s]*[A-Z0-9]+)*|N(?:,\s*CND[:\s]*[A-Z0-9]+)?\b)/gi, ' ')
    .replace(/\b(?:DW|SW|DV|SV|RD)[:\s]*\d+(?:,\s*(?:DW|SW|DV|SV|RD)[:\s]*\d+)*\b/gi, ' ')
    .replace(/\bCND[:\s]*[A-Z0-9]+\b/gi, ' ')
    .replace(/\bTEMP[:\s]*[YN]\b/gi, ' ')
    .replace(/Obstacl(?:es|ias)?[:\s]*[A-Za-z0-9, ]*(?=\/|$|\b(?:Premise|NBR|NB|REMARKS?)\b)/gi, ' ')
    .replace(/Premise\s*(?:ACS)?[:\s]*[A-Za-z0-9, ]*(?=\/|$|\b(?:NBR|NB|REMARKS?)\b)/gi, ' ')
    .replace(/\b(?:NBR|NB)[:\s]*[A-Za-z0-9]+\b/gi, ' ')
    .replace(/\bNB\b/gi, ' ')
    .replace(/\bREMARKS?[:\s-]*/gi, ' ')
    .replace(/[/|~_\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = cleaned.replace(/^[\s/|,;:-]+|[\s/|,;:-]+$/g, '').trim();
  if (!cleaned || /^(?:N|NO|NONE|NULL)$/i.test(cleaned)) return '';
  return cleaned;
}

// Smart parser for Xfinity dispatch format lines
function parseDispatchLine(line, defaultDate = null, defaultTech = null) {
  if (!line || typeof line !== 'string') return null;
  const rawLine = line.trim();
  if (rawLine.length < 8) return null;

  // 1. Try Tab-Separated Structure first (e.g. copied directly from Excel / dispatch grid)
  let parts = rawLine.split('\t').map(p => p.trim()).filter(Boolean);
  if (parts.length >= 5 && /^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}/.test(parts[0])) {
    let rawDate = parts[0];
    let work_date = defaultDate;
    const dateMatch = rawDate.match(/^(\d{1,2})[-./](\d{1,2})[-./](20\d{2}|\d{2})$/);
    if (dateMatch) {
      const m = dateMatch[1].padStart(2, '0');
      const d = dateMatch[2].padStart(2, '0');
      const y = dateMatch[3].length === 2 ? '20' + dateMatch[3] : dateMatch[3];
      work_date = `${y}-${m}-${d}`;
    }
    if (!work_date) work_date = defaultDate || new Date().toISOString().split('T')[0];

    const tech_id = parts[1] || defaultTech || 'Javier (P0G1)';
    const job_id = (parts[2] || '').replace(/[^0-9]/g, '');
    const address = (parts[3] || '').replace(/,\s*$/, '').trim();
    const city = (parts[4] || '').toUpperCase().trim();
    const zip_code = parts[5] || '';
    const notes = parts.slice(6).join(' ');

    let call_first = false;
    let phone = '';
    let drop_footage = 100;
    let cable_type = 'RG-6';
    let bore_type = 'N';
    let is_temp = false;
    let obstacles = 'N';
    let premise_access = 'N';
    let neighbor_notice = 'N';

    if (notes) {
      const tokens = notes.split('/');
      for (const token of tokens) {
        const t = token.trim();
        if (!t) continue;
        const up = t.toUpperCase();
        if (up === 'CALLFIRST') {
          call_first = true;
        } else if (/^(?:P#?[:\s]|P#\b|TEL[:\s]|PHONE[:\s]|CELL[:\s])/i.test(t)) {
          const rawP = t.replace(/^(?:P#?[:\s]|P#\b|TEL[:\s]|PHONE[:\s]|CELL[:\s])\s*/i, '').trim();
          const digits = rawP.replace(/\D/g, '');
          phone = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : (digits || rawP);
        } else if (up.startsWith('DROP:')) {
          const numStr = t.substring(5).trim().replace(',', '.');
          const val = parseFloat(numStr);
          if (!isNaN(val) && val > 0) drop_footage = val;
        } else if (up.startsWith('TYPE:')) {
          const typeStr = t.substring(5).trim().toUpperCase();
          if (/EP[O0]N|FIBER|FIBRA|FTTH|OPTIC/i.test(typeStr)) cable_type = 'EPON';
          else if (typeStr.includes('11')) cable_type = 'RG-11';
          else cable_type = 'RG-6';
        } else if (up.startsWith('BORE:')) {
          bore_type = extractBoreType(t.substring(5));
        } else if (up.startsWith('TEMP:')) {
          is_temp = t.substring(5).trim().toUpperCase() === 'Y';
        } else if (up.startsWith('OBSTACLES:')) {
          const obsRaw = t.substring(10).trim().toUpperCase();
          const obsList = [];
          if (/LANDSC|LANS|LANDS|^LA$|^L$/i.test(obsRaw)) obsList.push('LANDSC');
          if (/SPRKLR|SPRKL|SPRKR/i.test(obsRaw)) obsList.push('SPRKL');
          if (/DGFEN|\bDG\b|^DG$/i.test(obsRaw)) obsList.push('DGFEN');
          if (/PRIVLITE|PRIV/i.test(obsRaw)) obsList.push('PRIVLITE');
          obstacles = obsList.length > 0 ? obsList.join(',') : (obsRaw || 'N');
        } else if (up.startsWith('PREMISE ACS:') || up.startsWith('PREMISE:')) {
          const rawPa = t.replace(/^(?:PREMISE\s*ACS|PREMISE)[:\s]*/i, '').trim();
          if (rawPa) {
            const list = rawPa.split(/[,/]/).map(s => s.trim().toUpperCase()).filter(Boolean);
            premise_access = list.length > 0 ? list.join(',') : rawPa;
          } else {
            premise_access = 'N';
          }
        } else if (up.startsWith('NBR:') || up.startsWith('NB:')) {
          neighbor_notice = t.replace(/^(?:NBR|NB)[:\s]*/i, '').trim().toUpperCase();
        } else if (up === 'NB') {
          neighbor_notice = 'N';
        }
      }
    }

    let currentRateCard = DEFAULT_RATE_CARD;
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'rate_card'").get();
      if (row && row.value) currentRateCard = normalizeRateCard(row.value);
    } catch (e) {}

    const rateResult = calcOrderRate({ drop_footage, bore_type, cable_type }, currentRateCard);
    const rate = rateResult.total;

    return {
      work_date,
      tech_id,
      job_id,
      address,
      is_priority: /\[PRIORIDAD\]|PRIORITY|URGENTE|ROJO/i.test(rawLine) ? 1 : 0,
      city,
      zip_code,
      phone,
      call_first: call_first ? 1 : 0,
      drop_footage,
      cable_type,
      bore_type,
      is_temp: is_temp ? 1 : 0,
      obstacles,
      premise_access,
      neighbor_notice,
      raw_notes: cleanRawNotes(notes),
      rate_calculated: rate,
      manual_adjustment: 0,
      adjustment_reason: '',
      status: 'Pendiente',
      payment_status: 'Pendiente',
      cancel_reason: ''
    };
  }

  // 2. Smart Regex-Based Parser (for unstructured, pipe-separated, or OCR text)
  let cleanLine = rawLine
    .replace(/V\/OLF/gi, 'WOLF')
    .replace(/\bVi\s+WOLF\b/gi, 'W WOLF')
    .replace(/\\W\s+/gi, 'W ')
    .replace(/\bWW\s+WOLF\b/gi, 'W WOLF')
    .replace(/MISHAV\/AKA/gi, 'MISHAWAKA')
    .replace(/MISHAVAKA/gi, 'MISHAWAKA')
    .replace(/POR\s+IER/gi, 'PORTER')
    .replace(/VAI\s+PARAISO/gi, 'VALPARAISO')
    .replace(/MERRN\s*IVIIIF|MERRE\s*VAL/gi, 'MERRILLVILLE')
    .replace(/WES\s+VILLD/gi, 'WESTVILLE')
    .replace(/\beORTAGE\b/gi, 'PORTAGE')
    .replace(/\bObslacles\b/gi, 'Obstacles')
    .replace(/(\d)¢/g, '$10')
    .replace(/\bDR[0O]\s+2\s+(?=[0-9¢])/gi, 'DROP: ')
    .replace(/\b(?:0ROP|OROP|DR0P|DROF|DR0|JR0)\b/gi, 'DROP')
    .replace(/0ROP[:\s]/gi, 'DROP ')
    .replace(/\b(?:RNRF|RORF|EORE)\b/gi, 'BORE')
    .replace(/\bDOW[:\s]*[1A]\b/gi, 'DW:1')
    .replace(/\bRG[- ]?(?:I1|TV)\b/gi, 'RG-11');

  // Clean pipes and noise from OCR table cells
  cleanLine = cleanLine.replace(/[|~_\[\]]+/g, ' ');
  // Normalize OCR symbols misread as leading digit for 6-digit job ID:
  cleanLine = cleanLine.replace(/£(\d{5})\b/g, (m, p) => '8' + p);
  cleanLine = cleanLine.replace(/&(\d{5})\b/g, (m, p) => '8' + p);
  cleanLine = cleanLine.replace(/\bB(\d{5})\b/g, (m, p) => '8' + p);
  cleanLine = cleanLine.replace(/\bS(\d{5})\b/g, (m, p) => '5' + p);
  // Split merged 6-digit Job ID and street house number (e.g. 72061223608 -> 720612 23608)
  cleanLine = cleanLine.replace(/\b([5-9]\d{5})[1|]?(\d{1,5})\s+([A-Za-z])/g, '$1 $2 $3');
  // Handle Mype: or Nype: -> Type:
  cleanLine = cleanLine.replace(/([0-9.]+)[A-Za-z]{1,2}ype:/gi, '$1 / Type:');
  // If OCR read table border | before job ID as 1 (e.g. 1833906 121935 -> 833906 21935)
  cleanLine = cleanLine.replace(/\b1([5-9]\d{5})\s+1?(\d{1,5})\s+/g, '$1 $2 ');
  // Fix OCR artifacts like 4A0 -> 40
  cleanLine = cleanLine.replace(/\b4A0\s*/gi, '40 ');
  // Protect tech code like P0G2
  cleanLine = cleanLine.replace(/(\d{1,5})([a-zA-Z])/g, (m, p1, p2) => (m.toUpperCase().includes('P0G') ? m : p1 + ' ' + p2));
  // Separate street types stuck to street names (when followed by period, comma or space)
  cleanLine = cleanLine.replace(/\b([A-Za-z]{3,})(DR|AVE|ST|RD|LN|CT|WAY|CIR|TRL|BLVD|PKWY|TER|LOOP)[.,]/gi, '$1 $2.');
  cleanLine = cleanLine.replace(/\b([A-Za-z]{3,})(TRL|BLVD|CIR|PKWY)\b/gi, '$1 $2');
  // Fix WOLF & MISHAWAKA & HUNTERS
  cleanLine = cleanLine.replace(/\bW\s*OLF\b/gi, 'W WOLF');
  cleanLine = cleanLine.replace(/\bW\s+W\s+WOLF\b/gi, 'W WOLF');
  cleanLine = cleanLine.replace(/\bWW\s*WOLF\b/gi, 'W WOLF');
  cleanLine = cleanLine.replace(/\bWW\s*/gi, 'W ');
  cleanLine = cleanLine.replace(/\bHUN\s+TERS\b/gi, 'HUNTERS');

  // Detect Date
  let workDate = defaultDate;
  const dateMatch = cleanLine.match(/\b(\d{1,2})[-./](\d{1,2})[-./](20\d{2})\b/);
  if (dateMatch) {
    const m = dateMatch[1].padStart(2, '0');
    const d = dateMatch[2].padStart(2, '0');
    const y = dateMatch[3];
    workDate = `${y}-${m}-${d}`;
  }
  if (!workDate) workDate = new Date().toISOString().split('T')[0];

  // Detect Tech ID
  let techId = defaultTech || 'Javier (P0G1)';
  const techMatch = cleanLine.match(/([A-Za-z\s-]+?\([A-Za-z0-9]+\))/i) || cleanLine.match(/(OSDENINY\s*\([^)]+\))/i);
  if (techMatch) techId = techMatch[1].trim();

  // Detect Job ID (6 digits, range 500000 - 999999)
  let jobMatch = cleanLine.match(/\b([5-9]\d{5})\b/);
  if (!jobMatch) {
    const all6 = [...cleanLine.matchAll(/\b(\d{6})\b/g)];
    for (const m of all6) {
      if (!/202[4-7]/.test(m[1])) {
        jobMatch = m;
        break;
      }
    }
  }
  if (!jobMatch) return null;

  const jobId = jobMatch[1];
  const postJobText = cleanLine.substring(cleanLine.indexOf(jobId) + jobId.length).trim();

  // Street Address: search immediately after Job ID
  let address = 'Dirección por verificar';
  const streetTypes = 'AVE|DR|ST|RD|CIR|BLVD|WAY|LN|CT|CV|COVE|LANE|COURT|CIRCLE|BOULEVARD|ROAD|STREET|DRIVE|EDGE|TER|TERRACE|LOOP|TRL|TRAIL|PL|PLACE|RUN|PATH|PKWY|PARKWAY|HWY|HIGHWAY|COUNTY\\s+ROAD(?:\\s+\\d+)?|CR\\s*\\d+';
  const addrRegex = new RegExp(`(\\d{1,5}\\s+[NSEW]\\s+\\d{1,4}\\s+[NSEW]\\b[.,]?|\\d{1,5}\\s+.*?\\b(?:${streetTypes})\\b[.,]?)`, 'i');
  const addrMatch = postJobText.match(addrRegex);
  let textAfterAddr = postJobText;
  if (addrMatch) {
    address = addrMatch[1]
      .replace(/,\s*$/, '')
      .replace(/^[:\s,\[\]()|/]+/, '')
      .replace(/\bWW\s+/i, 'W ')
      .replace(/\bVi\s+/i, 'W ')
      .replace(/\\W\s+/i, 'W ')
      .trim();

    const addrEndIndex = postJobText.indexOf(addrMatch[1]) + addrMatch[1].length;
    textAfterAddr = postJobText.substring(addrEndIndex).replace(/[|\[\]~_]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // City detection: extract directly from OCR text after address (no hardcoded fallback)
  let city = '';
  // 1. Try to extract city from between address and zip code or remarks
  const cityBetweenMatch = textAfterAddr.match(/^([A-Za-z\s]+?)(?:,\s*|\s+)(?:4\d{4}|\d{5}|P#|CALLFIRST|DROP|Type|BORE|$)/i);
  if (cityBetweenMatch && cityBetweenMatch[1].trim().length >= 3) {
    const cand = cityBetweenMatch[1].trim().toUpperCase();
    if (!/\b(INDIANA|ILLINOIS|MICHIGAN|OHIO|USA|IN|IL|MI)\b/i.test(cand)) {
      city = cand;
    }
  }

  // 2. Known city lookup in remaining text
  if (!city) {
    const cityRegex = /\b(ELKHART|GOSHEN|MISHAWAKA|SOUTH\s+BEND|GRANGER|OSCEOLA|NAPPANEE|BRISTOL|MIDDLEBURY|WAKARUSA|PLYMOUTH|WARSAW|MERRILLVILLE|VALPARAISO|CHESTERTON|HOBART|PORTER|WESTVILLE|PORTAGE|CROWN\s+POINT|SCHERERVILLE|DYER|ST\s+JOHN|HIGHLAND|MUNSTER|GRIFFITH|HAMMOND|GARY|EAST\s+CHICAGO|LAKE\s+STATION|LOWELL|CEDAR\s+LAKE|WINFIELD|HEBRON|KOUTS|BURNS\s+HARBOR|LAPORTE|MICHIGAN\s+CITY|SKOKIE|CHICAGO|EVANSTON|NILES|LINCOLNWOOD)\b/i;
    const cityMatch = textAfterAddr.match(cityRegex) || postJobText.match(cityRegex);
    if (cityMatch) city = cityMatch[1].toUpperCase();
  }

  // Zip Code: extract from OCR text, do not force a default
  let zipCode = '';
  const zipMatch = textAfterAddr.match(/\b(\d{5}(?:-\d{4})?)\b/) || postJobText.match(/\b(\d{5}(?:-\d{4})?)\b/);
  if (zipMatch) zipCode = zipMatch[1];

  // Drop Footage
  let dropFootage = 100;
  const dropMatch = postJobText.match(/(?:DR[O0]{1,2}P|DR[0O]|JR[0O]|[0O]R[0O]P|DROP)[:\s->.]*([0-9]+(?:[.,\s]\d+)?)/i);
  if (dropMatch) {
    let clean = dropMatch[1].trim()
      .replace(/¢/g, '0')
      .replace(/^[->\s:.]+/g, '')
      .replace(/,/g, '.');

    if (/\d+\s+\d+/.test(clean)) {
      clean = clean.replace(/\s+/g, '.');
    }

    const parts = clean.split('.');
    if (parts.length > 2) {
      clean = parts[0] + '.' + parts.slice(1).join('');
    }
    const val = parseFloat(clean);
    if (!isNaN(val) && val > 0 && val < 2000) dropFootage = val;
  }

  // Cable Type
  let cableType = 'RG-6';
  if (/EP[O0]N|FIBER|FIBRA|FTTH|OPTIC/i.test(postJobText)) {
    cableType = 'EPON';
  } else if (/RG[- ]?(?:11|M\b|II\b|1[1lI])/i.test(postJobText)) {
    cableType = 'RG-11';
  }

  // Bore Type: aislar el segmento de BORE antes de la siguiente diagonal o token
  let boreType = 'N';
  const boreSegmentMatch = postJobText.match(/\bBORE[:\s]*([^/]+?)(?=\s*\/|\s*(?:TEMP|OBSTACLES|PREMISE|NBR|REMARKS?)\b|$)/i);
  if (boreSegmentMatch) {
    boreType = extractBoreType(boreSegmentMatch[1]);
  } else {
    boreType = extractBoreType(postJobText);
  }

  // Phone
  let phone = '';
  const pMatch = postJobText.match(/(?:P#?|TEL|PHONE|CELL)[:\s]*([0-9\s().-]{10,15})/i) || postJobText.match(/\b(?:\+?1[-.\s]?)?\(?([0-9]{3})\)?[-.\s]?([0-9]{3})[-.\s]?([0-9]{4})\b/) || postJobText.match(/\b(\d{10})\b/);
  if (pMatch) {
    const rawDigits = (pMatch[1] || pMatch[0]).replace(/\D/g, '');
    phone = rawDigits.length === 11 && rawDigits.startsWith('1') ? rawDigits.slice(1) : rawDigits;
  }

  // Rate calculation
  let currentRateCard = DEFAULT_RATE_CARD;
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'rate_card'").get();
    if (row && row.value) currentRateCard = normalizeRateCard(row.value);
  } catch (e) {}

  const rateResult = calcOrderRate({ drop_footage: dropFootage, bore_type: boreType, cable_type: cableType }, currentRateCard);
  const rate = rateResult.total;

  // Obstacles
  let obstacles = 'N';
  const obsMatch = postJobText.match(/Obstacl(?:es|ias)?[:\s-]*([A-Za-z, ]+?)(?:\/|Premise|NBR|$)/i);
  if (obsMatch) {
    const obsVal = obsMatch[1].trim().toUpperCase();
    if (obsVal !== 'N' && obsVal.length > 0 && !/^N\s*PREMIS/i.test(obsVal)) {
      const obsList = [];
      if (/LANDSC|LANS|LANDS|LANDY|^LA$|^L$/i.test(obsVal)) obsList.push('LANDSC');
      if (/SPRKLR|SPRKL|SPRKR/i.test(obsVal)) obsList.push('SPRKL');
      if (/DGFEN|\bDG\b|^DG$/i.test(obsVal)) obsList.push('DGFEN');
      if (/PRIVLITE|PRIV/i.test(obsVal)) obsList.push('PRIVLITE');
      obstacles = obsList.length > 0 ? obsList.join(',') : obsVal;
    }
  }

  return {
    work_date: workDate,
    tech_id: techId,
    job_id: jobId,
    address,
    is_priority: /\[PRIORIDAD\]|PRIORITY|URGENTE|ROJO/i.test(rawLine) ? 1 : 0,
    city,
    zip_code: zipCode,
    phone,
    call_first: /CALLFIRST/i.test(postJobText) ? 1 : 0,
    drop_footage: dropFootage,
    cable_type: cableType,
    bore_type: boreType,
    is_temp: /TEMP[:\s.\-_]*Y/i.test(postJobText) ? 1 : 0,
    obstacles,
    premise_access: (() => {
      const paText = postJobText.replace(/CALL\s*FIRST/ig, '');
      const list = [];
      if (/RQHM/i.test(paText)) list.push('RQHM');
      if (/\bDOGS?\b/i.test(paText)) list.push('DOG');
      if (/(?:GATE|LOCK|CANDADO|PORT[OÓ]N)/i.test(paText)) list.push('GATE');
      if (/\bCALL\b/i.test(paText)) list.push('CALL');
      if (/\bFREE\b/i.test(paText) || /\bLIBRE\b/i.test(paText)) list.push('FREE');
      return list.length > 0 ? list.join(',') : 'N';
    })(),
    neighbor_notice: (() => {
      const m = postJobText.match(/\b(?:NBR|NB)[:\s]*([A-Za-z0-9]+)\b/i);
      if (m) return m[1].toUpperCase();
      if (/\bNB\b/i.test(postJobText)) return 'N';
      return 'N';
    })(),
    raw_notes: cleanRawNotes(postJobText),
    rate_calculated: rate,
    manual_adjustment: 0,
    adjustment_reason: '',
    status: 'Pendiente',
    payment_status: 'Pendiente',
    cancel_reason: ''
  };
}

// Seed initial orders if empty
function seedInitialData() {
  const count = db.prepare('SELECT count(*) as total FROM work_orders').get().total;
  if (count > 0) return;

  const insertOrder = db.prepare(`
    INSERT INTO work_orders (
      work_date, tech_id, job_id, address, city, zip_code, phone,
      call_first, drop_footage, cable_type, bore_type, is_temp,
      obstacles, premise_access, neighbor_notice, raw_notes, rate_calculated
    ) VALUES (
      @work_date, @tech_id, @job_id, @address, @city, @zip_code, @phone,
      @call_first, @drop_footage, @cable_type, @bore_type, @is_temp,
      @obstacles, @premise_access, @neighbor_notice, @raw_notes, @rate_calculated
    )
  `);

  const sampleLines = [
    '10-22-2026\tOSDENINY (P0G2)\t626746\t23322 IRONWOOD DR,\tELKHART\t46516-6254\tCALLFIRST/P#:2094475840/DROP:103.73/Type:RG-11/BORE:DW:1/TEMP:Y/Obstacles:SPRKLR,LANDSC/Premise ACS:RQHM/NB',
    '10-22-2026\tOSDENINY (P0G2)\t713702\t712 W WOLF AVE,\tELKHART\t46516-2346\tP#:4441114444/DROP:140.2/Type:RG-11/BORE:DW:1/TEMP:N/Obstacles:LANDSC/Premise ACS:N/NBR:2',
    '10-22-2026\tOSDENINY (P0G2)\t717040\t50612 HUNTERS EDGE,\tELKHART\t46526-0000\tP#:5746126697/DROP:132.49/Type:RG-6/BORE:N/TEMP:N/Obstacles:N/Premise ACS:N/NBR:N',
    '10-22-2026\tOSDENINY (P0G2)\t716278\t1027 W WOLF AVE,\tELKHART\t46516-2239\tCALLFIRST/P#:5746067749/DROP:118.14/Type:RG-6/BORE:N/TEMP:Y/Obstacles:N/Premise ACS:/NBR:N',
    '10-22-2026\tOSDENINY (P0G2)\t726666\t2821 MALLOW ST,\tELKHART\t46514-9119\tP#:5743037147/DROP:42.08/Type:RG-6/BORE:N/TEMP:Y/Obstacles:N/Premise ACS:N/NBR:N',
    '10-22-2026\tOSDENINY (P0G2)\t729079\t708 W MISHAWAKA RD,\tELKHART\t46517-1912\tP#:5747425587/DROP:60.22/Type:RG-6/BORE:SW:1/TEMP:Y/Obstacles:LANDSC/Premise ACS:N/NBR:N',
    '10-22-2026\tOSDENINY (P0G2)\t720612\t23608 CEDAR KNOLL CIR,\tELKHART\t46516-5884\tP#:5742149465/DROP:108.37/Type:RG-6/BORE:N/TEMP:Y/Obstacles:N/Premise ACS:N/NBR:N'
  ];

  for (const line of sampleLines) {
    const parsed = parseDispatchLine(line);
    if (parsed) {
      try {
        insertOrder.run(parsed);
      } catch (err) {
        console.error('Error seeding order:', err.message);
      }
    }
  }
}

initDb();

module.exports = {
  db,
  extractBoreType,
  parseDispatchLine,
  cleanRawNotes,
  calcOrderRate,
  DEFAULT_RATE_CARD,
  normalizeRateCard
};
