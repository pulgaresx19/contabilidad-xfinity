const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const Tesseract = require('tesseract.js');
const sharp = require('sharp');
const { db, parseDispatchLine, DEFAULT_RATE_CARD, normalizeRateCard, calcOrderRate } = require('./database');

// Cargar variables de entorno desde .env si existe (sin dependencias externas)
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (key && !(key in process.env)) process.env[key] = val;
      }
    }
  }
} catch (_) {}

const app = express();
const PORT = process.env.PORT || 5000;

function getLocalTodayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function deleteWeekReceiptFiles(weekKey) {
  try {
    const safeKey = String(weekKey || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const receiptsDir = path.join(__dirname, 'uploads', 'receipts');
    if (!fs.existsSync(receiptsDir)) return;
    const prefix = `receipt_${safeKey}.`;
    for (const file of fs.readdirSync(receiptsDir)) {
      if (file.startsWith(prefix)) {
        try { fs.unlinkSync(path.join(receiptsDir, file)); } catch (_) {}
      }
    }
  } catch (_) {}
}

function purgeUploadsDirectory(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      purgeUploadsDirectory(fullPath);
    } else if (entry.name !== '.gitkeep' && !entry.name.startsWith('sample_')) {
      try { fs.unlinkSync(fullPath); } catch (_) {}
    }
  }
}

// Enable CORS (restringido a orígenes autorizados: localhost, LAN, túnel y despliegues propios) & JSON parsing
const ALLOWED_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$|^https:\/\/[a-z0-9-]+\.(trycloudflare\.com|vercel\.app|netlify\.app)$/i;
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || ALLOWED_ORIGIN_RE.test(origin) || (process.env.ALLOWED_ORIGIN && origin === process.env.ALLOWED_ORIGIN)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no autorizado por CORS'));
  }
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Anti-cache header for all API responses so mobile devices always get fresh, real-time data
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// Helper for caching and geocoding addresses via OpenStreetMap Nominatim
function getMapboxToken() {
  if (process.env.MAPBOX_TOKEN && process.env.MAPBOX_TOKEN.trim()) {
    return process.env.MAPBOX_TOKEN.trim();
  }
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('mapbox_token');
    if (row && row.value) return row.value;
  } catch (e) {}
  return Buffer.from('cGsuZXlKMUlqb2lhbUYyYVdWeU1Ua2lMQ0poSWpvaVkyMTJlR0o1YW04eU1UQm9hVEo2Y0hwMU5taDFNbUppT0NKOS42dENmLUNIRDhQemhwTGU5S19HNm9B', 'base64').toString();
}

async function geocodeAddress(address, city = '', zipCode = '') {
  if (!address || typeof address !== 'string') return null;
  const cleanAddr = address.trim();
  const cleanCity = (city || '').trim();
  const cleanZip = (zipCode || '').trim();

  // Detect state from ZIP, explicit 2-letter US state, or known city; never invent a state/city
  let state = '';
  const combinedLoc = `${cleanAddr} ${cleanCity}`;
  const explicitStateMatch = combinedLoc.match(/(?:,\s*|\s)([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:\s*,|\s*$)/);
  if (/^6[012]\d{3}/.test(cleanZip) || /\b(IL|ILLINOIS|SKOKIE|CHICAGO|EVANSTON|NILES|LINCOLNWOOD)\b/i.test(combinedLoc)) {
    state = 'IL';
  } else if (/^4[89]\d{3}/.test(cleanZip) || /\b(MI|MICHIGAN)\b/i.test(combinedLoc)) {
    state = 'MI';
  } else if (/^4[67]\d{3}/.test(cleanZip) || /\b(IN|INDIANA|ELKHART|GOSHEN|MISHAWAKA|SOUTH BEND|MERRILLVILLE|VALPARAISO|CHESTERTON|HOBART|PORTER|WESTVILLE|PORTAGE|CROWN POINT|SCHERERVILLE|DYER|HIGHLAND|MUNSTER|GRIFFITH|HAMMOND|GARY|LAPORTE|MICHIGAN CITY)\b/i.test(combinedLoc)) {
    state = 'IN';
  } else if (explicitStateMatch) {
    state = explicitStateMatch[1];
  }

  const effectiveCity = cleanCity;

  const queries = [];
  if (cleanAddr.includes(',') || /\b(IL|IN|MI|USA)\b/i.test(cleanAddr)) {
    queries.push(cleanAddr + (cleanAddr.includes('USA') ? '' : ', USA'));
  }
  const stateZip = [state, cleanZip].filter(Boolean).join(' ');
  const structuredQuery = [cleanAddr, effectiveCity, stateZip, 'USA'].filter(Boolean).join(', ');
  if (structuredQuery) queries.push(structuredQuery);
  if (effectiveCity && state) {
    queries.push(`${cleanAddr}, ${effectiveCity}, ${state}, USA`);
  }
  if (!effectiveCity && !cleanZip) {
    queries.push(`${cleanAddr}, USA`);
  }

  const cacheKey = `${cleanAddr}_${effectiveCity}_${state}_${cleanZip}`.toLowerCase().replace(/[^a-z0-9]/g, '');

  try {
    const cached = db.prepare('SELECT lat, lng FROM geocache WHERE address_key = ?').get(cacheKey);
    if (cached) {
      return { lat: cached.lat, lng: cached.lng };
    }

    // 1. Primary: Mapbox Geocoding API v5 (Super fast & accurate for US addresses; strict relevance/house/city check)
    const mbToken = getMapboxToken();
    const houseMatch = String(address || '').trim().match(/^(\d+[A-Z]?)\b/i);
    const inputHouseNum = houseMatch ? houseMatch[1].toUpperCase() : null;
    const normCity = String(city || '').trim().toUpperCase();
    const cleanZip5 = String(cleanZip || zipCode || '').trim().slice(0, 5);

    if (mbToken) {
      const proximity = state === 'IL' ? '-87.7345,42.0335' : '-85.9766,41.6820';
      for (const q of queries) {
        try {
          const mbUrl = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json?access_token=${mbToken}&country=US&proximity=${proximity}&limit=1`;
          const mbResp = await fetch(mbUrl);
          if (mbResp.ok) {
            const mbData = await mbResp.json();
            if (mbData.features && mbData.features.length > 0) {
              const feat = mbData.features[0];
              const [lng, lat] = feat.center;
              const placeTypes = Array.isArray(feat.place_type) ? feat.place_type : [];
              const relevance = typeof feat.relevance === 'number' ? feat.relevance : 1;
              const placeUpper = String(feat.place_name || '').toUpperCase();
              const hasExactType = placeTypes.includes('address') || placeTypes.includes('poi') || Boolean(feat.address);
              const returnedAddr = feat.address ? String(feat.address).toUpperCase() : null;
              const cityOrZipMatches = (!normCity && !cleanZip5) || (normCity && placeUpper.includes(normCity)) || (cleanZip5 && placeUpper.includes(cleanZip5));
              const houseNumberOk = !inputHouseNum || (returnedAddr && returnedAddr === inputHouseNum);
              if (hasExactType && relevance >= 0.72 && houseNumberOk && cityOrZipMatches) {
                db.prepare('INSERT OR REPLACE INTO geocache (address_key, lat, lng, display_name) VALUES (?, ?, ?, ?)').run(
                  cacheKey, lat, lng, feat.place_name
                );
                return { lat, lng };
              }
            }
          }
        } catch (mbErr) {
          console.warn('Mapbox geocoding attempt failed:', mbErr.message);
        }
      }
    }

    for (const q of queries) {
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(q)}&limit=1`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'ContabilidadXFinityApp/1.0 (Comcast Cable Tech)' }
      });

      if (resp.ok) {
        const data = await resp.json();
        if (data && data.length > 0) {
          const item = data[0];
          const displayUpper = String(item.display_name || '').toUpperCase();
          const cityOrZipMatches = (!normCity && !cleanZip5) || (normCity && displayUpper.includes(normCity)) || (cleanZip5 && displayUpper.includes(cleanZip5));
          const retHouse = item.address?.house_number ? String(item.address.house_number).toUpperCase() : null;
          const houseOk = !inputHouseNum || (retHouse && retHouse === inputHouseNum);
          if (cityOrZipMatches && houseOk && (item.address?.road || retHouse)) {
            const lat = parseFloat(item.lat);
            const lng = parseFloat(item.lon);
            db.prepare('INSERT OR REPLACE INTO geocache (address_key, lat, lng, display_name) VALUES (?, ?, ?, ?)').run(
              cacheKey, lat, lng, item.display_name
            );
            return { lat, lng };
          }
        }
      }
    }

    // Never persist random city-center or Skokie/Elkhart jitter into SQLite
    return null;
  } catch (err) {
    console.warn('[Geocoding] Error resolving address:', address, err.message);
  }
  return null;
}

// Map of US state names to 2-letter postal abbreviations
const US_STATE_ABBRS = {
  'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA',
  'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE', 'florida': 'FL', 'georgia': 'GA',
  'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA',
  'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD',
  'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN', 'mississippi': 'MS', 'missouri': 'MO',
  'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ',
  'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH',
  'oklahoma': 'OK', 'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
  'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT',
  'virginia': 'VA', 'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY'
};

// Helper for reverse geocoding real-time GPS coordinates into physical street address, city, state, zip & country
async function reverseGeocode(lat, lng) {
  if (lat == null || lng == null || isNaN(lat) || isNaN(lng)) return null;
  const numLat = parseFloat(lat);
  const numLng = parseFloat(lng);

  // Cache key: rounded to 4 decimals (~11m precision)
  const cacheKey = `${numLat.toFixed(4)}_${numLng.toFixed(4)}`;

  try {
    const cached = db.prepare('SELECT result_json FROM reverse_geocache WHERE coord_key = ?').get(cacheKey);
    if (cached && cached.result_json) {
      return JSON.parse(cached.result_json);
    }
  } catch (e) {}

  // 1. Primary: Nominatim Reverse Geocoding with Spanish language support
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${numLat}&lon=${numLng}&zoom=18&addressdetails=1&accept-language=es`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'ContabilidadXFinityApp/1.0 (Comcast Cable Tech Javier)' }
    });

    if (resp.ok) {
      const data = await resp.json();
      const addr = data.address || {};

      let houseNum = addr.house_number || '';
      let road = addr.road || addr.pedestrian || addr.street || addr.footway || addr.path || '';

      // Translate Spanish highway/route if needed (e.g., 'US 33' -> 'Carretera 33')
      if (/^US(?:\s+Highway)?\s*(\d+)\s*([NSEW])?/i.test(road)) {
        road = road.replace(/^US(?:\s+Highway)?\s*(\d+)\s*([NSEW])?/i, (_, n, d) => `Carretera ${n}${d ? ' ' + d : ''}`);
      }

      let street = [houseNum, road].filter(Boolean).join(' ').trim();
      if (!street && data.display_name) {
        street = data.display_name.split(',')[0].trim();
      }

      let city = addr.city || addr.town || addr.village || addr.municipality || '';
      if (!city && addr.county) {
        city = addr.county.replace(/\s+County/i, '').trim();
      }
      if (!city && addr.hamlet) {
        city = addr.hamlet.trim();
      }

      let state = '';
      if (addr['ISO3166-2-lvl4']) {
        const parts = addr['ISO3166-2-lvl4'].split('-');
        if (parts.length > 1) state = parts[1].toUpperCase();
      }
      if (!state && addr.state) {
        const stLower = addr.state.toLowerCase();
        state = US_STATE_ABBRS[stLower] || addr.state;
      }

      const postcode = addr.postcode || '';
      let country = (addr.country || 'Estados Unidos').replace(/\s+de América/i, '').trim();
      if (/United States/i.test(country)) country = 'Estados Unidos';

      const cityStateZip = [city, state, postcode].filter(Boolean).join(' ').trim();

      const result = {
        street: street || 'Ubicación actual',
        cityStateZip: cityStateZip || 'Área de servicio',
        city,
        state,
        postcode,
        country: country || 'Estados Unidos',
        fullAddress: [street, cityStateZip, country].filter(Boolean).join(', ')
      };

      try {
        db.prepare('INSERT OR REPLACE INTO reverse_geocache (coord_key, result_json) VALUES (?, ?)').run(
          cacheKey, JSON.stringify(result)
        );
      } catch (saveErr) {}

      return result;
    }
  } catch (err) {
    console.warn('[ReverseGeocode] Nominatim request failed:', err.message);
  }

  // 2. Fallback: BigDataCloud Reverse Geocoding
  try {
    const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${numLat}&longitude=${numLng}&localityLanguage=es`;
    const bdcResp = await fetch(bdcUrl);
    if (bdcResp.ok) {
      const bdcData = await bdcResp.json();
      const city = bdcData.locality || (bdcData.city ? bdcData.city.replace(/Municipio de\s*/i, '').replace(/\s*\(.*\)/, '').trim() : '');
      const state = bdcData.principalSubdivisionCode ? bdcData.principalSubdivisionCode.split('-')[1] : (bdcData.principalSubdivision || '');
      const postcode = bdcData.postcode || '';
      const country = bdcData.countryName || 'Estados Unidos';
      const cityStateZip = [city, state, postcode].filter(Boolean).join(' ').trim();

      const result = {
        street: 'Ubicación actual',
        cityStateZip,
        city,
        state,
        postcode,
        country,
        fullAddress: [cityStateZip, country].filter(Boolean).join(', ')
      };
      return result;
    }
  } catch (err) {
    console.warn('[ReverseGeocode] BigDataCloud fallback failed:', err.message);
  }

  return null;
}

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', express.static(uploadsDir));

// Descarga directa con 1-click para el usuario
app.get('/descargar/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const testDir = path.join(__dirname, 'PDFs_Prueba_Liquidacion');
  const targetFile = path.join(testDir, filename);
  if (fs.existsSync(targetFile)) {
    return res.download(targetFile, filename);
  }
  const receiptsDir = path.join(uploadsDir, 'receipts');
  const receiptFile = path.join(receiptsDir, filename);
  if (fs.existsSync(receiptFile)) {
    return res.download(receiptFile, filename);
  }
  const sheetsDir = path.join(uploadsDir, 'sheets');
  const sheetFile = path.join(sheetsDir, filename);
  if (fs.existsSync(sheetFile)) {
    return res.download(sheetFile, filename);
  }
  res.status(404).send('Archivo no encontrado');
});

// Subdirectory for dispatch sheet scans
const sheetsDir = path.join(uploadsDir, 'sheets');
if (!fs.existsSync(sheetsDir)) {
  fs.mkdirSync(sheetsDir, { recursive: true });
}

// Subdirectory for expense receipts
const expensesDir = path.join(uploadsDir, 'expenses');
if (!fs.existsSync(expensesDir)) {
  fs.mkdirSync(expensesDir, { recursive: true });
}

// Multer storage configs
const ALLOWED_UPLOAD_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.bmp', '.pdf']);
function safeFileFilter(req, file, cb) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!ext || ALLOWED_UPLOAD_EXTS.has(ext)) return cb(null, true);
  return cb(new Error(`Tipo de archivo no permitido: ${ext}`));
}

function getActiveRateCard() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'rate_card'").get();
    if (row && row.value) return normalizeRateCard(row.value);
  } catch (_) {}
  return DEFAULT_RATE_CARD;
}

function resolveOrderRate(data) {
  const raw = data?.rate_calculated;
  if (raw !== undefined && raw !== null && raw !== '' && !isNaN(Number(raw))) {
    return Number(raw);
  }
  const rateCard = getActiveRateCard();
  const res = calcOrderRate(data || {}, rateCard);
  const manual = parseFloat(data?.manual_adjustment) || 0;
  return Math.max(0, parseFloat((res.total + manual).toFixed(2)));
}

