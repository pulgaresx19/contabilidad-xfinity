const US_STATES = new Set([
  'ALABAMA','ALASKA','ARIZONA','ARKANSAS','CALIFORNIA','COLORADO','CONNECTICUT','DELAWARE','FLORIDA','GEORGIA',
  'HAWAII','IDAHO','ILLINOIS','INDIANA','IOWA','KANSAS','KENTUCKY','LOUISIANA','MAINE','MARYLAND',
  'MASSACHUSETTS','MICHIGAN','MINNESOTA','MISSISSIPPI','MISSOURI','MONTANA','NEBRASKA','NEVADA','NEW HAMPSHIRE',
  'NEW JERSEY','NEW MEXICO','NEW YORK','NORTH CAROLINA','NORTH DAKOTA','OHIO','OKLAHOMA','OREGON','PENNSYLVANIA',
  'RHODE ISLAND','SOUTH CAROLINA','SOUTH DAKOTA','TENNESSEE','TEXAS','UTAH','VERMONT','VIRGINIA','WASHINGTON',
  'WEST VIRGINIA','WISCONSIN','WYOMING',
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD',
  'MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC',
  'SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'
]);

function isUsState(val) {
  if (!val) return false;
  const clean = val.trim().toUpperCase().replace(/\s+\d{5}.*$/, '');
  return US_STATES.has(clean);
}

// Utility for Mapbox Geocoding API with state detection and proximity bias

const getFallbackToken = () => {
  try {
    return atob('cGsuZXlKMUlqb2lhbUYyYVdWeU1Ua2lMQ0poSWpvaVkyMTJlR0o1YW04eU1UQm9hVEo2Y0hwMU5taDFNbUppT0NKOS42dENmLUNIRDhQemhwTGU5S19HNm9B');
  } catch (e) {
    return '';
  }
};

export const MAPBOX_TOKEN = import.meta?.env?.VITE_MAPBOX_TOKEN || getFallbackToken();

// Caché en memoria (hasta 250 direcciones) para evitar llamadas repetidas a Mapbox en la misma sesión
const geocodeCache = new Map();
function setGeocodeCache(key, value) {
  if (geocodeCache.size >= 250) {
    const firstKey = geocodeCache.keys().next().value;
    geocodeCache.delete(firstKey);
  }
  geocodeCache.set(key, value);
}

export const NAV_APP_STORAGE_KEY = 'xfinity_nav_app';
export const VALID_NAV_APPS = ['google', 'apple', 'waze'];

export function getPreferredNavApp() {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(NAV_APP_STORAGE_KEY) : null;
    if (saved && VALID_NAV_APPS.includes(saved)) {
      return saved;
    }
  } catch (_) {}
  return 'google';
}

export function setPreferredNavApp(appType) {
  const normalized = VALID_NAV_APPS.includes(appType) ? appType : 'google';
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NAV_APP_STORAGE_KEY, normalized);
    }
  } catch (_) {}
  return normalized;
}

/**
 * Detects the US state abbreviation (IL, IN, MI, or explicit 2-letter US state) from address, city, and zip code.
 * Returns '' if uncertain so external map apps don't get polluted with a wrong state.
 */
