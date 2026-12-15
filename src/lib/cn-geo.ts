import path from 'node:path';
import { Ip2RegionSearcher } from './ip2region';

export interface GeoLocationResult {
  country?: string;
  region?: string;
  city?: string;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 4096;
const AMAP_TIMEOUT_MS = 2500;

const IP2REGION_SYMBOL = Symbol.for('umami.ip2region');
const CN_GEO_CACHE_SYMBOL = Symbol.for('umami.cnGeoCache');

const MUNICIPALITIES = new Set(['北京市', '上海市', '天津市', '重庆市']);

const SUFFIXES = [
  '特别行政区',
  '维吾尔自治区',
  '回族自治区',
  '壮族自治区',
  '自治区',
  '省',
  '市',
  '地区',
  '盟',
];

const PROVINCE_TO_ISO: Record<string, string> = {
  安徽: 'CN-AH',
  北京: 'CN-BJ',
  重庆: 'CN-CQ',
  福建: 'CN-FJ',
  广东: 'CN-GD',
  甘肃: 'CN-GS',
  广西: 'CN-GX',
  贵州: 'CN-GZ',
  河南: 'CN-HA',
  湖北: 'CN-HB',
  河北: 'CN-HE',
  海南: 'CN-HI',
  黑龙江: 'CN-HL',
  湖南: 'CN-HN',
  吉林: 'CN-JL',
  江苏: 'CN-JS',
  江西: 'CN-JX',
  辽宁: 'CN-LN',
  内蒙古: 'CN-NM',
  宁夏: 'CN-NX',
  青海: 'CN-QH',
  四川: 'CN-SC',
  山东: 'CN-SD',
  上海: 'CN-SH',
  陕西: 'CN-SN',
  山西: 'CN-SX',
  天津: 'CN-TJ',
  新疆: 'CN-XJ',
  西藏: 'CN-XZ',
  云南: 'CN-YN',
  浙江: 'CN-ZJ',
};

const SPECIAL_REGION_COUNTRY: Record<string, string> = {
  香港: 'HK',
  澳门: 'MO',
  台湾: 'TW',
};

export function normalizeCnArea(name: string): string {
  let s = String(name || '').trim();
  if (!s) {
    return '';
  }
  for (const suffix of SUFFIXES) {
    if (s.endsWith(suffix) && s.length > suffix.length) {
      s = s.slice(0, -suffix.length);
      break;
    }
  }
  return s.trim();
}

export function mapCnGeoResult(province: string, city: string): GeoLocationResult | null {
  const pro = String(province || '').trim();
  let cty = String(city || '').trim();

  if (!cty && MUNICIPALITIES.has(pro)) {
    cty = pro;
  }

  const normPro = normalizeCnArea(pro);
  const normCity = normalizeCnArea(cty);

  const specialCountry = SPECIAL_REGION_COUNTRY[normPro] || SPECIAL_REGION_COUNTRY[normCity];
  if (specialCountry) {
    return {
      country: specialCountry,
      region: undefined,
      city: cty || pro || undefined,
    };
  }

  const regionIso = PROVINCE_TO_ISO[normPro];
  if (!regionIso && !cty) {
    return null;
  }

  return {
    country: 'CN',
    region: regionIso,
    city: cty || undefined,
  };
}

function getCache(): Map<string, { expiresAt: number; value: GeoLocationResult | null }> {
  const g = globalThis as Record<symbol, any>;
  if (!g[CN_GEO_CACHE_SYMBOL]) {
    g[CN_GEO_CACHE_SYMBOL] = new Map();
  }
  return g[CN_GEO_CACHE_SYMBOL];
}

function getSearcher(): Ip2RegionSearcher {
  const g = globalThis as Record<symbol, any>;
  const dbPath =
    process.env.IP2REGION_DB_PATH || path.resolve(process.cwd(), 'geo', 'ip2region_v4.xdb');
  if (!g[IP2REGION_SYMBOL] || g[IP2REGION_SYMBOL].path !== dbPath) {
    g[IP2REGION_SYMBOL]?.searcher?.close();
    g[IP2REGION_SYMBOL] = {
      path: dbPath,
      searcher: new Ip2RegionSearcher(dbPath),
    };
  }
  return g[IP2REGION_SYMBOL].searcher;
}

async function queryAmap(ip: string, apiKey: string): Promise<GeoLocationResult | null> {
  const url = `https://restapi.amap.com/v3/ip?ip=${encodeURIComponent(ip)}&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(AMAP_TIMEOUT_MS),
  });
  if (!res.ok) {
    return null;
  }
  const data = (await res.json()) as {
    status?: string;
    province?: string | unknown[];
    city?: string | unknown[];
  };
  if (String(data?.status || '') !== '1') {
    return null;
  }
  const pro = typeof data.province === 'string' ? data.province.trim() : '';
  const city = typeof data.city === 'string' ? data.city.trim() : '';
  if (!pro && !city) {
    return null;
  }
  return mapCnGeoResult(pro, city);
}

function queryIp2Region(ip: string): GeoLocationResult | null {
  const raw = getSearcher().search(ip);
  if (!raw) {
    return null;
  }
  const parts = raw.split('|').map(part => {
    const p = part.trim();
    return p === '0' ? '' : p;
  });

  const country = parts[0] || '';
  const pro = parts[1] || '';
  const city = parts[2] || '';
  const cc = (parts[4] || '').toUpperCase();

  const isChina =
    country === '中国' ||
    cc === 'CN' ||
    cc === 'HK' ||
    cc === 'TW' ||
    cc === 'MO' ||
    Boolean(SPECIAL_REGION_COUNTRY[normalizeCnArea(pro)]) ||
    Boolean(SPECIAL_REGION_COUNTRY[normalizeCnArea(city)]);

  if (!isChina) {
    return null;
  }

  return mapCnGeoResult(pro, city);
}

export async function resolveCnLocation(ip: string): Promise<GeoLocationResult | null> {
  const cleanIp = ip.replace(/^::ffff:/i, '').trim();
  if (!cleanIp) {
    return null;
  }

  const now = Date.now();
  const cache = getCache();
  const cached = cache.get(cleanIp);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  let result: GeoLocationResult | null = null;
  const amapKey = process.env.AMAP_IP_API_KEY?.trim();

  if (amapKey) {
    try {
      result = await queryAmap(cleanIp, amapKey);
    } catch {
      result = null;
    }
  }

  if (!result) {
    try {
      result = queryIp2Region(cleanIp);
    } catch {
      result = null;
    }
  }

  if (result) {
    if (cache.size >= CACHE_MAX_ENTRIES) {
      for (const [k, v] of cache) {
        if (v.expiresAt <= now) {
          cache.delete(k);
        }
      }
      if (cache.size >= CACHE_MAX_ENTRIES) {
        cache.clear();
      }
    }
    cache.set(cleanIp, { expiresAt: now + CACHE_TTL_MS, value: result });
  }

  return result;
}