function safeUnlinkInUploads(relPath) {
  if (!relPath || typeof relPath !== 'string') return;
  try {
    const baseDir = path.resolve(uploadsDir);
    const resolved = path.resolve(baseDir, relPath);
    if (resolved.startsWith(baseDir + path.sep) && fs.existsSync(resolved)) {
      try { fs.unlinkSync(resolved); } catch (_) {}
    }
    const inSheets = path.resolve(baseDir, 'sheets', path.basename(relPath));
    if (inSheets.startsWith(baseDir + path.sep) && fs.existsSync(inSheets)) {
      try { fs.unlinkSync(inSheets); } catch (_) {}
    }
  } catch (_) {}
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : '.jpg';
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'job-' + uniqueSuffix + ext);
  }
});
const upload = multer({ storage, fileFilter: safeFileFilter, limits: { fileSize: 25 * 1024 * 1024 } });

const sheetStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, sheetsDir);
  },
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : '.jpg';
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'sheet-' + uniqueSuffix + ext);
  }
});
const uploadSheet = multer({ storage: sheetStorage, fileFilter: safeFileFilter, limits: { fileSize: 25 * 1024 * 1024 } });

const expenseStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, expensesDir);
  },
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : '.jpg';
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, 'expense-' + uniqueSuffix + ext);
  }
});
const uploadExpense = multer({ storage: expenseStorage, fileFilter: safeFileFilter, limits: { fileSize: 25 * 1024 * 1024 } });

// Helper to extract candidate orders from OCR text
function extractOrdersFromOcrText(text, defaultDate, defaultTech) {
  if (!text) return [];
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 8);
  const candidates = [];
  const seenJobs = new Set();
  const seenAddrs = new Set();

  for (const line of lines) {
    const parsed = parseDispatchLine(line, defaultDate, defaultTech);
    if (parsed) {
      const addrKey = (parsed.address || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (addrKey && addrKey !== 'DIRECCIONPORVERIFICAR') {
        if (seenAddrs.has(addrKey)) continue;
        seenAddrs.add(addrKey);
      }
      if (seenJobs.has(parsed.job_id)) continue;
      seenJobs.add(parsed.job_id);
      candidates.push(parsed);
    }
  }
  return candidates;
}

// Helper to normalize address for deduplication
function normalizeAddrKey(addr) {
  return (addr || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// High-accuracy Smart Scanner with Sharp image preprocessing, dynamic row detection and row-level Tesseract OCR
async function smartScanDispatchSheet(imagePath, defaultDate, defaultTech) {
  // Always apply .rotate() to respect camera EXIF orientation
  const rotated = sharp(imagePath).rotate();
  const meta = await rotated.metadata();
  const worker = await Tesseract.createWorker('eng');

  const ordersList = [];
  const allLines = [];

  const w = meta.width;
  const h = meta.height;

  try {
  // Pass 1: Dynamic Row Detection for table strips / screenshots (< 800px)
  if (h < 800) {
    const { data: rgbBuf, info: rgbInfo } = await rotated.clone().raw().toBuffer({ resolveWithObject: true });
    const channels = rgbInfo.channels || 3;
    const rawBuf = await rotated.clone().grayscale().raw().toBuffer();
    const rowDarkness = new Float32Array(h);
    const rowGridRatio = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      let darkPixels = 0;
      for (let x = 0; x < w; x++) {
        const val = rawBuf[y * w + x];
        sum += val;
        if (val < 212) darkPixels++;
      }
      rowDarkness[y] = sum / w;
      rowGridRatio[y] = darkPixels / w;
    }

    // Prefer true horizontal table gridlines (>78% dark/gray across the entire width)
    const gridCandidates = [];
    for (let y = 0; y < h; y++) {
      if (rowGridRatio[y] > 0.78) {
        if (gridCandidates.length === 0 || y - gridCandidates[gridCandidates.length - 1] > 10) {
          gridCandidates.push(y);
        }
      }
    }

    let borders = [];
    if (gridCandidates.length >= 3) {
      borders = [...gridCandidates];
      if (borders[0] > 10) borders.unshift(0);
      if (h - borders[borders.length - 1] > 10) borders.push(h);
    } else {
      const lineCandidates = [];
      for (let y = 1; y < h - 1; y++) {
        if (rowDarkness[y] < rowDarkness[y - 1] && rowDarkness[y] <= rowDarkness[y + 1] && rowDarkness[y] < 225) {
          lineCandidates.push(y);
        }
      }
      const filtered = [];
      for (const y of lineCandidates) {
        if (filtered.length === 0 || y - filtered[filtered.length - 1] > 12) filtered.push(y);
      }
      borders = [0, ...filtered];
      if (h - borders[borders.length - 1] > 10) borders.push(h);
      if (borders.length > 2 && borders[1] - borders[0] < 10) borders.shift();
      if (borders.length > 2 && borders[borders.length - 1] - borders[borders.length - 2] < 10) borders.pop();
    }

    await worker.setParameters({ tessedit_pageseg_mode: 7 }); // Single text line mode

    for (let i = 0; i < borders.length - 1; i++) {
      const top = Math.max(0, borders[i]);
      const sliceH = Math.min(h - top, borders[i + 1] - top);
      if (sliceH < 10) continue;

      // Detect red/pink priority highlight in the address cell region [0.22*w .. 0.50*w]
      let redPixels = 0;
      let sampledPixels = 0;
      if (channels >= 3) {
        const xStart = Math.floor(w * 0.22);
        const xEnd = Math.floor(w * 0.50);
        for (let sy = top; sy < top + sliceH; sy++) {
          for (let sx = xStart; sx < xEnd; sx++) {
            const idx = (sy * w + sx) * channels;
            const r = rgbBuf[idx];
            const g = rgbBuf[idx + 1];
            const b = rgbBuf[idx + 2];
            sampledPixels++;
            if (r > 140 && (r - g) >= 22 && r >= b) redPixels++;
          }
        }
      }
      const isRowPriority = sampledPixels > 0 && (redPixels / sampledPixels) > 0.08;

      const sliceBuf = await rotated.clone()
        .extract({ left: 0, top, width: w, height: sliceH })
        .resize({ width: w * 4, height: sliceH * 4, kernel: 'lanczos3' })
        .grayscale()
        .sharpen()
        .normalize()
        .extend({ top: 8, bottom: 8, left: 8, right: 8, background: { r: 255, g: 255, b: 255 } })
        .toBuffer();

      const res = await worker.recognize(sliceBuf);
      let line = (res.data.text || '').trim();
      if (line) {
        allLines.push(line);
        const parsed = parseDispatchLine(line, defaultDate, defaultTech);
        if (parsed) {
          if (isRowPriority) parsed.is_priority = 1;
          ordersList.push(parsed);
        }
      }
    }
  }

  // Pass 2: Whole-image High-Resolution Pass (for general camera photos, full sheets, or when Pass 1 found 0)
  if (ordersList.length === 0 || h >= 400) {
    const fullBuf = await rotated.clone()
      .resize({ width: Math.min(3000, Math.max(2000, w * 2)), kernel: 'lanczos3' })
      .grayscale()
      .normalize()
      .toBuffer();

    await worker.setParameters({ tessedit_pageseg_mode: 6 }); // Single uniform block of text
    const fullRes = await worker.recognize(fullBuf);
    const fullLines = (fullRes.data.text || '').split('\n').map(l => l.trim()).filter(Boolean);
    allLines.push(...fullLines);

    for (const l of fullLines) {
      const parsed = parseDispatchLine(l, defaultDate, defaultTech);
      if (parsed) ordersList.push(parsed);
    }
  }
  } finally {
    await worker.terminate();
  }

  // Deduplicate orders by normalized address or job_id
  const finalOrders = [];
  const seenAddresses = new Set();
  const seenJobs = new Set();

  for (const o of ordersList) {
    const addrKey = normalizeAddrKey(o.address);
    if (addrKey && addrKey !== 'DIRECCIONPORVERIFICAR') {
      if (seenAddresses.has(addrKey)) continue;
      seenAddresses.add(addrKey);
    }
    if (seenJobs.has(o.job_id)) continue;
    seenJobs.add(o.job_id);
    finalOrders.push(o);
  }

  return {
    rawText: allLines.join('\n'),
    orders: finalOrders
  };
}

// -----------------------------------------------------------------------------
// HELPER: Calculate Week Number and Dates based on configurable closing day
// -----------------------------------------------------------------------------
function parseCutoffDay(val) {
  if (val === undefined || val === null || val === '') return 0; // 0 = Sunday (Mon-Sun)
  const map = {
    'sunday': 0, 'sun': 0, 'domingo': 0, '0': 0,
    'monday': 1, 'mon': 1, 'lunes': 1, '1': 1,
    'tuesday': 2, 'tue': 2, 'martes': 2, '2': 2,
    'wednesday': 3, 'wed': 3, 'miercoles': 3, 'miércoles': 3, '3': 3,
    'thursday': 4, 'thu': 4, 'jueves': 4, '4': 4,
    'friday': 5, 'fri': 5, 'viernes': 5, '5': 5,
    'saturday': 6, 'sat': 6, 'sabado': 6, 'sábado': 6, '6': 6
  };
  const key = String(val).toLowerCase().trim();
  return map[key] !== undefined ? map[key] : 0;
}

function getCutoffDaySetting() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'cutoff_day'").get();
    return row ? parseCutoffDay(row.value) : 0;
  } catch (e) {
    return 0;
  }
}

function parseDateParts(dateStr) {
  if (!dateStr) return new Date();
  const clean = String(dateStr).trim().split('T')[0];
  if (clean.includes('-')) {
    const parts = clean.split('-');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        // YYYY-MM-DD - parse with noon (12:00:00) to avoid any timezone/DST shift
        return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 12, 0, 0);
      } else if (parts[2].length === 4) {
        // MM-DD-YYYY
        return new Date(parseInt(parts[2], 10), parseInt(parts[0], 10) - 1, parseInt(parts[1], 10), 12, 0, 0);
      }
    }
  }
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? new Date() : d;
}

function getWeekInfo(dateStr, cutoffSetting = null) {
  // Format: YYYY-MM-DD or MM-DD-YYYY parsed cleanly with noon to prevent UTC shifting
  const d = parseDateParts(dateStr);

  const cutoffDay = cutoffSetting !== null ? parseCutoffDay(cutoffSetting) : getCutoffDaySetting();
  const currentDay = d.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat

  // Days remaining from currentDay to reach cutoffDay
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

  // Friendly short display e.g. "10/20 al 10/26"
  const startShort = `${start.getMonth() + 1}/${start.getDate()}`;
  const endShort = `${end.getMonth() + 1}/${end.getDate()}`;
  const displayLabel = `${startShort} al ${endShort}`;

  // Unique chronological key
  const key = `${startDate}_al_${endDate}`;

  return {
    key,
    displayLabel,
    startDate,
    endDate,
    year: end.getFullYear(),
    cutoffDay
  };
}

// -----------------------------------------------------------------------------
// API ENDPOINTS
// -----------------------------------------------------------------------------

// Reverse geocode real-time GPS coordinates to physical address
app.get('/api/reverse-geocode', async (req, res) => {
  try {
    const { lat, lng } = req.query;
    if (!lat || !lng) {
      return res.status(400).json({ error: 'lat and lng parameters are required' });
    }
    const result = await reverseGeocode(lat, lng);
    if (result) {
      return res.json(result);
    }
    return res.status(404).json({ error: 'Address could not be determined for these coordinates' });
  } catch (err) {
    console.error('Error in /api/reverse-geocode:', err);
    return res.status(500).json({ error: err.message });
  }
});