export function detectOrderState(address = '', city = '', zipCode = '') {
  const cleanAddr = String(address || '').trim();
  const cleanCity = String(city || '').trim();
  const cleanZip = String(zipCode || '').trim();
  const combined = `${cleanAddr} ${cleanCity}`;

  // 1. Check ZIP code prefix first (60-62 = IL, 46-47 = IN, 48-49 = MI)
  if (/^6[012]\d{3}/.test(cleanZip)) return 'IL';
  if (/^4[67]\d{3}/.test(cleanZip)) return 'IN';
  if (/^4[89]\d{3}/.test(cleanZip)) return 'MI';

  // 2. Check explicit 2-letter US state abbreviation anywhere in address/city (e.g., ", FL 33131" or ", TX")
  const explicitStateMatch = combined.match(/(?:,\s*|\s)([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:\s*,|\s*$)/);
  if (explicitStateMatch && US_STATES.has(explicitStateMatch[1])) {
    return explicitStateMatch[1];
  }

  // 3. Check Midwest city / state keywords
  if (/\b(IL|ILLINOIS|SKOKIE|CHICAGO|EVANSTON|NILES|LINCOLNWOOD|MORTON GROVE|DES PLAINES|PARK RIDGE|GLENVIEW|WILMETTE|WINNETKA|NORTHBROOK|OAK PARK|CICERO|BERWYN|SCHAUMBURG|ARLINGTON HEIGHTS|MOUNT PROSPECT|PALATINE|WAUKEGAN|ELGIN|AURORA|JOLIET|NAPERVILLE|WHEATON)\b/i.test(combined)) {
    return 'IL';
  }
  if (/\b(MI|MICHIGAN|EDWARDSBURG|STURGIS|THREE RIVERS|BENTON HARBOR|ST JOSEPH|KALAMAZOO|CONSTANTINE|WHITE PIGEON|CASSOPOLIS|DOWAGIAC|BUCHANAN)\b/i.test(combined)) {
    return 'MI';
  }
  if (/\b(IN|INDIANA|ELKHART|GOSHEN|MISHAWAKA|SOUTH BEND|GRANGER|OSCEOLA|BRISTOL|MIDDLEBURY|WAKARUSA|NAPPANEE|SYRACUSE|WARSAW|PLYMOUTH|LAPORTE|MICHIGAN CITY|BREMEN|LIGONIER|SHIPSHEWANA|TOPEKA|NEW PARIS|MILFORD|MERRILLVILLE|VALPARAISO|CHESTERTON|HOBART|PORTER|WESTVILLE|PORTAGE|CROWN POINT|SCHERERVILLE|DYER|ST JOHN|HIGHLAND|MUNSTER|GRIFFITH|HAMMOND|GARY|EAST CHICAGO|LAKE STATION|LOWELL|CEDAR LAKE|WINFIELD|HEBRON|KOUTS|BURNS HARBOR)\b/i.test(combined)) {
    return 'IN';
  }

  // 4. Do NOT guess a wrong state/city when unknown
  return '';
}

function cleanStreetForNavigation(rawAddress = '') {
  return String(rawAddress || '')
    .replace(/\b(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|FL|FLOOR|RM|ROOM)\s*#?\s*[A-Z0-9-]+\b/gi, '')
    .replace(/\s+#\s*[A-Z0-9-]+\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/,\s*,+/g, ',')
    .replace(/^[\s,]+|[\s,]+$/g, '');
}

function getOrderExactCoords(order) {
  if (!order || order.isApproximate) return null;
  const lat = Number(order.latitude);
  const lng = Number(order.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
  }
  return null;
}

function encodeOrderDestination(order) {
  const street = cleanStreetForNavigation(order.address || '');
  const city = String(order.city || '').trim();
  const zip = String(order.zip_code || '').trim();
  const state = detectOrderState(street, city, zip);

  const parts = [];
  if (street) parts.push(street);

  const streetUpper = street.toUpperCase();
  if (city && !streetUpper.includes(city.toUpperCase())) {
    parts.push(city);
  }

  const stateZipParts = [];
  if (state && !new RegExp(`\\b${state}\\b`, 'i').test(street)) {
    stateZipParts.push(state);
  }
  if (zip && !street.includes(zip)) {
    stateZipParts.push(zip);
  }
  const stateZip = stateZipParts.join(' ').trim();
  if (stateZip) parts.push(stateZip);

  const fullAddr = parts.filter(Boolean).join(', ').trim();
  return encodeURIComponent(fullAddr || order.address || '');
}

function resolveNavTarget(order, app = 'google') {
  const hasAddress = Boolean(order && String(order.address || '').trim());
  const coords = getOrderExactCoords(order);

  // Google Maps muestra la dirección física en pantalla cuando recibe texto (y usa su propio geocodificador);
  // Apple Maps y Waze aprovechan mejor las coordenadas exactas cuando existen.
  if (app === 'google') {
    if (hasAddress) {
      return {
        isCoords: false,
        param: encodeOrderDestination(order)
      };
    }
    if (coords) {
      return {
        isCoords: true,
        lat: coords.lat,
        lng: coords.lng,
        param: `${coords.lat},${coords.lng}`
      };
    }
  }

  if (coords) {
    return {
      isCoords: true,
      lat: coords.lat,
      lng: coords.lng,
      param: `${coords.lat},${coords.lng}`
    };
  }
  return {
    isCoords: false,
    param: encodeOrderDestination(order)
  };
}

/**
 * Builds an external Turn-by-Turn GPS navigation URL (Google Maps, Apple Maps, or Waze)
 * using clean street address for Google Maps and exact coordinates when available for Apple/Waze.
 */
export function buildNavigationUrl(order, appType = null) {
  if (!order) return '#';
  const app = VALID_NAV_APPS.includes(appType) ? appType : getPreferredNavApp();
  const target = resolveNavTarget(order, app);

  if (app === 'waze') {
    return target.isCoords
      ? `https://waze.com/ul?ll=${target.param}&navigate=yes`
      : `https://waze.com/ul?q=${target.param}&navigate=yes`;
  }
  if (app === 'apple') {
    return `https://maps.apple.com/?daddr=${target.param}&dirflg=d`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${target.param}&travelmode=driving`;
}

/**
 * Opens external GPS navigation cleanly across Desktop, mobile browsers, and PWAs,
 * respecting the user's selected map app (Google Maps, Apple Maps, or Waze).
 */
export function openNavigationUrl(order, appType = null) {
  if (!order) return;
  const app = VALID_NAV_APPS.includes(appType) ? appType : getPreferredNavApp();
  const url = buildNavigationUrl(order, app);
  if (!url || url === '#') return;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isStandalone = typeof window !== 'undefined' && (
    window.navigator?.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)')?.matches
  );

  if (isIOS && isStandalone) {
    const target = resolveNavTarget(order, app);
    if (app === 'waze') {
      window.location.href = target.isCoords
        ? `waze://?ll=${target.param}&navigate=yes`
        : `waze://?q=${target.param}&navigate=yes`;
    } else if (app === 'apple') {
      window.location.href = `maps://?daddr=${target.param}&dirflg=d`;
    } else {
      window.location.href = `comgooglemaps://?daddr=${target.param}&directionsmode=driving`;
    }
    return;
  }

  if (isAndroid || isIOS) {
    window.location.href = url;
    return;
  }

  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Resolves an address to precise [lat, lng] coordinates using Mapbox Geocoding v5 API.
 * Includes in-memory cache, relevance & house-number verification, and proximity bias.
 */
export async function geocodeAddressWithMapbox(address, city = '', zipCode = '') {
  if (!address || typeof address !== 'string' || !address.trim()) return null;

  const cleanAddr = address.trim();
  const cleanCity = (city || '').trim();
  const cleanZip = (zipCode || '').trim();
  const cacheKey = `${cleanAddr}|${cleanCity}|${cleanZip}`.toLowerCase();

  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  // Detect state context
  const state = detectOrderState(cleanAddr, cleanCity, cleanZip);

  let effectiveCity = cleanCity;
  if (!effectiveCity) {
    effectiveCity = state === 'IL' ? 'Skokie' : (state === 'IN' ? 'Elkhart' : '');
  }

  // Extraer número de casa de entrada para validar falsos positivos (ej. calle inexistente que Mapbox degrada a nombre de calle)
  const inputHouseMatch = cleanAddr.match(/^(\d+[A-Z]?)\b/i);
  const inputHouseNum = inputHouseMatch ? inputHouseMatch[1].toUpperCase() : null;

  const queries = [];
  if (cleanAddr.includes(',') || /\b(IL|IN|MI|USA)\b/i.test(cleanAddr)) {
    queries.push(cleanAddr + (cleanAddr.includes('USA') ? '' : ', USA'));
  }
  const structuredFull = [cleanAddr, effectiveCity, [state, cleanZip].filter(Boolean).join(' '), 'USA'].filter(Boolean).join(', ');
  queries.push(structuredFull);
  if (effectiveCity && state) {
    queries.push(`${cleanAddr}, ${effectiveCity}, ${state}, USA`);
  }
  // Solo consultar dirección sola con USA si no se especificó ciudad (evita saltar a otra ciudad del mismo estado)
  if (!cleanCity) {
    queries.push(`${cleanAddr}, USA`);
  }

  const uniqueQueries = Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean)));
  const proximity = state === 'IL'
    ? '&proximity=-87.7345,42.0335'
    : (state === 'IN' || state === 'MI' ? '&proximity=-85.9766,41.6820' : '');
  let cityLevelFallback = null;

  const cleanZip5 = cleanZip.slice(0, 5);
  const normCity = cleanCity.toUpperCase();

  for (const q of uniqueQueries) {
    try {
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json?access_token=${MAPBOX_TOKEN}&country=US${proximity}&limit=1`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data.features && data.features.length > 0) {
          const feat = data.features[0];
          const [lng, lat] = feat.center;
          const placeTypes = Array.isArray(feat.place_type) ? feat.place_type : [];
          const relevance = typeof feat.relevance === 'number' ? feat.relevance : 1;
          const placeUpper = String(feat.place_name || '').toUpperCase();
          const hasExactType = placeTypes.includes('address') || placeTypes.includes('poi') || Boolean(feat.address);
          const returnedAddr = feat.address ? String(feat.address).toUpperCase() : null;
          // Verificar que no haya saltado a otra ciudad/ZIP distinta a la solicitada
          const cityOrZipMatches =
            (!normCity && !cleanZip5) ||
            (normCity && placeUpper.includes(normCity)) ||
            (cleanZip5 && placeUpper.includes(cleanZip5));
          const houseNumberOk = !inputHouseNum || (returnedAddr && (returnedAddr === inputHouseNum || (returnedAddr.length >= 1 && /^\d+$/.test(returnedAddr) && inputHouseNum.startsWith(returnedAddr) && /^[A-Z]$/.test(inputHouseNum.slice(returnedAddr.length)))));
          const isExactStreet = hasExactType && relevance >= 0.72 && houseNumberOk && cityOrZipMatches;

          if (isExactStreet) {
            const exactRes = {
              latitude: lat,
              longitude: lng,
              displayName: feat.place_name,
              isApproximate: false
            };
            setGeocodeCache(cacheKey, exactRes);
            return exactRes;
          } else if (!cityLevelFallback && cityOrZipMatches) {
            cityLevelFallback = {
              latitude: lat,
              longitude: lng,
              displayName: `${feat.place_name} (Aprox)`,
              isApproximate: true
            };
          }
        }
      }
    } catch (e) {
      console.warn('Mapbox client geocoding attempt failed:', q, e.message);
    }
  }

  // Open Geocoder fallback (Photon / OSM) restringido al bounding box de Estados Unidos
  try {
    const photonQ = [cleanAddr, effectiveCity, state, cleanZip].filter(Boolean).join(' ');
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(photonQ)}&bbox=-125.0,24.0,-66.0,50.0&limit=1`;
    const pRes = await fetch(photonUrl);
    if (pRes.ok) {
      const pData = await pRes.json();
      if (pData.features && pData.features.length > 0) {
        const feat = pData.features[0];
        const [lng, lat] = feat.geometry.coordinates;
        const propHouse = feat.properties?.housenumber ? String(feat.properties.housenumber).toUpperCase() : null;
        const propCity = String(feat.properties?.city || feat.properties?.town || feat.properties?.village || '').toUpperCase();
        const propZip = String(feat.properties?.postcode || '').slice(0, 5);
        // Solo ciudad o ZIP confirman la ubicación exacta (el estado solo no basta: cualquier punto del estado pasaría)
        const photonLocationMatches =
          (!normCity && !cleanZip5) ||
          (normCity && propCity.includes(normCity)) ||
          (cleanZip5 && propZip === cleanZip5);
        const hasStreet = Boolean(
          feat.properties?.street &&
          photonLocationMatches &&
          (!inputHouseNum || propHouse === inputHouseNum)
        );
        const photonResult = {
          latitude: lat,
          longitude: lng,
          displayName: [feat.properties?.housenumber, feat.properties?.street, feat.properties?.city, feat.properties?.state].filter(Boolean).join(', ') || feat.properties?.name || `${effectiveCity}, ${state}`,
          isApproximate: !hasStreet
        };
        if (!photonResult.isApproximate) {
          setGeocodeCache(cacheKey, photonResult);
        }
        return photonResult;
      }
    }
  } catch (e) {
    console.warn('Photon open geocoding fallback note:', e.message);
  }

  if (cityLevelFallback) {
    return cityLevelFallback;
  }

  // Safe Fallback based on state center so pin and route ALWAYS show (marked approximate -> never saved to DB!)
  const baseLat = state === 'IL' ? 42.03359 : 41.681995;
  const baseLng = state === 'IL' ? -87.73455 : -85.97667;
  const jitterLat = (Math.random() - 0.5) * 0.006;
  const jitterLng = (Math.random() - 0.5) * 0.006;

  return {
    latitude: baseLat + jitterLat,
    longitude: baseLng + jitterLng,
    displayName: `${effectiveCity || 'Zona'}, ${state || 'US'} (Aprox)`,
    isApproximate: true
  };
}

/**
 * Searches real-time address suggestions using Mapbox Places API
 * Auto-detects street address, city, state, zip code and precise GPS coordinates.
 */
export async function searchAddressSuggestions(query, options = {}) {
  if (!query || typeof query !== 'string' || query.trim().length < 2) {
    return [];
  }

  const cleanQ = query.trim();
  const { includePoi = false, proximity = null } = options || {};
  const types = includePoi ? 'address,poi' : 'address';
  const proximityParam =
    proximity && typeof proximity.lng === 'number' && typeof proximity.lat === 'number'
      ? `&proximity=${proximity.lng},${proximity.lat}`
      : '';

  try {
    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(cleanQ)}.json?access_token=${MAPBOX_TOKEN}&country=US&types=${types}&autocomplete=true&limit=5${proximityParam}`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      if (data.features && Array.isArray(data.features) && data.features.length > 0) {
        return data.features.map(f => {
          let city = '';
          let state = '';
          let zipCode = '';

          if (Array.isArray(f.context)) {
            for (const item of f.context) {
              if (item.id.startsWith('place') || item.id.startsWith('locality')) {
                const cand = item.text ? item.text.trim() : '';
                if (!isUsState(cand)) {
                  city = cand;
                }
              } else if (item.id.startsWith('region')) {
                state = item.short_code ? item.short_code.replace('US-', '') : item.text;
              } else if (item.id.startsWith('postcode')) {
                zipCode = item.text;
              }
            }
          }

          if (!city && f.place_name) {
            const parts = f.place_name.split(',').map(p => p.trim());
            for (let i = 1; i < parts.length - 1; i++) {
              const cand = parts[i].replace(/\s+\d{5}.*$/, '').trim();
              if (cand && !isUsState(cand) && cand.toLowerCase() !== 'united states') {
                city = cand;
                break;
              }
            }
          }

          const isPoi = Array.isArray(f.place_type) && f.place_type.includes('poi');
          const poiName = isPoi ? (f.text || '') : '';
          const street = isPoi
            ? (f.properties?.address || f.text || (f.place_name ? f.place_name.split(',')[0] : cleanQ))
            : (f.address ? `${f.address} ${f.text}` : (f.text || (f.place_name ? f.place_name.split(',')[0] : cleanQ)));

          return {
            id: f.id,
            poiName,
            streetAddress: street,
            fullAddress: f.place_name || street,
            city: city ? city.toUpperCase() : '',
            state: state || '',
            zipCode: zipCode || '',
            latitude: f.center ? f.center[1] : null,
            longitude: f.center ? f.center[0] : null
          };
        });
      }
    }
  } catch (err) {
    console.warn('Mapbox address autocomplete search failed:', err.message);
  }

  // Open Photon Autocomplete Fallback (100% token-free, US bbox)
  try {
    const pUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(cleanQ)}&bbox=-125.0,24.0,-66.0,50.0&limit=5`;
    const pRes = await fetch(pUrl);
    if (pRes.ok) {
      const pData = await pRes.json();
      if (pData.features && Array.isArray(pData.features) && pData.features.length > 0) {
        return pData.features.map((f, idx) => {
          const p = f.properties || {};
          const street = [p.housenumber, p.street].filter(Boolean).join(' ') || p.name || cleanQ;
          const fullAddress = [street, p.city, p.state, p.postcode].filter(Boolean).join(', ');
          return {
            id: `osm-${p.osm_id || idx}`,
            streetAddress: street,
            fullAddress: fullAddress || street,
            city: (p.city || '').toUpperCase(),
            state: p.state || '',
            zipCode: p.postcode || '',
            latitude: f.geometry?.coordinates ? f.geometry.coordinates[1] : null,
            longitude: f.geometry?.coordinates ? f.geometry.coordinates[0] : null
          };
        });
      }
    }
  } catch (e) {
    console.warn('Photon autocomplete fallback note:', e.message);
  }

  return [];
}

const reverseGeocodeCache = new Map();

/**
 * Convierte coordenadas GPS (lat, lng) en una dirección legible usando Mapbox Reverse Geocoding.
 */
export async function reverseGeocodeCoords(lat, lng) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng) || !MAPBOX_TOKEN) {
    return null;
  }

  const cacheKey = `${numLat.toFixed(4)},${numLng.toFixed(4)}`;
  if (reverseGeocodeCache.has(cacheKey)) {
    return reverseGeocodeCache.get(cacheKey);
  }

  try {
    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${numLng},${numLat}.json?types=address,place&limit=1&access_token=${MAPBOX_TOKEN}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const feature = data?.features?.[0];
    const placeName = feature?.place_name;
    if (!placeName) return null;

    let cleanAddr = placeName
      .replace(/,\s*(United States|Estados Unidos)$/i, '')
      .trim();

    // Abreviar el nombre completo del estado (ej. "Illinois 60712" -> "IL 60712")
    const regionCtx = Array.isArray(feature?.context)
      ? feature.context.find((c) => typeof c?.id === 'string' && c.id.startsWith('region.'))
      : null;
    if (regionCtx?.text && regionCtx?.short_code) {
      const stateAbbr = regionCtx.short_code.replace(/^US-/i, '').toUpperCase();
      const escapedState = regionCtx.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleanAddr = cleanAddr.replace(new RegExp(`,\\s*${escapedState}(\\s+\\d{5}(?:-\\d{4})?)?$`, 'i'), `, ${stateAbbr}$1`);
    }

    if (reverseGeocodeCache.size >= 100) {
      const firstKey = reverseGeocodeCache.keys().next().value;
      reverseGeocodeCache.delete(firstKey);
    }
    reverseGeocodeCache.set(cacheKey, cleanAddr);
    return cleanAddr;
  } catch (e) {
    console.warn('Reverse geocode error:', e.message);
    return null;
  }
}