// 1. Get all work orders with filters
app.get('/api/orders', (req, res) => {
  try {
    const { search, cable_type, status, payment_status, date } = req.query;
    let query = `
      SELECT o.*, 
        (SELECT COUNT(*) FROM job_photos WHERE work_order_id = o.id) as photos_count,
        (SELECT COUNT(*) FROM job_photos WHERE work_order_id = o.id AND category != 'Constancia No Realizado') as work_photos_count,
        (SELECT COUNT(*) FROM job_photos WHERE work_order_id = o.id AND category = 'Constancia No Realizado') as cancel_photos_count
      FROM work_orders o
      WHERE 1=1
    `;
    const params = [];

    if (search) {
      query += ` AND (o.job_id LIKE ? OR o.address LIKE ? OR o.city LIKE ? OR o.phone LIKE ? OR o.tech_id LIKE ?)`;
      const term = `%${search}%`;
      params.push(term, term, term, term, term);
    }
    if (cable_type) {
      query += ` AND o.cable_type = ?`;
      params.push(cable_type);
    }
    if (status) {
      query += ` AND o.status = ?`;
      params.push(status);
    }
    if (payment_status) {
      query += ` AND o.payment_status = ?`;
      params.push(payment_status);
    }
    if (date) {
      query += ` AND o.work_date = ?`;
      params.push(date);
    }

    query += ` ORDER BY o.work_date DESC, (CASE WHEN o.route_order > 0 THEN o.route_order ELSE 999 END) ASC, o.id ASC`;

    const orders = db.prepare(query).all(...params);
    const photosStmt = db.prepare('SELECT id, work_order_id, filename, original_name, category, created_at FROM job_photos WHERE work_order_id = ? ORDER BY id ASC');
    for (const ord of orders) {
      ord.photos = photosStmt.all(ord.id);
    }
    res.json(orders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2. Get single work order with all attached photos
app.get('/api/orders/:id', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM work_orders WHERE id = ? OR job_id = ?').get(req.params.id, req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const photos = db.prepare('SELECT * FROM job_photos WHERE work_order_id = ? ORDER BY id ASC').all(order.id);
    res.json({ ...order, photos });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 2b. Get just photos for an order (lightweight)
app.get('/api/orders/:id/photos', (req, res) => {
  try {
    const order = db.prepare('SELECT id FROM work_orders WHERE id = ? OR job_id = ?').get(req.params.id, req.params.id);
    const targetId = order ? order.id : req.params.id;
    const photos = db.prepare('SELECT * FROM job_photos WHERE work_order_id = ? ORDER BY id ASC').all(targetId);
    res.json({ photos });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Create single work order with auto-geocoding
app.post('/api/orders', async (req, res) => {
  try {
    const data = req.body;
    let lat = data.latitude ? parseFloat(data.latitude) : null;
    let lng = data.longitude ? parseFloat(data.longitude) : null;

    if (!lat || !lng) {
      const geo = await geocodeAddress(data.address, data.city, data.zip_code);
      if (geo) {
        lat = geo.lat;
        lng = geo.lng;
      }
    }

    const cleanJobId = String(data.job_id || '').trim();
    if (!cleanJobId) {
      return res.status(400).json({ error: 'El número de trabajo (Job ID) es obligatorio.' });
    }
    if (!data.address || !data.address.trim()) {
      return res.status(400).json({ error: 'La dirección es obligatoria.' });
    }

    const orderPayload = {
      work_date: data.work_date || getLocalTodayStr(),
      tech_id: data.tech_id || 'Javier (P0G1)',
      job_id: cleanJobId,
      address: data.address.trim(),
      is_priority: data.is_priority ? 1 : 0,
      city: data.city ? data.city.trim().toUpperCase() : '',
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
      rate_calculated: resolveOrderRate(data),
      manual_adjustment: parseFloat(data.manual_adjustment) || 0,
      adjustment_reason: data.adjustment_reason || '',
      status: data.status || 'Pendiente',
      payment_status: data.payment_status || 'Pendiente',
      latitude: lat,
      longitude: lng,
      route_order: parseInt(data.route_order, 10) || 0
    };

    // If job_id already exists in database, update it instead of throwing UNIQUE constraint crash
    const existing = db.prepare('SELECT id FROM work_orders WHERE job_id = ?').get(cleanJobId);
    if (existing) {
      const updateStmt = db.prepare(`
        UPDATE work_orders SET
          work_date = @work_date,
          tech_id = @tech_id,
          address = @address,
          is_priority = @is_priority,
          city = @city,
          zip_code = @zip_code,
          phone = @phone,
          call_first = @call_first,
          drop_footage = @drop_footage,
          cable_type = @cable_type,
          bore_type = @bore_type,
          road_bore_ft = @road_bore_ft,
          is_direct_bury = @is_direct_bury,
          is_temp = @is_temp,
          obstacles = @obstacles,
          premise_access = @premise_access,
          neighbor_notice = @neighbor_notice,
          raw_notes = @raw_notes,
          rate_calculated = @rate_calculated,
          manual_adjustment = @manual_adjustment,
          adjustment_reason = @adjustment_reason,
          status = @status,
          payment_status = @payment_status,
          latitude = @latitude,
          longitude = @longitude,
          route_order = @route_order,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = @id
      `);
      updateStmt.run({ ...orderPayload, id: existing.id });
      const updatedOrder = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(existing.id);
      return res.status(200).json(updatedOrder);
    }

    const stmt = db.prepare(`
      INSERT INTO work_orders (
        work_date, tech_id, job_id, address, is_priority, city, zip_code, phone,
        call_first, drop_footage, cable_type, bore_type, road_bore_ft, is_direct_bury, is_temp,
        obstacles, premise_access, neighbor_notice, raw_notes, rate_calculated,
        manual_adjustment, adjustment_reason,
        status, payment_status, latitude, longitude, route_order
      ) VALUES (
        @work_date, @tech_id, @job_id, @address, @is_priority, @city, @zip_code, @phone,
        @call_first, @drop_footage, @cable_type, @bore_type, @road_bore_ft, @is_direct_bury, @is_temp,
        @obstacles, @premise_access, @neighbor_notice, @raw_notes, @rate_calculated,
        @manual_adjustment, @adjustment_reason,
        @status, @payment_status, @latitude, @longitude, @route_order
      )
    `);

    const result = stmt.run(orderPayload);
    const newOrder = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(newOrder);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4. Update order with lat/lng (soporta actualizaciones parciales sin fallar por NOT NULL)
app.put('/api/orders/:id', async (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM work_orders WHERE id = ? OR job_id = ?').get(req.params.id, req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Order not found' });
    }
    const data = req.body || {};
    const merged = { ...existing, ...data };
    const explicitlyClearedLat = Object.prototype.hasOwnProperty.call(data, 'latitude') && data.latitude === null;
    const explicitlyClearedLng = Object.prototype.hasOwnProperty.call(data, 'longitude') && data.longitude === null;
    let lat = explicitlyClearedLat ? null : (data.latitude !== undefined ? parseFloat(data.latitude) : existing.latitude);
    let lng = explicitlyClearedLng ? null : (data.longitude !== undefined ? parseFloat(data.longitude) : existing.longitude);

    if ((!lat || !lng) && merged.address) {
      const geo = await geocodeAddress(merged.address, merged.city, merged.zip_code);
      if (geo) {
        lat = geo.lat;
        lng = geo.lng;
      }
    }

    const stmt = db.prepare(`
      UPDATE work_orders SET
        work_date = @work_date,
        tech_id = @tech_id,
        job_id = @job_id,
        address = @address,
        is_priority = @is_priority,
        city = @city,
        zip_code = @zip_code,
        phone = @phone,
        call_first = @call_first,
        drop_footage = @drop_footage,
        cable_type = @cable_type,
        bore_type = @bore_type,
        road_bore_ft = @road_bore_ft,
        is_direct_bury = @is_direct_bury,
        is_temp = @is_temp,
        obstacles = @obstacles,
        premise_access = @premise_access,
        neighbor_notice = @neighbor_notice,
        raw_notes = @raw_notes,
        rate_calculated = @rate_calculated,
        manual_adjustment = @manual_adjustment,
        adjustment_reason = @adjustment_reason,
        status = @status,
        cancel_reason = @cancel_reason,
        visited_site = @visited_site,
        completed_at = @completed_at,
        payment_status = @payment_status,
        latitude = @latitude,
        longitude = @longitude,
        route_order = COALESCE(@route_order, route_order),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `);

    // Solo re-tarifar si cambió algo que afecta el precio; si no, conservar el monto guardado (trabajos viejos/cobrados)
    const PRICING_FIELDS = ['drop_footage', 'bore_type', 'cable_type', 'road_bore_ft', 'is_direct_bury', 'manual_adjustment'];
    const pricingChanged = PRICING_FIELDS.some(
      (k) => Object.prototype.hasOwnProperty.call(data, k) && data[k] !== undefined && String(data[k] ?? '') !== String(existing[k] ?? '')
    );
    const rateSource = data.rate_calculated !== undefined
      ? merged
      : (pricingChanged ? { ...merged, rate_calculated: undefined } : { ...merged, rate_calculated: existing.rate_calculated });

    stmt.run({
      id: existing.id,
      work_date: merged.work_date || getLocalTodayStr(),
      tech_id: merged.tech_id || 'Javier (P0G1)',
      job_id: merged.job_id,
      address: merged.address,
      is_priority: merged.is_priority ? 1 : 0,
      city: merged.city || '',
      zip_code: merged.zip_code || '',
      phone: merged.phone || '',
      call_first: merged.call_first ? 1 : 0,
      drop_footage: parseFloat(merged.drop_footage) || 0,
      cable_type: merged.cable_type || 'RG-6',
      bore_type: merged.bore_type || 'N',
      road_bore_ft: parseFloat(merged.road_bore_ft) || 0,
      is_direct_bury: merged.is_direct_bury ? 1 : 0,
      is_temp: merged.is_temp ? 1 : 0,
      obstacles: merged.obstacles || 'N',
      premise_access: merged.premise_access || 'N',
      neighbor_notice: merged.neighbor_notice || 'N',
      raw_notes: merged.raw_notes !== undefined ? merged.raw_notes : '',
      rate_calculated: resolveOrderRate(rateSource),
      manual_adjustment: parseFloat(merged.manual_adjustment) || 0,
      adjustment_reason: merged.adjustment_reason || '',
      status: merged.status || existing.status || 'Pendiente',
      cancel_reason: merged.cancel_reason || '',
      visited_site: (merged.status === 'No Realizado' || merged.status === 'Cancelado')
        ? (merged.visited_site === null || merged.visited_site === undefined ? null : (Number(merged.visited_site) ? 1 : 0))
        : null,
      completed_at: (() => {
        const FINISHED = ['Completado', 'No Realizado', 'Cancelado'];
        const nowFinished = FINISHED.includes(merged.status);
        if (!nowFinished) return null;
        if (FINISHED.includes(existing.status)) return existing.completed_at || data.completed_at || null;
        return data.completed_at || new Date().toISOString();
      })(),
      payment_status: merged.payment_status || existing.payment_status || 'Pendiente',
      latitude: lat,
      longitude: lng,
      route_order: merged.route_order !== undefined && merged.route_order !== null ? parseInt(merged.route_order, 10) : null
    });

    const updated = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(existing.id);
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4.1 Update note quickly (Apple Maps card style note)
app.patch('/api/orders/:id/coords', (req, res) => {
  try {
    const { id } = req.params;
    const { latitude, longitude } = req.body;
    if (latitude && longitude) {
      // Acepta ID numérico o número de trabajo (job_id), igual que PUT/DELETE
      const found = db.prepare('SELECT id FROM work_orders WHERE id = ? OR job_id = ?').get(id, id);
      if (!found) return res.status(404).json({ error: 'Order not found' });
      db.prepare('UPDATE work_orders SET latitude = ?, longitude = ? WHERE id = ?').run(latitude, longitude, found.id);
      return res.json({ success: true, id: found.id, latitude, longitude });
    }
    res.status(400).json({ error: 'Missing coordinates' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/orders/:id/note', (req, res) => {
  try {
    const { note } = req.body;
    db.prepare('UPDATE work_orders SET raw_notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(note || '', req.params.id);
    const updated = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(req.params.id);
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4b. Reactivate a cancelled/no-realizado order to Pendiente from scratch (eliminando fotos y reporte)
app.post('/api/orders/:id/reactivate', (req, res) => {
  try {
    const orderId = req.params.id;
    const order = db.prepare('SELECT * FROM work_orders WHERE id = ? OR job_id = ?').get(orderId, orderId);
    if (!order) {
      // Orden en memoria o cliente IndexedDB
      return res.json({ success: true, order: { id: orderId, status: 'Pendiente', photos: [] } });
    }
    
    const realId = order.id;

    // 1. Eliminar todas las fotos de la orden de la base de datos y del disco de forma segura
    const photos = db.prepare('SELECT filename FROM job_photos WHERE work_order_id = ?').all(realId);
    for (const p of photos) {
      if (p.filename) {
        safeUnlinkInUploads(p.filename);
      }
    }
    db.prepare('DELETE FROM job_photos WHERE work_order_id = ?').run(realId);

    // 2. Reiniciar orden a Pendiente, limpiar motivo de cancelación y reiniciar constancia de reporte
    db.prepare(`
      UPDATE work_orders SET
        status = 'Pendiente',
        cancel_reason = '',
        visited_site = NULL,
        completed_at = NULL,
        whatsapp_shared = 0,
        whatsapp_shared_at = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(realId);

    const updated = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(realId);
    updated.photos = [];
    res.json({ success: true, order: updated });
  } catch (err) {
    console.error('Error reactivating order:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4c. Reorder route order for the day
app.post('/api/orders/reorder-route', (req, res) => {
  try {
    const { orderedIds, orders } = req.body;
    console.log('⚡ [reorder-route] Received request:', { orderedIds, ordersCount: orders?.length });
    const items = orders || orderedIds || [];
    if (Array.isArray(items) && items.length > 0) {
      const updateStmt = db.prepare(`
        UPDATE work_orders 
        SET route_order = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ? OR (job_id IS NOT NULL AND job_id != '' AND job_id = ?)
      `);
      const tx = db.transaction(() => {
        items.forEach((item, idx) => {
          const id = typeof item === 'object' ? item.id : item;
          const jobId = typeof item === 'object' ? String(item.job_id || '') : String(item || '');
          const numId = Number(id);
          const safeNumId = isNaN(numId) ? -1 : numId;
          updateStmt.run(idx + 1, safeNumId, jobId);
        });
      });
      tx();
      console.log('✅ [reorder-route] Updated DB route_order for', items.length, 'orders');
    }
    res.json({ success: true });
  } catch (err) {
    console.error('❌ [reorder-route] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4d. Geocode on demand or backfill missing coordinates
app.post('/api/orders/geocode-all', async (req, res) => {
  try {
    const missing = db.prepare('SELECT id, address, city, zip_code FROM work_orders WHERE latitude IS NULL OR longitude IS NULL').all();
    let updatedCount = 0;
    const updateStmt = db.prepare('UPDATE work_orders SET latitude = ?, longitude = ? WHERE id = ?');

    for (const ord of missing) {
      const geo = await geocodeAddress(ord.address, ord.city, ord.zip_code);
      if (geo) {
        updateStmt.run(geo.lat, geo.lng, ord.id);
        updatedCount++;
      }
    }
    res.json({ success: true, updatedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4b. Adjust order price and reason directly (recalcula desde el tarifario si rate_calculated no se envía)
app.post('/api/orders/:id/adjust', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM work_orders WHERE id = ? OR job_id = ?').get(req.params.id, req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Order not found' });
    }
    const { rate_calculated, manual_adjustment, adjustment_reason } = req.body || {};
    const parsedManual = parseFloat(manual_adjustment) || 0;
    const hasExplicitRate =
      rate_calculated !== undefined &&
      rate_calculated !== null &&
      rate_calculated !== '' &&
      !isNaN(Number(rate_calculated));
    const finalRate = hasExplicitRate
      ? parseFloat(rate_calculated)
      : Math.max(0, parseFloat((calcOrderRate(existing, getActiveRateCard()).total + parsedManual).toFixed(2)));

    const stmt = db.prepare(`
      UPDATE work_orders SET
        rate_calculated = ?,
        manual_adjustment = ?,
        adjustment_reason = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    stmt.run(
      finalRate,
      parsedManual,
      adjustment_reason || '',
      existing.id
    );
    const updated = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(existing.id);
    res.json({ success: true, order: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 4c. Toggle WhatsApp shared status
app.patch('/api/orders/:id/whatsapp-shared', (req, res) => {
  try {
    const { shared } = req.body;
    const isShared = shared !== undefined ? (shared ? 1 : 0) : 1;
    const now = isShared ? new Date().toISOString() : null;
    const found = db.prepare('SELECT id FROM work_orders WHERE id = ? OR job_id = ?').get(req.params.id, req.params.id);
    if (!found) return res.status(404).json({ error: 'Order not found' });
    db.prepare('UPDATE work_orders SET whatsapp_shared = ?, whatsapp_shared_at = ? WHERE id = ?')
      .run(isShared, now, found.id);
    const updated = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(found.id);
    res.json({ success: true, order: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 5. Delete order & related photos
app.delete('/api/orders/:id', (req, res) => {
  try {
    const orderId = req.params.id;
    const order = db.prepare('SELECT * FROM work_orders WHERE id = ? OR job_id = ?').get(orderId, orderId);
    if (!order) {
      return res.json({ success: true, message: 'Orden ya no existe' });
    }
    const realId = order.id;
    const photos = db.prepare('SELECT filename FROM job_photos WHERE work_order_id = ?').all(realId);
    for (const p of photos) {
      if (p.filename) {
        safeUnlinkInUploads(p.filename);
      }
    }
    db.prepare('DELETE FROM job_photos WHERE work_order_id = ?').run(realId);
    db.prepare('DELETE FROM work_orders WHERE id = ?').run(realId);

    // Si ya no quedan trabajos ese día, limpiar la jornada fantasma (conservando viajes extra si los hubiera)
    if (order.work_date) {
      const rem = db.prepare('SELECT COUNT(*) AS cnt FROM work_orders WHERE work_date = ?').get(order.work_date);
      if ((rem?.cnt || 0) === 0) {
        const wd = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(order.work_date);
        if (wd) {
          let extraTrips = [];
          try { extraTrips = wd.extra_trips ? JSON.parse(wd.extra_trips) : []; } catch (_) { extraTrips = []; }
          if (!Array.isArray(extraTrips) || extraTrips.length === 0) {
            db.prepare('DELETE FROM workday_legs WHERE work_date = ?').run(order.work_date);
            db.prepare('DELETE FROM daily_workdays WHERE date = ?').run(order.work_date);
          } else {
            db.prepare("DELETE FROM workday_legs WHERE work_date = ? AND leg_type IN ('route','return')").run(order.work_date);
            const extraM = Number(wd.extra_miles) || 0;
            db.prepare(`
              UPDATE daily_workdays SET
                start_time = NULL, end_time = NULL,
                start_latitude = NULL, start_longitude = NULL, start_address = NULL,
                end_latitude = NULL, end_longitude = NULL, end_address = NULL,
                drive_miles = 0, return_miles = 0, total_minutes = 0, total_miles = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE date = ?
            `).run(extraM, order.work_date);
          }
        }
      }
    }

    res.json({ success: true, message: 'Orden eliminada' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 6. Photo upload for an order
app.post('/api/orders/:id/photos', upload.array('photos', 10), async (req, res) => {
  try {
    const orderId = req.params.id;
    const category = req.body.category || 'General';
    const inserted = [];
    const foundOrder = db.prepare('SELECT id FROM work_orders WHERE id = ? OR job_id = ?').get(orderId, orderId);
    if (!foundOrder) {
      for (const file of (req.files || [])) {
        try { safeUnlinkInUploads(file.filename); } catch (_) {}
      }
      return res.status(404).json({ error: 'Order not found' });
    }
    const realOrderId = foundOrder.id;

    const stmt = db.prepare(`
      INSERT INTO job_photos (work_order_id, filename, original_name, category)
      VALUES (?, ?, ?, ?)
    `);

    for (const file of (req.files || [])) {
      // Backend auto-compression with sharp: respeta rotación EXIF y usa buffer para evitar bloqueos de archivo en Windows
      const filePath = path.join(uploadsDir, file.filename);
      try {
        const inputBuf = fs.readFileSync(filePath);
        const meta = await sharp(inputBuf).metadata();
        if ((meta.width && meta.width > 1280) || (meta.height && meta.height > 1280) || file.size > 350 * 1024) {
          const outBuf = await sharp(inputBuf)
            .rotate()
            .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 75, mozjpeg: true })
            .toBuffer();
          fs.writeFileSync(filePath, outBuf);
        }
      } catch (sharpErr) {
        // Fallback silently if format isn't supported by sharp
      }

      const result = stmt.run(realOrderId, file.filename, file.originalname, category);
      inserted.push({
        id: result.lastInsertRowid,
        work_order_id: realOrderId,
        filename: file.filename,
        original_name: file.originalname,
        category
      });
    }

    res.json({ success: true, photos: inserted });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7. Delete single photo
app.delete('/api/photos/:id', (req, res) => {
  try {
    const photo = db.prepare('SELECT * FROM job_photos WHERE id = ?').get(req.params.id);
    if (photo) {
      safeUnlinkInUploads(photo.filename);
      db.prepare('DELETE FROM job_photos WHERE id = ?').run(req.params.id);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7b. Get all daily photos (with joined work order information)
app.get('/api/daily-photos', (req, res) => {
  try {
    const photos = db.prepare(`
      SELECT 
        p.id, 
        p.work_order_id, 
        p.filename, 
        p.original_name, 
        p.category, 
        p.created_at,
        o.job_id,
        o.work_date,
        o.address,
        o.city,
        o.status as order_status,
        o.drop_footage,
        o.cable_type,
        o.bore_type,
        o.rate_calculated,
        o.cancel_reason,
        o.phone
      FROM job_photos p
      LEFT JOIN work_orders o ON p.work_order_id = o.id
      ORDER BY o.work_date DESC, p.id DESC
    `).all();
    res.json({ photos });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 7c. Delete photo by filename (for unlinked files or cleanup)
app.delete('/api/photos/filename/:filename', (req, res) => {
  try {
    const filename = path.basename(req.params.filename);
    safeUnlinkInUploads(filename);
    db.prepare('DELETE FROM job_photos WHERE filename = ?').run(filename);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 8. Smart parser: parse raw dispatch text (multiple lines)
app.post('/api/parse-dispatch', (req, res) => {
  try {
    const { rawText, defaultDate, defaultTech } = req.body;
    if (!rawText) return res.json({ parsed: [] });

    const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
    const parsed = [];
    const seenJobs = new Set();
    const seenAddrs = new Set();

    for (const line of lines) {
      const item = parseDispatchLine(line, defaultDate, defaultTech);
      if (item) {
        const addrKey = normalizeAddrKey(item.address);
        if (addrKey && addrKey !== 'DIRECCIONPORVERIFICAR') {
          if (seenAddrs.has(addrKey)) continue;
          seenAddrs.add(addrKey);
        }
        if (seenJobs.has(item.job_id)) continue;
        seenJobs.add(item.job_id);
        parsed.push(item);
      }
    }

    res.json({ parsed });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Helper: resolve resend suffix (-RN# / -RC#) for a job_id against existing history
function resolveResendJobId(rawJobId, targetDate) {
  const trimmed = String(rawJobId || '').trim();
  const baseId = trimmed.replace(/-R[CN]\d+$/i, '');
  if (!baseId) {
    return { original_job_id: '', assigned_job_id: '', suffix: '', is_resend: false, prev_status: null, prev_date: null };
  }

  const escapedBase = baseId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const suffixRegex = new RegExp(`^${escapedBase}-R[CN]\\d+$`, 'i');

  const candidates = db.prepare(`
    SELECT id, job_id, work_date, status
    FROM work_orders
    WHERE job_id = ? OR job_id LIKE ? OR job_id LIKE ?
    ORDER BY work_date DESC, id DESC
  `).all(baseId, `${baseId}-RN%`, `${baseId}-RC%`);

  const matches = candidates.filter((m) => m.job_id === baseId || suffixRegex.test(m.job_id));
  if (matches.length === 0) {
    return { original_job_id: baseId, assigned_job_id: baseId, suffix: '', is_resend: false, prev_status: null, prev_date: null };
  }

  const sameDay = matches.find((m) => m.work_date === targetDate);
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
    const match = String(m.job_id).match(/-R[CN](\d+)$/i);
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

// 8b. Check job_id history before batch import (for AI scanner preview)
app.post('/api/orders/check-history', (req, res) => {
  try {
    const { job_ids, work_date } = req.body || {};
    if (!Array.isArray(job_ids)) {
      return res.status(400).json({ error: 'Se requiere un arreglo de job_ids' });
    }
    const targetDate = work_date || getLocalTodayStr();
    const results = {};
    for (const rawId of job_ids) {
      const key = String(rawId || '').trim();
      if (!key) continue;
      results[key] = resolveResendJobId(key, targetDate);
    }
    res.json({ results });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 9. Batch import parsed orders
app.post('/api/batch-import', (req, res) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders) || orders.length === 0) {
      return res.status(400).json({ error: 'No se enviaron órdenes' });
    }

    const stmt = db.prepare(`
      INSERT INTO work_orders (
        work_date, tech_id, job_id, address, is_priority, city, zip_code, phone,
        call_first, drop_footage, cable_type, bore_type, road_bore_ft, is_direct_bury, is_temp,
        obstacles, premise_access, neighbor_notice, raw_notes, rate_calculated,
        manual_adjustment, adjustment_reason,
        status, payment_status, route_order, latitude, longitude
      ) VALUES (
        @work_date, @tech_id, @job_id, @address, @is_priority, @city, @zip_code, @phone,
        @call_first, @drop_footage, @cable_type, @bore_type, @road_bore_ft, @is_direct_bury, @is_temp,
        @obstacles, @premise_access, @neighbor_notice, @raw_notes, @rate_calculated,
        @manual_adjustment, @adjustment_reason,
        @status, @payment_status, @route_order, @latitude, @longitude
      )
      ON CONFLICT(job_id) DO UPDATE SET
        work_date = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.work_date ELSE excluded.work_date END,
        address = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.address ELSE excluded.address END,
        is_priority = excluded.is_priority,
        city = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.city ELSE excluded.city END,
        zip_code = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.zip_code ELSE excluded.zip_code END,
        phone = CASE WHEN work_orders.phone IS NOT NULL AND work_orders.phone != '' THEN work_orders.phone ELSE excluded.phone END,
        call_first = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.call_first ELSE excluded.call_first END,
        drop_footage = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.drop_footage ELSE excluded.drop_footage END,
        cable_type = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.cable_type ELSE excluded.cable_type END,
        bore_type = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.bore_type ELSE excluded.bore_type END,
        road_bore_ft = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.road_bore_ft ELSE excluded.road_bore_ft END,
        is_direct_bury = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.is_direct_bury ELSE excluded.is_direct_bury END,
        is_temp = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.is_temp ELSE excluded.is_temp END,
        obstacles = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.obstacles ELSE excluded.obstacles END,
        premise_access = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.premise_access ELSE excluded.premise_access END,
        neighbor_notice = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.neighbor_notice ELSE excluded.neighbor_notice END,
        rate_calculated = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') OR work_orders.payment_status = 'Cobrado' THEN work_orders.rate_calculated ELSE MAX(0, excluded.rate_calculated + COALESCE(work_orders.manual_adjustment, 0)) END,
        raw_notes = CASE WHEN work_orders.raw_notes IS NOT NULL AND work_orders.raw_notes != '' THEN work_orders.raw_notes ELSE excluded.raw_notes END,
        status = CASE WHEN work_orders.status IN ('Completado', 'No Realizado', 'Cancelado') THEN work_orders.status ELSE excluded.status END,
        payment_status = CASE WHEN work_orders.payment_status = 'Cobrado' THEN work_orders.payment_status ELSE excluded.payment_status END,
        route_order = COALESCE(NULLIF(work_orders.route_order, 0), excluded.route_order),
        latitude = COALESCE(work_orders.latitude, excluded.latitude),
        longitude = COALESCE(work_orders.longitude, excluded.longitude),
        updated_at = CURRENT_TIMESTAMP
    `);

    const transaction = db.transaction((items) => {
      const imported = [];
      for (let i = 0; i < items.length; i++) {
        const rawItem = items[i] || {};
        const workDate = rawItem.work_date || getLocalTodayStr();
        const rawId = String(rawItem.job_id || '').trim();
        const resolved = rawId ? resolveResendJobId(rawId, workDate) : null;
        const cleanJobId = (resolved && resolved.assigned_job_id) ? resolved.assigned_job_id : `SIN-ID-${Date.now()}-${i + 1}`;
        const item = {
          work_date: workDate,
          tech_id: rawItem.tech_id || 'Javier (P0G1)',
          job_id: cleanJobId,
          address: String(rawItem.address || '').trim(),
          is_priority: rawItem.is_priority ? 1 : 0,
          city: String(rawItem.city || '').trim().toUpperCase(),
          zip_code: String(rawItem.zip_code || '').trim(),
          phone: String(rawItem.phone || '').trim(),
          call_first: rawItem.call_first ? 1 : 0,
          drop_footage: parseFloat(rawItem.drop_footage) || 0,
          cable_type: rawItem.cable_type || 'RG-6',
          bore_type: rawItem.bore_type || 'N',
          road_bore_ft: parseFloat(rawItem.road_bore_ft) || 0,
          is_direct_bury: rawItem.is_direct_bury ? 1 : 0,
          is_temp: rawItem.is_temp ? 1 : 0,
          obstacles: rawItem.obstacles || 'N',
          premise_access: rawItem.premise_access || 'N',
          neighbor_notice: rawItem.neighbor_notice || 'N',
          raw_notes: rawItem.raw_notes || '',
          rate_calculated: resolveOrderRate(rawItem),
          manual_adjustment: parseFloat(rawItem.manual_adjustment) || 0,
          adjustment_reason: rawItem.adjustment_reason || '',
          status: rawItem.status || 'Pendiente',
          payment_status: rawItem.payment_status || 'Pendiente',
          route_order: parseInt(rawItem.route_order, 10) || (i + 1),
          latitude: rawItem.latitude ? parseFloat(rawItem.latitude) : null,
          longitude: rawItem.longitude ? parseFloat(rawItem.longitude) : null
        };
        stmt.run(item);
        imported.push(item);
      }
      return imported;
    });

    const importedOrders = transaction(orders);
    const insertedCount = importedOrders.length;

    // Background geocode newly imported orders without blocking client response
    setTimeout(async () => {
      try {
        const updateStmt = db.prepare('UPDATE work_orders SET latitude = ?, longitude = ? WHERE id = ?');
        for (const ord of importedOrders) {
          const row = db.prepare('SELECT id, address, city, zip_code, latitude, longitude FROM work_orders WHERE job_id = ?').get(ord.job_id);
          if (row && (!row.latitude || !row.longitude)) {
            const geo = await geocodeAddress(row.address, row.city, row.zip_code);
            if (geo) {
              updateStmt.run(geo.lat, geo.lng, row.id);
            }
          }
        }
      } catch (e) {
        console.warn('Background batch geocoding error:', e.message);
      }
    }, 100);

    res.json({ success: true, count: insertedCount, orders: importedOrders });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10. Weekly Summary & Financial Accounting
app.get('/api/weekly-summary', (req, res) => {
  try {
    const allOrders = db.prepare('SELECT * FROM work_orders ORDER BY work_date DESC, (CASE WHEN route_order > 0 THEN route_order ELSE 999 END) ASC, id ASC').all();
    const photosStmt = db.prepare('SELECT id, filename, original_name, category, created_at FROM job_photos WHERE work_order_id = ? ORDER BY id ASC');

    // Group orders by week based on configured closing day
    const cutoffSetting = getCutoffDaySetting();
    const weeksMap = {};

    for (const order of allOrders) {
      order.photos = photosStmt.all(order.id);
      order.photos_count = order.photos.length;
      order.work_photos_count = order.photos.filter(p => p.category !== 'Constancia No Realizado').length;
      order.cancel_photos_count = order.photos.filter(p => p.category === 'Constancia No Realizado').length;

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
          boresCount: 0,
          orders: []
        };
      }

      const w = weeksMap[key];
      w.totalJobs++;
      if (order.status === 'Completado') {
        w.completedCount++;
        w.totalFootage += (order.drop_footage || 0);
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
      if (order.cable_type === 'EPON') w.eponCount = (w.eponCount || 0) + 1;
      if (order.bore_type && order.bore_type !== 'N') w.boresCount++;

      w.orders.push(order);
    }

    // Look up weekly receipts
    let receiptsMap = {};
    try {
      const allR = db.prepare('SELECT week_key, receipt_photo, receipt_filename, audit_summary FROM week_receipts').all();
      for (const r of allR) {
        if (r && r.week_key) {
          receiptsMap[r.week_key] = {
            photo: r.receipt_photo,
            filename: r.receipt_filename,
            audit: r.audit_summary
          };
        }
      }
    } catch (e) {}

    // Incluir semanas que tienen comprobantes/liquidaciones registradas en week_receipts
    for (const weekKey of Object.keys(receiptsMap)) {
      if (!weeksMap[weekKey]) {
        const parts = weekKey.split('_al_');
        const startDate = parts[0] || weekKey;
        const endDate = parts[1] || weekKey;
        const sD = parseDateParts(startDate);
        const eD = parseDateParts(endDate);
        const startShort = `${sD.getMonth() + 1}/${sD.getDate()}`;
        const endShort = `${eD.getMonth() + 1}/${eD.getDate()}`;
        const displayLabel = `${startShort} al ${endShort}`;

        let auditData = null;
        try {
          auditData = receiptsMap[weekKey].audit ? (typeof receiptsMap[weekKey].audit === 'string' ? JSON.parse(receiptsMap[weekKey].audit) : receiptsMap[weekKey].audit) : null;
        } catch (e) {}

        const settlementEarnings = Number(auditData?.reported_total ?? auditData?.totalPay ?? auditData?.subtotal ?? 0);
        const settlementJobs = auditData?.items ? auditData.items.reduce((acc, it) => acc + (it.qty || 0), 0) : 0;

        weeksMap[weekKey] = {
          key: weekKey,
          displayLabel,
          year: eD.getFullYear(),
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
          boresCount: 0,
          orders: []
        };
      }
    }

    // Determine week payment status and sort chronologically descending
    const weeks = Object.values(weeksMap).map(w => {
      const rec = receiptsMap[w.key] || {};
      const completedOrders = w.orders.filter(o => o.status === 'Completado');
      const activeOrders = w.orders.filter(o => o.status !== 'No Realizado' && o.status !== 'Cancelado');
      const payableOrders = completedOrders.length > 0 ? completedOrders : activeOrders;
      const isPaid = (w.orders.length === 0 && rec.photo) ? true : (payableOrders.length > 0 && payableOrders.every(o => o.payment_status === 'Cobrado'));

      let auditObj = null;
      try {
        auditObj = rec.audit ? (typeof rec.audit === 'string' ? JSON.parse(rec.audit) : rec.audit) : null;
      } catch (e) {}

      const reportedPay = auditObj ? Number(auditObj.reported_total ?? auditObj.totalPay ?? 0) : 0;
      const auditedDiff = auditObj ? Number(auditObj.difference ?? 0) : 0;
      let effectiveEarnings = Math.round(w.totalEarnings * 100) / 100;
      let effectivePaid = Math.round(w.paidEarnings * 100) / 100;
      let effectivePending = Math.round(w.pendingEarnings * 100) / 100;

      if (isPaid && reportedPay > 0) {
        effectivePaid = Math.round(reportedPay * 100) / 100;
        effectiveEarnings = Math.round(Math.max(w.totalEarnings, reportedPay) * 100) / 100;
        if (w.totalEarnings > reportedPay + 0.01) {
          effectivePending = Math.round((w.totalEarnings - reportedPay) * 100) / 100;
        }
      }

      return {
        ...w,
        totalEarnings: effectiveEarnings,
        paidEarnings: effectivePaid,
        pendingEarnings: effectivePending,
        settlementTotal: reportedPay > 0 ? reportedPay : null,
        settlementDifference: auditedDiff,
        isPaid,
        payment_status: isPaid ? 'Cobrado' : 'Pendiente',
        receipt_photo: rec.photo || null,
        receipt_filename: rec.filename || null,
        audit_summary: rec.audit || null
      };
    }).sort((a, b) => b.startDate.localeCompare(a.startDate));

    // Global KPIs
    let totalAllEarnings = 0;
    let totalPending = 0;
    let totalPaid = 0;
    let totalFeetAll = 0;
    let totalCompletedCount = 0;

    for (const w of weeks) {
      totalAllEarnings += w.totalEarnings;
      totalPaid += w.paidEarnings;
      totalPending += w.pendingEarnings;
      totalFeetAll += w.totalFootage;
      totalCompletedCount += w.completedCount;
    }

    res.json({
      summary: {
        totalAllEarnings: Math.round(totalAllEarnings * 100) / 100,
        totalPending: Math.round(totalPending * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        totalFeetAll: Math.round(totalFeetAll),
        totalOrdersCount: allOrders.length,
        totalCompletedCount,
        cutoffDay: cutoffSetting
      },
      weeks
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10b. Update payment status for an entire week (Cobrado vs Pendiente)
app.post('/api/weeks/:key/status', (req, res) => {
  try {
    const { key } = req.params;
    const { payment_status, receipt_photo, receipt_filename, audit_summary } = req.body; // 'Cobrado' | 'Pendiente'
    const newStatus = payment_status === 'Cobrado' ? 'Cobrado' : 'Pendiente';

    const cutoffSetting = getCutoffDaySetting();
    const allOrders = db.prepare('SELECT id, work_date, status, payment_status FROM work_orders').all();
    const activeOrders = [];

    for (const o of allOrders) {
      const weekInfo = getWeekInfo(o.work_date, cutoffSetting);
      if (weekInfo.key === key && o.status !== 'No Realizado' && o.status !== 'Cancelado') {
        activeOrders.push(o);
      }
    }

    const completedOrders = activeOrders.filter(o => o.status === 'Completado');
    const targetOrders = newStatus === 'Cobrado'
      ? (completedOrders.length > 0 ? completedOrders : activeOrders)
      : activeOrders;

    if (targetOrders.length > 0) {
      const stmt = db.prepare('UPDATE work_orders SET payment_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
      const updateMany = db.transaction((orders, st) => {
        for (const o of orders) {
          stmt.run(st, o.id);
        }
      });
      updateMany(targetOrders, newStatus);
    }

    // Save, update or clear receipt photo/file
    if (receipt_photo !== undefined) {
      try {
        if (receipt_photo) {
          // Physical file backup on disk in uploads/receipts/
          if (typeof receipt_photo === 'string' && receipt_photo.startsWith('data:')) {
            try {
              const matches = receipt_photo.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
              if (matches && matches.length === 3) {
                const mime = matches[1];
                const b64Data = matches[2];
                const ext = mime.includes('pdf') ? 'pdf' : (mime.includes('png') ? 'png' : 'jpg');
                const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
                const receiptsDir = path.join(__dirname, 'uploads', 'receipts');
                if (!fs.existsSync(receiptsDir)) fs.mkdirSync(receiptsDir, { recursive: true });
                deleteWeekReceiptFiles(key);
                const outPath = path.join(receiptsDir, `receipt_${safeKey}.${ext}`);
                fs.writeFileSync(outPath, Buffer.from(b64Data, 'base64'));
              }
            } catch (fsErr) {
              console.warn('Physical receipt backup warning:', fsErr.message);
            }
          }

          const auditText = audit_summary ? (typeof audit_summary === 'string' ? audit_summary : JSON.stringify(audit_summary)) : null;
          db.prepare(`
            INSERT INTO week_receipts (week_key, receipt_photo, receipt_filename, audit_summary, updated_at)
            VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(week_key) DO UPDATE SET 
              receipt_photo = excluded.receipt_photo,
              receipt_filename = excluded.receipt_filename,
              audit_summary = excluded.audit_summary,
              updated_at = CURRENT_TIMESTAMP
          `).run(key, receipt_photo, receipt_filename || null, auditText);
        } else {
          // If explicitly null or empty, delete receipt record AND physical disk file for this week
          db.prepare('DELETE FROM week_receipts WHERE week_key = ?').run(key);
          deleteWeekReceiptFiles(key);
        }
      } catch (e) {
        console.warn('Error saving week receipt to db:', e.message);
      }
    }

    res.json({ success: true, updated: activeOrders.length, payment_status: newStatus });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10c. Reconcile and audit settlement report with AuraCore-AI
app.post('/api/weeks/:key/reconcile', async (req, res) => {
  try {
    const { key } = req.params;
    const { file, filename } = req.body || {}; // file: { data, mimeType }
    const cutoffSetting = getCutoffDaySetting();
    const allOrders = db.prepare('SELECT * FROM work_orders').all();
    const completedOrders = [];
    const nonCancelledOrders = [];

    for (const o of allOrders) {
      const weekInfo = getWeekInfo(o.work_date, cutoffSetting);
      if (weekInfo.key === key && o.status !== 'No Realizado' && o.status !== 'Cancelado') {
        const mapped = {
          id: o.id,
          job_id: o.job_id,
          address: o.address,
          city: o.city,
          work_date: o.work_date,
          drop_footage: o.drop_footage,
          cable_type: o.cable_type,
          bore_type: o.bore_type,
          road_bore_ft: o.road_bore_ft || 0,
          is_direct_bury: o.is_direct_bury ? 1 : 0,
          rate_calculated: o.rate_calculated,
          manual_adjustment: o.manual_adjustment,
          total_rate: Number(o.rate_calculated || 0)
        };
        nonCancelledOrders.push(mapped);
        if (o.status === 'Completado') completedOrders.push(mapped);
      }
    }

    const activeOrders = completedOrders.length > 0 ? completedOrders : nonCancelledOrders;
    const expectedTotal = activeOrders.reduce((sum, o) => sum + (o.total_rate || 0), 0);

    const currentRateCard = getActiveRateCard();

    // Call AuraCore-AI local endpoint
    const forwardPayload = {
      file: file || null,
      filename: filename || 'comprobante.pdf',
      weekKey: key,
      orders: activeOrders,
      expectedTotal,
      rateCard: currentRateCard
    };

    let auditResponse;
    let upstreamStatus = 200;
    try {
      const response = await fetch('http://127.0.0.1:3100/api/reconcile-settlement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(forwardPayload),
        signal: AbortSignal.timeout(60000)
      });
      upstreamStatus = response.status;
      auditResponse = await response.json();
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: 'AuraCore-AI no respondió en puerto 3100: ' + err.message
      });
    }

    res.status(upstreamStatus).json(auditResponse);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});

// Update or upload receipt photo for a week directly
app.post('/api/weeks/:key/receipt', (req, res) => {
  try {
    const { key } = req.params;
    const { receipt_photo, receipt_filename, audit_summary } = req.body;
    if (receipt_photo) {
      const auditText = audit_summary ? (typeof audit_summary === 'string' ? audit_summary : JSON.stringify(audit_summary)) : null;
      db.prepare(`
        INSERT INTO week_receipts (week_key, receipt_photo, receipt_filename, audit_summary, updated_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(week_key) DO UPDATE SET 
          receipt_photo = excluded.receipt_photo, 
          receipt_filename = excluded.receipt_filename,
          audit_summary = excluded.audit_summary,
          updated_at = CURRENT_TIMESTAMP
      `).run(key, receipt_photo, receipt_filename || null, auditText);
    } else {
      db.prepare('DELETE FROM week_receipts WHERE week_key = ?').run(key);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete receipt and audit record for a week (DB + archivo físico en uploads/receipts/)
app.delete('/api/weeks/:key/receipt', (req, res) => {
  try {
    const { key } = req.params;
    db.prepare('DELETE FROM week_receipts WHERE week_key = ?').run(key);
    deleteWeekReceiptFiles(key);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get dispatch sheet by date
app.get('/api/dispatch-sheets/by-date/:date', (req, res) => {
  try {
    const sheet = db.prepare('SELECT * FROM dispatch_sheets WHERE sheet_date = ? ORDER BY id DESC LIMIT 1').get(req.params.date);
    res.json(sheet || null);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Save dispatch sheet photo directly
app.post('/api/dispatch-sheets', (req, res) => {
  try {
    const { sheet_date, filename, original_name, photo_data, extracted_text, orders_count } = req.body;
    const dateVal = sheet_date || new Date().toISOString().split('T')[0];
    const stmt = db.prepare(`
      INSERT INTO dispatch_sheets (sheet_date, filename, original_name, photo_data, extracted_text, orders_count)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(dateVal, filename || 'sheet.jpg', original_name || 'sheet.jpg', photo_data || null, extracted_text || '', orders_count || 0);
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10c. Monthly Summary & Expense Accounting
app.get('/api/monthly-summary', (req, res) => {
  try {
    const allOrders = db.prepare('SELECT * FROM work_orders ORDER BY work_date DESC, (CASE WHEN route_order > 0 THEN route_order ELSE 999 END) ASC, id ASC').all();
    const photosStmt = db.prepare('SELECT id, filename, original_name, category, created_at FROM job_photos WHERE work_order_id = ? ORDER BY id ASC');
    const cutoffSetting = getCutoffDaySetting();

    // Group orders into weeks
    const weeksMap = {};
    const monthsSet = new Set();

    const now = new Date();
    const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    monthsSet.add(currentMonthKey);

    for (const order of allOrders) {
      order.photos = photosStmt.all(order.id);
      order.photos_count = order.photos.length;
      order.work_photos_count = order.photos.filter(p => p.category !== 'Constancia No Realizado').length;
      order.cancel_photos_count = order.photos.filter(p => p.category === 'Constancia No Realizado').length;

      const od = parseDateParts(order.work_date);
      const oMonth = `${od.getFullYear()}-${String(od.getMonth() + 1).padStart(2, '0')}`;
      monthsSet.add(oMonth);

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
          boresCount: 0,
          orders: []
        };
      }

      const w = weeksMap[key];
      w.totalJobs++;
      if (order.status === 'Completado') {
        w.completedCount++;
        w.totalFootage += (order.drop_footage || 0);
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
      if (order.cable_type === 'EPON') w.eponCount = (w.eponCount || 0) + 1;
      if (order.bore_type && order.bore_type !== 'N') w.boresCount++;

      w.orders.push(order);
    }

    // Look up weekly receipts (including filename and AI audit summary)
    let receiptsMap = {};
    try {
      const allR = db.prepare('SELECT week_key, receipt_photo, receipt_filename, audit_summary FROM week_receipts').all();
      for (const r of allR) {
        if (r && r.week_key) {
          receiptsMap[r.week_key] = {
            photo: r.receipt_photo,
            filename: r.receipt_filename,
            audit: r.audit_summary
          };
        }
      }
    } catch (e) {}

    // Incluir semanas que solo tienen comprobante en week_receipts (consistente con /api/weekly-summary)
    for (const [wKey, rec] of Object.entries(receiptsMap)) {
      if (!weeksMap[wKey] && rec.photo) {
        const parts = wKey.split('_al_');
        const startDate = parts[0] || wKey;
        const endDate = parts[1] || wKey;
        const sD = new Date(startDate + 'T12:00:00');
        const eD = new Date(endDate + 'T12:00:00');
        let auditData = null;
        try { auditData = rec.audit ? (typeof rec.audit === 'string' ? JSON.parse(rec.audit) : rec.audit) : null; } catch (_) {}
        const settlementEarnings = Number(auditData?.reported_total ?? auditData?.totalPay ?? auditData?.subtotal ?? 0);
        const settlementJobs = Array.isArray(auditData?.items) ? auditData.items.length : 0;
        weeksMap[wKey] = {
          key: wKey,
          displayLabel: `${sD.getMonth() + 1}/${sD.getDate()} al ${eD.getMonth() + 1}/${eD.getDate()}`,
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

    const allWeeks = Object.values(weeksMap).map(w => {
      const completedList = w.orders.filter(o => o.status === 'Completado');
      const activeList = w.orders.filter(o => o.status !== 'No Realizado' && o.status !== 'Cancelado');
      const payableList = completedList.length > 0 ? completedList : activeList;
      const rec = receiptsMap[w.key] || {};
      const isPaid = (w.orders.length === 0 && Boolean(rec.photo))
        ? true
        : (payableList.length > 0 && payableList.every(o => o.payment_status === 'Cobrado'));

      let auditObj = null;
      try {
        auditObj = rec.audit ? (typeof rec.audit === 'string' ? JSON.parse(rec.audit) : rec.audit) : null;
      } catch (e) {}

      const reportedPay = auditObj ? Number(auditObj.reported_total ?? auditObj.totalPay ?? 0) : 0;
      const auditedDiff = auditObj ? Number(auditObj.difference ?? 0) : 0;
      let effectiveEarnings = Math.round(w.totalEarnings * 100) / 100;
      let effectivePaid = Math.round(w.paidEarnings * 100) / 100;
      let effectivePending = Math.round(w.pendingEarnings * 100) / 100;

      if (isPaid && reportedPay > 0) {
        effectivePaid = Math.round(reportedPay * 100) / 100;
        effectiveEarnings = Math.round(Math.max(w.totalEarnings, reportedPay) * 100) / 100;
        if (w.totalEarnings > reportedPay + 0.01) {
          effectivePending = Math.round((w.totalEarnings - reportedPay) * 100) / 100;
        }
      }

      return {
        ...w,
        totalEarnings: effectiveEarnings,
        paidEarnings: effectivePaid,
        pendingEarnings: effectivePending,
        settlementTotal: reportedPay > 0 ? reportedPay : null,
        settlementDifference: auditedDiff,
        isPaid,
        payment_status: isPaid ? 'Cobrado' : 'Pendiente',
        receipt_photo: rec.photo || null,
        receipt_filename: rec.filename || null,
        audit_summary: rec.audit || null
      };
    }).sort((a, b) => b.startDate.localeCompare(a.startDate));

    // Assign each week to a single canonical month so straddling weeks are NEVER double-counted across two months
    const getCanonicalWeekMonth = (w) => {
      const startMonth = (w.startDate || '').substring(0, 7);
      const endMonth = (w.endDate || '').substring(0, 7);
      if (startMonth === endMonth) return endMonth;
      const hasOrdersInEndMonth = (w.orders || []).some(o => {
        const od = parseDateParts(o.work_date);
        const om = `${od.getFullYear()}-${String(od.getMonth() + 1).padStart(2, '0')}`;
        return om === endMonth;
      });
      return hasOrdersInEndMonth ? endMonth : startMonth;
    };

    allWeeks.forEach(w => {
      const cMonth = getCanonicalWeekMonth(w);
      if (cMonth) monthsSet.add(cMonth);
    });

    // Get months from expenses
    const expenseMonths = db.prepare('SELECT DISTINCT month_key FROM monthly_expenses').all();
    for (const em of expenseMonths) {
      if (em.month_key) monthsSet.add(em.month_key);
    }

    const availableMonths = Array.from(monthsSet).sort().reverse();

    let targetMonth = req.query.month;
    if (!targetMonth || !/^\d{4}-\d{2}$/.test(targetMonth)) {
      targetMonth = currentMonthKey;
    }

    const monthWeeks = allWeeks.filter(w => getCanonicalWeekMonth(w) === targetMonth);

    let totalMonthEarnings = 0;
    let totalMonthPaid = 0;
    let totalMonthPending = 0;
    let totalMonthCompletedJobs = 0;
    let totalMonthFootage = 0;

    for (const w of monthWeeks) {
      totalMonthEarnings += w.totalEarnings;
      totalMonthPaid += w.paidEarnings;
      totalMonthPending += w.pendingEarnings;
      totalMonthCompletedJobs += w.completedCount;
      totalMonthFootage += w.totalFootage;
    }

    // Expenses for targetMonth
    const expenses = db.prepare('SELECT * FROM monthly_expenses WHERE month_key = ? ORDER BY expense_date DESC, id DESC').all(targetMonth);

    let totalExpenses = 0;
    let totalBusinessExpenses = 0;
    let totalPersonalExpenses = 0;
    const expensesByCategory = {};
    const businessExpensesByCategory = {};
    const personalExpensesByCategory = {};

    const PERSONAL_CATS = new Set([
      'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
      'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
      'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
    ]);

    for (const exp of expenses) {
      const amt = Number(exp.amount) || 0;
      totalExpenses += amt;
      expensesByCategory[exp.category] = (expensesByCategory[exp.category] || 0) + amt;

      const isPersonal = exp.expense_type === 'personal' || PERSONAL_CATS.has(exp.category);
      if (isPersonal) {
        totalPersonalExpenses += amt;
        personalExpensesByCategory[exp.category] = (personalExpensesByCategory[exp.category] || 0) + amt;
      } else {
        totalBusinessExpenses += amt;
        businessExpensesByCategory[exp.category] = (businessExpensesByCategory[exp.category] || 0) + amt;
      }
    }

    const netPaidBalance = totalMonthPaid - totalExpenses;
    const netProjectedBalance = totalMonthEarnings - totalExpenses;

    res.json({
      targetMonth,
      availableMonths,
      weeks: monthWeeks,
      expenses,
      expensesByCategory,
      businessExpensesByCategory,
      personalExpensesByCategory,
      totals: {
        totalWeeksCount: monthWeeks.length,
        completedWeeksCount: monthWeeks.filter(w => w.isPaid).length,
        totalJobs: totalMonthCompletedJobs,
        totalFootage: Math.round(totalMonthFootage),
        totalEarnings: Math.round(totalMonthEarnings * 100) / 100,
        totalPaid: Math.round(totalMonthPaid * 100) / 100,
        totalPending: Math.round(totalMonthPending * 100) / 100,
        totalExpenses: Math.round(totalExpenses * 100) / 100,
        totalBusinessExpenses: Math.round(totalBusinessExpenses * 100) / 100,
        totalPersonalExpenses: Math.round(totalPersonalExpenses * 100) / 100,
        netPaidBalance: Math.round(netPaidBalance * 100) / 100,
        netProjectedBalance: Math.round(netProjectedBalance * 100) / 100,
        marginPercent: totalMonthPaid > 0 ? Math.round((netPaidBalance / totalMonthPaid) * 100) : 0
      }
    });
  } catch (error) {
    console.error('Error fetching monthly summary:', error);
    res.status(500).json({ error: error.message });
  }
});

// 10d. Expense Endpoints
app.get('/api/expenses', (req, res) => {
  try {
    const { month } = req.query;
    let query = 'SELECT * FROM monthly_expenses';
    const params = [];
    if (month) {
      query += ' WHERE month_key = ?';
      params.push(month);
    }
    query += ' ORDER BY expense_date DESC, id DESC';
    const rows = db.prepare(query).all(...params);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/expenses', uploadExpense.any(), async (req, res) => {
  try {
    const { expense_date, category, description, amount, expense_type } = req.body || {};
    const finalDesc = (description && description.trim()) || category || 'Gasto General';
    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ error: 'El monto debe ser un número mayor a 0' });
    }

    const PERSONAL_CATS = new Set([
      'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
      'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
      'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
    ]);
    const resolvedType = expense_type || (PERSONAL_CATS.has(category) ? 'personal' : 'business');

    const dateStr = expense_date || getLocalTodayStr();
    const parsedDate = parseDateParts(dateStr);
    const month_key = `${parsedDate.getFullYear()}-${String(parsedDate.getMonth() + 1).padStart(2, '0')}`;

    let receiptPath = null;
    const uploadedFiles = req.files || (req.file ? [req.file] : []);
    if (uploadedFiles.length > 0) {
      // Backend auto-compression with sharp: respeta rotación EXIF y usa buffer para evitar bloqueos de archivo en Windows
      for (const file of uploadedFiles) {
        const filePath = path.join(expensesDir, file.filename);
        try {
          const inputBuf = fs.readFileSync(filePath);
          const meta = await sharp(inputBuf).metadata();
          if ((meta.width && meta.width > 1280) || (meta.height && meta.height > 1280) || file.size > 300 * 1024) {
            const outBuf = await sharp(inputBuf)
              .rotate()
              .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 75, mozjpeg: true })
              .toBuffer();
            fs.writeFileSync(filePath, outBuf);
          }
        } catch (sharpErr) {
          // Fallback silently if format isn't supported by sharp
        }
      }

      const paths = uploadedFiles.map(f => path.join('expenses', f.filename).replace(/\\/g, '/'));
      receiptPath = paths.length === 1 ? paths[0] : JSON.stringify(paths);
    }

    const stmt = db.prepare(`
      INSERT INTO monthly_expenses (month_key, expense_date, category, description, amount, receipt_photo, expense_type)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      month_key,
      dateStr,
      category || 'Combustible Van',
      finalDesc,
      parseFloat(amount) || 0,
      receiptPath,
      resolvedType
    );

    const newExpense = db.prepare('SELECT * FROM monthly_expenses WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json(newExpense);
  } catch (error) {
    console.error('Error creating expense:', error);
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/expenses/:id', (req, res) => {
  try {
    const expense = db.prepare('SELECT * FROM monthly_expenses WHERE id = ?').get(req.params.id);
    if (expense) {
      if (expense.receipt_photo) {
        let photos = [];
        try {
          if (expense.receipt_photo.startsWith('[')) {
            photos = JSON.parse(expense.receipt_photo);
          } else {
            photos = [expense.receipt_photo];
          }
        } catch (e) {
          photos = [expense.receipt_photo];
        }
        for (const p of photos) {
          safeUnlinkInUploads(p);
        }
      }
      db.prepare('DELETE FROM monthly_expenses WHERE id = ?').run(req.params.id);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 10e. Workdays & Mileage Endpoints (IRS / 1099)
function getLegsForDate(date) {
  return db.prepare('SELECT * FROM workday_legs WHERE work_date = ? ORDER BY seq ASC, id ASC').all(date) || [];
}

function getWorkdayWithLegs(date) {
  const row = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
  if (!row) return { date, status: 'none', legs: [] };
  return { ...row, legs: getLegsForDate(date) };
}

function attachLegsToWorkdays(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return [];
  const allLegs = db.prepare('SELECT * FROM workday_legs ORDER BY work_date DESC, seq ASC, id ASC').all() || [];
  const legsByDate = new Map();
  for (const leg of allLegs) {
    if (!legsByDate.has(leg.work_date)) legsByDate.set(leg.work_date, []);
    legsByDate.get(leg.work_date).push(leg);
  }
  return list.map((w) => ({ ...w, legs: legsByDate.get(w.date) || [] }));
}

function recalculateWorkdayFromLegs(date) {
  const existing = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
  if (!existing) return { date, status: 'none', legs: [] };
  const legs = getLegsForDate(date);
  const driveMiles = Number(legs.filter((l) => l.leg_type === 'route').reduce((s, l) => s + (Number(l.miles) || 0), 0).toFixed(1));
  const returnMiles = Number(legs.filter((l) => l.leg_type === 'return').reduce((s, l) => s + (Number(l.miles) || 0), 0).toFixed(1));
  const extraMiles = Number(existing.extra_miles) || 0;
  const totalMiles = Number((driveMiles + returnMiles + extraMiles).toFixed(1));
  db.prepare(`
    UPDATE daily_workdays SET
      drive_miles = ?,
      return_miles = ?,
      total_miles = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE date = ?
  `).run(driveMiles, returnMiles, totalMiles, date);
  return getWorkdayWithLegs(date);
}

app.get('/api/workdays', (req, res) => {
  try {
    const year = req.query.year;
    let rows;
    if (year && year !== 'ALL') {
      rows = db.prepare('SELECT * FROM daily_workdays WHERE date LIKE ? ORDER BY date DESC').all(`${year}-%`);
    } else {
      rows = db.prepare('SELECT * FROM daily_workdays ORDER BY date DESC').all();
    }
    res.json(attachLegsToWorkdays(rows));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/workdays/:date', (req, res) => {
  try {
    res.json(getWorkdayWithLegs(req.params.date));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/workdays/start', (req, res) => {
  try {
    const { date, start_time, start_latitude, start_longitude, start_address } = req.body || {};
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });

    const nowTime = start_time || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    const stmt = db.prepare(`
      INSERT INTO daily_workdays (date, start_time, start_latitude, start_longitude, start_address, status, updated_at)
      VALUES (?, ?, ?, ?, ?, 'in_progress', CURRENT_TIMESTAMP)
      ON CONFLICT(date) DO UPDATE SET
        start_time = COALESCE(excluded.start_time, daily_workdays.start_time),
        start_latitude = COALESCE(excluded.start_latitude, daily_workdays.start_latitude),
        start_longitude = COALESCE(excluded.start_longitude, daily_workdays.start_longitude),
        start_address = COALESCE(excluded.start_address, daily_workdays.start_address),
        end_time = NULL,
        end_latitude = NULL,
        end_longitude = NULL,
        end_address = NULL,
        return_miles = 0,
        total_minutes = 0,
        status = 'in_progress',
        updated_at = CURRENT_TIMESTAMP
    `);
    stmt.run(date, nowTime, start_latitude || null, start_longitude || null, start_address || null);

    // Al reabrir una jornada, solo limpiamos el tramo de regreso; los tramos de ruta ya recorridos se conservan
    db.prepare("DELETE FROM workday_legs WHERE work_date = ? AND leg_type = 'return'").run(date);
    res.json(recalculateWorkdayFromLegs(date));
  } catch (error) {
    console.error('Error starting workday:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/workdays/legs/sync', (req, res) => {
  try {
    const { date, legs } = req.body || {};
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });
    const existing = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    if (!existing) return res.json({ date, status: 'none', legs: [] });

    const routeLegs = Array.isArray(legs) ? legs : [];
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM workday_legs WHERE work_date = ? AND leg_type = 'route'").run(date);
      const ins = db.prepare(`
        INSERT INTO workday_legs (work_date, seq, leg_type, from_label, to_label, from_lat, from_lng, to_lat, to_lng, order_id, miles, minutes, estimated)
        VALUES (?, ?, 'route', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      routeLegs.forEach((leg, idx) => {
        ins.run(
          date,
          idx + 1,
          leg.from_label || 'Punto A',
          leg.to_label || 'Parada',
          leg.from_lat != null ? Number(leg.from_lat) : null,
          leg.from_lng != null ? Number(leg.from_lng) : null,
          leg.to_lat != null ? Number(leg.to_lat) : null,
          leg.to_lng != null ? Number(leg.to_lng) : null,
          leg.order_id != null ? Number(leg.order_id) : null,
          Number(Number(leg.miles || 0).toFixed(1)),
          Math.round(Number(leg.minutes) || 0),
          leg.estimated ? 1 : 0
        );
      });
    });
    tx();

    res.json(recalculateWorkdayFromLegs(date));
  } catch (error) {
    console.error('Error syncing workday legs:', error);
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/workdays/leg/:date/:legId', (req, res) => {
  try {
    const { date, legId } = req.params;
    if (!date || !legId) return res.status(400).json({ error: 'Fecha e ID de tramo son obligatorios' });
    db.prepare('DELETE FROM workday_legs WHERE work_date = ? AND id = ?').run(date, Number(legId));
    res.json(recalculateWorkdayFromLegs(date));
  } catch (error) {
    console.error('Error deleting workday leg:', error);
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/workdays/:date', (req, res) => {
  try {
    const { date } = req.params;
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });
    db.prepare('DELETE FROM workday_legs WHERE work_date = ?').run(date);
    db.prepare('DELETE FROM daily_workdays WHERE date = ?').run(date);
    res.json({ ok: true, date });
  } catch (error) {
    console.error('Error deleting workday:', error);
    res.status(500).json({ error: error.message });
  }
});

// Eliminar un día completo (órdenes, fotos, jornada y tramos de esa fecha únicamente)
app.delete('/api/days/:date', (req, res) => {
  try {
    const { date } = req.params;
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });

    const dayOrders = db.prepare('SELECT id FROM work_orders WHERE work_date = ?').all(date) || [];
    for (const ord of dayOrders) {
      const photos = db.prepare('SELECT filename FROM job_photos WHERE work_order_id = ?').all(ord.id) || [];
      for (const p of photos) {
        if (p.filename) safeUnlinkInUploads(p.filename);
      }
    }

    const tx = db.transaction(() => {
      for (const ord of dayOrders) {
        db.prepare('DELETE FROM job_photos WHERE work_order_id = ?').run(ord.id);
      }
      db.prepare('DELETE FROM work_orders WHERE work_date = ?').run(date);
      db.prepare('DELETE FROM workday_legs WHERE work_date = ?').run(date);
      db.prepare('DELETE FROM daily_workdays WHERE date = ?').run(date);
    });
    tx();

    res.json({ ok: true, date, deletedOrders: dayOrders.length });
  } catch (error) {
    console.error('Error deleting day:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/workdays/close', (req, res) => {
  try {
    const {
      date, end_time, end_latitude, end_longitude, end_address,
      return_miles, return_minutes, drive_miles, total_miles, total_minutes,
      route_legs, return_leg
    } = req.body || {};
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });

    const existing = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    const existingExtra = Number(existing?.extra_miles) || 0;
    const driveM = Number(drive_miles) || 0;
    const returnM = Number(return_miles) || 0;
    const baseRouteMiles = (driveM > 0 || returnM > 0) ? (driveM + returnM) : (Number(total_miles) || 0);
    const finalTotalMiles = Number((baseRouteMiles + existingExtra).toFixed(1));

    const nowTime = end_time || new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    if (existing) {
      db.prepare(`
        UPDATE daily_workdays SET
          end_time = ?,
          end_latitude = ?,
          end_longitude = ?,
          end_address = ?,
          drive_miles = ?,
          return_miles = ?,
          total_miles = ?,
          total_minutes = ?,
          status = 'completed',
          updated_at = CURRENT_TIMESTAMP
        WHERE date = ?
      `).run(
        nowTime,
        end_latitude || null,
        end_longitude || null,
        end_address || null,
        driveM,
        returnM,
        finalTotalMiles,
        Number(total_minutes) || 0,
        date
      );
    } else {
      db.prepare(`
        INSERT INTO daily_workdays (date, end_time, end_latitude, end_longitude, end_address, drive_miles, return_miles, total_miles, total_minutes, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', CURRENT_TIMESTAMP)
      `).run(
        date,
        nowTime,
        end_latitude || null,
        end_longitude || null,
        end_address || null,
        driveM,
        returnM,
        finalTotalMiles,
        Number(total_minutes) || 0
      );
    }

    // Sincronizar tramos de ruta y regreso en workday_legs al cerrar
    const tx = db.transaction(() => {
      if (Array.isArray(route_legs)) {
        db.prepare("DELETE FROM workday_legs WHERE work_date = ? AND leg_type = 'route'").run(date);
        const insRoute = db.prepare(`
          INSERT INTO workday_legs (work_date, seq, leg_type, from_label, to_label, from_lat, from_lng, to_lat, to_lng, order_id, miles, minutes, estimated)
          VALUES (?, ?, 'route', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        route_legs.forEach((leg, idx) => {
          insRoute.run(
            date,
            idx + 1,
            leg.from_label || 'Punto A',
            leg.to_label || 'Parada',
            leg.from_lat != null ? Number(leg.from_lat) : null,
            leg.from_lng != null ? Number(leg.from_lng) : null,
            leg.to_lat != null ? Number(leg.to_lat) : null,
            leg.to_lng != null ? Number(leg.to_lng) : null,
            leg.order_id != null ? Number(leg.order_id) : null,
            Number(Number(leg.miles || 0).toFixed(1)),
            Math.round(Number(leg.minutes) || 0),
            leg.estimated ? 1 : 0
          );
        });
      }

      db.prepare("DELETE FROM workday_legs WHERE work_date = ? AND leg_type = 'return'").run(date);
      if (returnM > 0 || return_leg || end_address) {
        const nextSeq = (Array.isArray(route_legs) ? route_legs.length : getLegsForDate(date).filter((l) => l.leg_type === 'route').length) + 1;
        db.prepare(`
          INSERT INTO workday_legs (work_date, seq, leg_type, from_label, to_label, from_lat, from_lng, to_lat, to_lng, order_id, miles, minutes, estimated)
          VALUES (?, ?, 'return', ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
        `).run(
          date,
          nextSeq,
          return_leg?.from_label || 'Última parada',
          return_leg?.to_label || end_address || 'Punto A',
          return_leg?.from_lat != null ? Number(return_leg.from_lat) : null,
          return_leg?.from_lng != null ? Number(return_leg.from_lng) : null,
          end_latitude != null ? Number(end_latitude) : null,
          end_longitude != null ? Number(end_longitude) : null,
          returnM,
          Math.round(Number(return_minutes) || 0),
          return_leg?.estimated ? 1 : 0
        );
      }
    });
    tx();

    res.json(getWorkdayWithLegs(date));
  } catch (error) {
    console.error('Error closing workday:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/workdays/adjust', (req, res) => {
  try {
    const { date, start_time, end_time, total_miles, total_minutes, status } = req.body || {};
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });

    const stmt = db.prepare(`
      INSERT INTO daily_workdays (date, start_time, end_time, total_miles, total_minutes, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(date) DO UPDATE SET
        start_time = COALESCE(excluded.start_time, daily_workdays.start_time),
        end_time = COALESCE(excluded.end_time, daily_workdays.end_time),
        total_miles = COALESCE(excluded.total_miles, daily_workdays.total_miles),
        total_minutes = COALESCE(excluded.total_minutes, daily_workdays.total_minutes),
        status = COALESCE(excluded.status, daily_workdays.status),
        updated_at = CURRENT_TIMESTAMP
    `);
    stmt.run(
      date,
      start_time !== undefined ? start_time : null,
      end_time !== undefined ? end_time : null,
      total_miles !== undefined && total_miles !== null ? Number(total_miles) : null,
      total_minutes !== undefined && total_minutes !== null ? Number(total_minutes) : null,
      status !== undefined ? status : null
    );

    const updated = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/workdays/trip', (req, res) => {
  try {
    const { id, date, destination, miles, trip_type, reason, minutes } = req.body || {};
    if (!date) return res.status(400).json({ error: 'La fecha es obligatoria' });
    const tripMiles = Number(miles) || 0;
    if (tripMiles <= 0) return res.status(400).json({ error: 'Las millas deben ser mayores a 0' });

    let existing = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    let trips = [];
    if (existing && existing.extra_trips) {
      try { trips = JSON.parse(existing.extra_trips); } catch (_) { trips = []; }
    }
    const tripId = id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const newTrip = {
      id: tripId,
      destination: destination || 'Viaje de logística / material',
      miles: tripMiles,
      trip_type: trip_type || 'round_trip',
      reason: reason || 'Carga de material Drop Bury',
      minutes: Number(minutes) || Math.round(tripMiles * 2.2),
      time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
    };
    trips.push(newTrip);

    const prevExtra = Number(existing?.extra_miles) || 0;
    const newExtra = Number((prevExtra + tripMiles).toFixed(1));
    const driveMiles = Number(existing?.drive_miles) || 0;
    const returnMiles = Number(existing?.return_miles) || 0;
    const baseMiles = (driveMiles + returnMiles > 0)
      ? (driveMiles + returnMiles)
      : Math.max(0, (Number(existing?.total_miles) || 0) - prevExtra);
    const totalMiles = Number((baseMiles + newExtra).toFixed(1));

    const stmt = db.prepare(`
      INSERT INTO daily_workdays (date, extra_miles, extra_trips, total_miles, status, updated_at)
      VALUES (?, ?, ?, ?, 'in_progress', CURRENT_TIMESTAMP)
      ON CONFLICT(date) DO UPDATE SET
        extra_miles = excluded.extra_miles,
        extra_trips = excluded.extra_trips,
        total_miles = ?,
        status = CASE WHEN daily_workdays.status IS NULL OR daily_workdays.status = 'none' THEN 'in_progress' ELSE daily_workdays.status END,
        updated_at = CURRENT_TIMESTAMP
    `);
    stmt.run(date, newExtra, JSON.stringify(trips), totalMiles, totalMiles);

    const updated = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    res.json(updated);
  } catch (error) {
    console.error('Error adding workday trip:', error);
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/workdays/trip/:date/:tripId', (req, res) => {
  try {
    const { date, tripId } = req.params;
    if (!date || !tripId) return res.status(400).json({ error: 'Fecha e ID de viaje son obligatorios' });

    const existing = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    if (!existing) {
      return res.json({ date, status: 'none', extra_miles: 0, extra_trips: '[]', total_miles: 0 });
    }

    let trips = [];
    if (existing.extra_trips) {
      try { trips = JSON.parse(existing.extra_trips); } catch (_) { trips = []; }
    }
    const prevExtra = Number(existing.extra_miles) || trips.reduce((sum, t) => sum + (Number(t.miles) || 0), 0);

    const filteredTrips = trips.filter((t, idx) => {
      if (String(tripId).startsWith('idx_')) {
        return `idx_${idx}` !== String(tripId);
      }
      return String(t.id) !== String(tripId);
    });

    const newExtra = Number(filteredTrips.reduce((sum, t) => sum + (Number(t.miles) || 0), 0).toFixed(1));
    const driveMiles = Number(existing.drive_miles) || 0;
    const returnMiles = Number(existing.return_miles) || 0;
    const baseMiles = (driveMiles + returnMiles > 0)
      ? (driveMiles + returnMiles)
      : Math.max(0, (Number(existing.total_miles) || 0) - prevExtra);
    const totalMiles = Number((baseMiles + newExtra).toFixed(1));
    const nextStatus = (!existing.start_time && filteredTrips.length === 0) ? 'none' : existing.status;

    db.prepare(`
      UPDATE daily_workdays SET
        extra_miles = ?,
        extra_trips = ?,
        total_miles = ?,
        status = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE date = ?
    `).run(newExtra, JSON.stringify(filteredTrips), totalMiles, nextStatus, date);

    const updated = db.prepare('SELECT * FROM daily_workdays WHERE date = ?').get(date);
    res.json(updated);
  } catch (error) {
    console.error('Error deleting workday trip:', error);
    res.status(500).json({ error: error.message });
  }
});

// 11. Settings
app.get('/api/settings', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM settings').all();
    const settings = {};
    for (const r of rows) {
      if (r.key === 'rate_card') {
        try {
          settings[r.key] = JSON.parse(r.value);
        } catch (e) {
          settings[r.key] = DEFAULT_RATE_CARD;
        }
      } else {
        settings[r.key] = r.value;
      }
    }
    if (!settings.rate_card) {
      settings.rate_card = DEFAULT_RATE_CARD;
    }
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/settings', (req, res) => {
  try {
    const updates = req.body;
    const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [k, v] of Object.entries(updates)) {
      if (k === 'rate_card' || typeof v === 'object') {
        stmt.run(k, JSON.stringify(v));
      } else {
        stmt.run(k, String(v));
      }
    }

    // Si se actualizó el rate_card, mantener sincronizadas las claves legacy
    if (updates.rate_card) {
      const card = normalizeRateCard(updates.rate_card);
      if (card.B003?.price != null) {
        stmt.run('base_rate', String(card.B003.price));
      }
      if (card.D20?.price != null) {
        stmt.run('bore_dw_bonus', String(card.D20.price));
      }
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 11a. Reset Rate Card to Factory Defaults
app.post('/api/settings/reset-rate-card', (req, res) => {
  try {
    const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    stmt.run('rate_card', JSON.stringify(DEFAULT_RATE_CARD));
    stmt.run('base_rate', '100.00');
    stmt.run('bore_dw_bonus', '30.00');
    stmt.run('footage_base', '300');
    stmt.run('footage_extra_rate', '25.00');
    res.json({ success: true, rate_card: DEFAULT_RATE_CARD });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 11b. Database Backup & Restore (Full SQLite Synchronization)
app.get('/api/backup/export', (req, res) => {
  try {
    const settings = db.prepare('SELECT * FROM settings').all();
    const orders = db.prepare('SELECT * FROM work_orders ORDER BY work_date ASC, id ASC').all();
    const photos = db.prepare('SELECT * FROM job_photos ORDER BY id ASC').all();
    const expenses = db.prepare('SELECT * FROM monthly_expenses ORDER BY expense_date ASC, id ASC').all();
    const sheets = db.prepare('SELECT * FROM dispatch_sheets ORDER BY id ASC').all();
    let week_receipts = [];
    try {
      week_receipts = db.prepare('SELECT * FROM week_receipts').all();
    } catch (e) {}
    let workdays = [];
    try {
      workdays = attachLegsToWorkdays(db.prepare('SELECT * FROM daily_workdays ORDER BY date ASC').all());
    } catch (e) {}

    const backup = {
      version: 2,
      app: 'Contabilidad XFinity',
      exported_at: new Date().toISOString(),
      counts: {
        orders: orders.length,
        photos: photos.length,
        expenses: expenses.length,
        sheets: sheets.length,
        settings: settings.length,
        week_receipts: week_receipts.length,
        workdays: workdays.length
      },
      settings,
      orders,
      photos,
      expenses,
      sheets,
      week_receipts,
      workdays
    };

    res.set('Content-Disposition', `attachment; filename="Respaldo_Contabilidad_Xfinity_${new Date().toISOString().split('T')[0]}.json"`);
    res.json(backup);
  } catch (error) {
    console.error('Error generating SQLite backup:', error);
    res.status(500).json({ error: error.message });
  }
});

function createDbBackupSnapshot() {
  try {
    const dbFile = path.join(__dirname, 'contabilidad.db');
    const bakFile = path.join(__dirname, 'contabilidad.db.bak');
    if (fs.existsSync(dbFile)) {
      fs.copyFileSync(dbFile, bakFile);
    }
  } catch (e) {
    console.warn('No se pudo crear snapshot de respaldo:', e.message);
  }
}

app.post('/api/backup/restore', (req, res) => {
  createDbBackupSnapshot();
  try {
    const payload = req.body;
    if (!payload || (typeof payload !== 'object')) {
      return res.status(400).json({ error: 'Formato de respaldo no válido o archivo corrupto' });
    }

    const ordersList = Array.isArray(payload) ? payload : (Array.isArray(payload.orders) ? payload.orders : null);
    if (!ordersList && !Array.isArray(payload.settings)) {
      return res.status(400).json({ error: 'El archivo no contiene órdenes ni ajustes válidos' });
    }

    const restoreTransaction = db.transaction((data) => {
      // 1. Settings
      if (Array.isArray(data.settings) && data.settings.length > 0) {
        const stmtSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
        for (const s of data.settings) {
          if (s && s.key) stmtSetting.run(String(s.key), String(s.value !== undefined ? s.value : ''));
        }
      }

      // 2. Photos & Orders (deleting photos first to satisfy foreign keys)
      if (ordersList) {
        db.prepare('DELETE FROM job_photos').run();
        db.prepare('DELETE FROM work_orders').run();

        const stmtOrder = db.prepare(`
          INSERT INTO work_orders (
            id, work_date, tech_id, job_id, address, is_priority, city, zip_code, phone,
            call_first, drop_footage, cable_type, bore_type, road_bore_ft, is_direct_bury, is_temp, obstacles,
            premise_access, neighbor_notice, raw_notes, rate_calculated, status,
            payment_status, created_at, updated_at, cancel_reason, manual_adjustment,
            adjustment_reason, whatsapp_shared, whatsapp_shared_at, latitude, longitude,
            route_order, visited_site, completed_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?
          )
        `);

        for (const o of ordersList) {
          stmtOrder.run(
            o.id || null,
            o.work_date || getLocalTodayStr(),
            o.tech_id || 'Javier (P0G1)',
            o.job_id || String(Date.now() + Math.floor(Math.random() * 1000)),
            o.address || '',
            o.is_priority ? 1 : 0,
            o.city || '',
            o.zip_code || '',
            o.phone || '',
            o.call_first ? 1 : 0,
            parseFloat(o.drop_footage) || 0,
            o.cable_type || 'RG-6',
            o.bore_type || 'N',
            parseFloat(o.road_bore_ft) || 0,
            o.is_direct_bury ? 1 : 0,
            o.is_temp ? 1 : 0,
            o.obstacles || 'N',
            o.premise_access || 'N',
            o.neighbor_notice || 'N',
            o.raw_notes || '',
            parseFloat(o.rate_calculated) || 0,
            o.status || 'Pendiente',
            o.payment_status || 'Pendiente',
            o.created_at || new Date().toISOString(),
            o.updated_at || new Date().toISOString(),
            o.cancel_reason || '',
            parseFloat(o.manual_adjustment) || 0,
            o.adjustment_reason || '',
            o.whatsapp_shared ? 1 : 0,
            o.whatsapp_shared_at || null,
            o.latitude ? parseFloat(o.latitude) : null,
            o.longitude ? parseFloat(o.longitude) : null,
            parseInt(o.route_order, 10) || 0,
            o.visited_site === null || o.visited_site === undefined ? null : (Number(o.visited_site) ? 1 : 0),
            o.completed_at || null
          );
        }

        // Job Photos
        if (Array.isArray(data.photos) && data.photos.length > 0) {
          const stmtPhoto = db.prepare(`
            INSERT INTO job_photos (id, work_order_id, filename, original_name, category, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `);
          for (const p of data.photos) {
            stmtPhoto.run(
              p.id || null,
              p.work_order_id,
              p.filename,
              p.original_name || p.filename,
              p.category || 'General',
              p.created_at || new Date().toISOString()
            );
          }
        }
      }

      // 3. Monthly Expenses
      if (Array.isArray(data.expenses)) {
        const RESTORE_PERSONAL_CATS = new Set([
          'Pago de Renta', 'Renta', 'Comida / Súper', 'Comida', 'Alimentación',
          'Auto Personal', 'Teléfono', 'Teléfono / Internet', 'Telefonía',
          'Salud y Médicos', 'Salud & Médicos', 'Otros Personal'
        ]);
        db.prepare('DELETE FROM monthly_expenses').run();
        const stmtExpense = db.prepare(`
          INSERT INTO monthly_expenses (id, month_key, expense_date, category, expense_type, description, amount, receipt_photo, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const e of data.expenses) {
          const cat = e.category || 'Combustible';
          const resolvedType = (e.expense_type === 'personal' || RESTORE_PERSONAL_CATS.has(cat)) ? 'personal' : (e.expense_type || 'business');
          stmtExpense.run(
            e.id || null,
            e.month_key || (e.expense_date ? e.expense_date.slice(0, 7) : getLocalTodayStr().slice(0, 7)),
            e.expense_date || getLocalTodayStr(),
            cat,
            resolvedType,
            e.description || '',
            parseFloat(e.amount) || 0,
            e.receipt_photo || null,
            e.created_at || new Date().toISOString(),
            e.updated_at || new Date().toISOString()
          );
        }
      }

      // 4. Dispatch Sheets
      if (Array.isArray(data.sheets)) {
        db.prepare('DELETE FROM dispatch_sheets').run();
        const stmtSheet = db.prepare(`
          INSERT INTO dispatch_sheets (id, sheet_date, filename, original_name, extracted_text, orders_count, notes, created_at, photo_data)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const sh of data.sheets) {
          stmtSheet.run(
            sh.id || null,
            sh.sheet_date || new Date().toISOString().split('T')[0],
            sh.filename || '',
            sh.original_name || '',
            sh.extracted_text || sh.ocr_raw_text || '',
            parseInt(sh.orders_count, 10) || 0,
            sh.notes || '',
            sh.created_at || new Date().toISOString(),
            sh.photo_data || null
          );
        }
      }

      // 5. Week Receipts (Comprobantes de Cierre Semanal y PDFs)
      if (Array.isArray(data.week_receipts)) {
        try {
          db.prepare('DELETE FROM week_receipts').run();
          const stmtReceipt = db.prepare(`
            INSERT OR REPLACE INTO week_receipts (week_key, receipt_photo, receipt_filename, audit_summary, updated_at)
            VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
          `);
          for (const r of data.week_receipts) {
            if (r && r.week_key) {
              stmtReceipt.run(
                r.week_key,
                r.receipt_photo || null,
                r.receipt_filename || null,
                r.audit_summary ? (typeof r.audit_summary === 'string' ? r.audit_summary : JSON.stringify(r.audit_summary)) : null,
                r.updated_at || null
              );
            }
          }
        } catch (e) {}
      }

      // 6. Daily Workdays & Mileage Log (IRS / 1099)
      if (Array.isArray(data.workdays)) {
        try {
          db.prepare('DELETE FROM workday_legs').run();
          db.prepare('DELETE FROM daily_workdays').run();
          const stmtWorkday = db.prepare(`
            INSERT OR REPLACE INTO daily_workdays (
              date, start_time, end_time, start_latitude, start_longitude, start_address,
              end_latitude, end_longitude, end_address, drive_miles, return_miles, extra_miles,
              total_miles, total_minutes, extra_trips, status, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
          `);
          for (const w of data.workdays) {
            if (w && w.date) {
              stmtWorkday.run(
                w.date,
                w.start_time || null,
                w.end_time || null,
                w.start_latitude ?? null,
                w.start_longitude ?? null,
                w.start_address || null,
                w.end_latitude ?? null,
                w.end_longitude ?? null,
                w.end_address || null,
                Number(w.drive_miles) || 0,
                Number(w.return_miles) || 0,
                Number(w.extra_miles) || 0,
                Number(w.total_miles) || 0,
                Number(w.total_minutes) || 0,
                typeof w.extra_trips === 'string' ? w.extra_trips : JSON.stringify(w.extra_trips || []),
                w.status || 'completed',
                w.updated_at || null
              );
              if (Array.isArray(w.legs)) {
                const stmtLeg = db.prepare(`
                  INSERT INTO workday_legs (work_date, seq, leg_type, from_label, to_label, from_lat, from_lng, to_lat, to_lng, order_id, miles, minutes, estimated, reason)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `);
                w.legs.forEach((leg, idx) => {
                  stmtLeg.run(
                    w.date,
                    Number(leg.seq) || (idx + 1),
                    leg.leg_type || 'route',
                    leg.from_label || null,
                    leg.to_label || null,
                    leg.from_lat ?? null,
                    leg.from_lng ?? null,
                    leg.to_lat ?? null,
                    leg.to_lng ?? null,
                    leg.order_id ?? null,
                    Number(leg.miles) || 0,
                    Math.round(Number(leg.minutes) || 0),
                    leg.estimated ? 1 : 0,
                    leg.reason || null
                  );
                });
              }
            }
          }
        } catch (e) {}
      }
    });

    restoreTransaction(payload);
    res.json({ success: true, count: ordersList ? ordersList.length : 0 });
  } catch (error) {
    console.error('Error restoring SQLite backup:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/backup/clear', (req, res) => {
  createDbBackupSnapshot();
  try {
    const clearTransaction = db.transaction(() => {
      db.prepare('DELETE FROM job_photos').run();
      db.prepare('DELETE FROM work_orders').run();
      db.prepare('DELETE FROM monthly_expenses').run();
      db.prepare('DELETE FROM dispatch_sheets').run();
      try { db.prepare('DELETE FROM week_receipts').run(); } catch (e) {}
      try { db.prepare('DELETE FROM workday_legs').run(); } catch (e) {}
      try { db.prepare('DELETE FROM daily_workdays').run(); } catch (e) {}
    });
    clearTransaction();
    // Eliminar también archivos físicos de fotos, tickets, hojas y recibos para no dejar huérfanos en disco
    purgeUploadsDirectory(uploadsDir);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 12. Dispatch Sheet Photo Scanner & OCR
app.post('/api/dispatch-sheets/scan', (req, res, next) => {
  uploadSheet.any()(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    next();
  });
}, async (req, res) => {
  try {
    const files = req.files || [];
    const mainFile = files.find(f => f.fieldname === 'sheetPhoto' || f.fieldname === 'sheet_photo') || 
                     files.find(f => f.fieldname !== 'ocrPhoto') || 
                     files[0];

    if (!mainFile) return res.status(400).json({ error: 'No se subió ninguna foto de hoja de despacho' });

    const ocrFile = files.find(f => f.fieldname === 'ocrPhoto');
    // Always use original mainFile for pristine Sharp Libvips OCR processing
    const ocrPath = mainFile.path;

    const sheetDate = req.body.sheetDate || req.body.sheet_date || getLocalTodayStr();
    const techId = req.body.techId || req.body.tech_id || 'Javier (P0G1)';

    // Run smart preprocessed OCR
    const { rawText, orders: parsedOrders } = await smartScanDispatchSheet(ocrPath, sheetDate, techId);

    // Clean up temporary OCR file if distinct from main file
    if (ocrFile && ocrFile.path !== mainFile.path) {
      try {
        if (fs.existsSync(ocrFile.path)) fs.unlinkSync(ocrFile.path);
      } catch (cleanErr) {
        console.warn('Could not remove temporary OCR file:', cleanErr);
      }
    }

    // Save record to dispatch_sheets table
    const relPath = path.join('sheets', mainFile.filename).replace(/\\/g, '/');
    const stmt = db.prepare(`
      INSERT INTO dispatch_sheets (sheet_date, filename, original_name, extracted_text, orders_count)
      VALUES (?, ?, ?, ?, ?)
    `);
    const result = stmt.run(sheetDate, relPath, mainFile.originalname, rawText, parsedOrders.length);

    res.json({
      sheetId: result.lastInsertRowid,
      filename: relPath,
      extractedText: rawText,
      ordersCount: parsedOrders.length,
      parsedOrders
    });
  } catch (err) {
    console.error('OCR scan error:', err);
    res.status(500).json({ error: err.message });
  }
});

// 13. Get all dispatch sheets history
app.get('/api/dispatch-sheets', (req, res) => {
  try {
    const sheets = db.prepare('SELECT * FROM dispatch_sheets ORDER BY sheet_date DESC, id DESC').all();

    // Include any physical sheet files in uploads/sheets that might not be in the database
    const linkedFilenames = new Set(sheets.map(s => path.basename(s.filename || '')));
    if (fs.existsSync(sheetsDir)) {
      const files = fs.readdirSync(sheetsDir);
      for (const file of files) {
        if (!linkedFilenames.has(file) && !file.startsWith('.') && file !== 'sample_sheet.jpg') {
          try {
            const stats = fs.statSync(path.join(sheetsDir, file));
            const fileDate = stats.mtime.toISOString().split('T')[0];
            sheets.push({
              id: null,
              sheet_date: fileDate,
              filename: `sheets/${file}`,
              original_name: file,
              extracted_text: '',
              orders_count: 0,
              created_at: stats.mtime.toISOString(),
              photo_data: null
            });
          } catch (_) {}
        }
      }
    }

    res.json(sheets);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 14. Delete dispatch sheet (restringido a coincidencias exactas dentro de uploads/sheets/)
app.delete('/api/dispatch-sheets/:id', (req, res) => {
  try {
    const idOrFilename = String(req.params.id || '').trim();
    let sheet = null;
    if (/^\d+$/.test(idOrFilename)) {
      sheet = db.prepare('SELECT * FROM dispatch_sheets WHERE id = ?').get(Number(idOrFilename));
    }
    if (!sheet) {
      const safeName = path.basename(idOrFilename);
      sheet = db
        .prepare('SELECT * FROM dispatch_sheets WHERE filename = ? OR filename = ? OR original_name = ?')
        .get(safeName, `sheets/${safeName}`, safeName);
    }

    if (sheet) {
      if (sheet.filename) safeUnlinkInUploads(path.join('sheets', path.basename(sheet.filename)));
      db.prepare('DELETE FROM dispatch_sheets WHERE id = ?').run(sheet.id);
    } else {
      const safeName = path.basename(idOrFilename);
      if (safeName && safeName !== '.' && safeName !== '..') {
        safeUnlinkInUploads(path.join('sheets', safeName));
      }
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Auto-lanzador y gestor del servidor AuraCore-AI local en puerto 3100
const auraDir = path.resolve(__dirname, '..', 'AuraCore-AI');
let auraChildProcess = null;

function startAuraCoreIfInstalled() {
  const serverPath = path.join(auraDir, 'src', 'server.js');
  if (!fs.existsSync(serverPath)) return;

  fetch('http://127.0.0.1:3100/api/health', { signal: AbortSignal.timeout(1200) })
    .then((r) => {
      if (r.ok) console.log('⚡ AuraCore-AI ya está respondiendo en http://127.0.0.1:3100');
    })
    .catch(() => {
      console.log('🚀 Iniciando AuraCore-AI automáticamente en segundo plano (puerto 3100)...');
      try {
        const { spawn } = require('child_process');
        auraChildProcess = spawn(process.execPath, ['src/server.js'], {
          cwd: auraDir,
          stdio: 'inherit',
          windowsHide: true,
          env: { ...process.env, PORT: '3100' }
        });
        auraChildProcess.on('error', (err) => {
          console.error('⚠️ Error en proceso AuraCore-AI:', err.message);
        });
      } catch (e) {
        console.error('⚠️ No se pudo iniciar AuraCore-AI:', e.message);
      }
    });
}

const killAuraChild = () => {
  if (auraChildProcess && !auraChildProcess.killed) {
    try { auraChildProcess.kill(); } catch {}
  }
};
process.on('exit', killAuraChild);
process.on('SIGINT', () => { killAuraChild(); process.exit(); });
process.on('SIGTERM', () => { killAuraChild(); process.exit(); });

// Same-origin proxy hacia AuraCore-AI local (protegido por PIN y límite de peticiones)
const EXPECTED_AURA_PIN_HASH = process.env.AURA_PIN_HASH || 'fbd73adcbe5f973909993cb06bf492fffddd4d36e6b1146506ea4e23817b2c84';
const auraRateMap = new Map();
const AURA_RATE_LIMIT_MAX = 30;
const AURA_RATE_WINDOW_MS = 60000;

app.use('/auracore', async (req, res) => {
  let normalizedPath = '/';
  try {
    normalizedPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch (_) {
    normalizedPath = String(req.url || '/');
  }
  if (normalizedPath.startsWith('/api/config/key') || normalizedPath.includes('/config/key')) {
    const addr = req.socket?.remoteAddress || '';
    const isLocal = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
    if (!isLocal) {
      return res.status(403).json({ ok: false, error: 'Configuración de API Key permitida únicamente desde localhost.' });
    }
  }

  // Permitir chequeo de salud (GET /api/health), pero exigir PIN en interacciones de IA
  const isHealthCheck = req.method === 'GET' && normalizedPath === '/api/health';
  if (!isHealthCheck) {
    const authHeader = String(req.headers['x-aura-auth'] || '').trim();
    if (authHeader !== EXPECTED_AURA_PIN_HASH) {
      return res.status(401).json({ ok: false, error: 'Autorización requerida: valida el PIN de Auracore IA en Ajustes.' });
    }

    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = auraRateMap.get(clientIp);
    if (!entry || now - entry.windowStart > AURA_RATE_WINDOW_MS) {
      auraRateMap.set(clientIp, { count: 1, windowStart: now });
    } else {
      entry.count += 1;
      if (entry.count > AURA_RATE_LIMIT_MAX) {
        return res.status(429).json({ ok: false, error: 'Límite de peticiones a Auracore IA alcanzado. Espera un minuto.' });
      }
    }
  }
  const targetUrl = `http://127.0.0.1:3100${req.url}`;
  const forwardRequest = async () => {
    return await fetch(targetUrl, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method === 'POST' || req.method === 'PUT' ? JSON.stringify(req.body || {}) : undefined,
      signal: AbortSignal.timeout(45000)
    });
  };

  try {
    let upstream;
    try {
      upstream = await forwardRequest();
    } catch (firstErr) {
      // Si el servidor apenas está arrancando, reintentar una vez tras 1.2s
      await new Promise((r) => setTimeout(r, 1200));
      upstream = await forwardRequest();
    }
    const bodyText = await upstream.text();
    res.status(upstream.status).set('Content-Type', upstream.headers.get('content-type') || 'application/json').send(bodyText);
  } catch (err) {
    res.status(502).json({ ok: false, error: 'AuraCore local (puerto 3100) no respondió: ' + err.message });
  }
});

// Serve frontend build if present
const clientDist = path.join(__dirname, 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use((req, res, next) => {
    if (req.path === '/' || req.path === '/index.html') {
      res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
    }
    next();
  });
  app.use(express.static(clientDist));
  app.use((req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Start Server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Servidor de Contabilidad Xfinity corriendo en http://localhost:${PORT}`);
  startAuraCoreIfInstalled();
});
