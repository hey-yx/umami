import path from 'node:path';
import { mapCnGeoResult, resolveCnLocation } from './cn-geo';

describe('cn-geo', () => {
  test('mapCnGeoResult maps Chinese provinces and municipalities to ISO-3166-2', () => {
    expect(mapCnGeoResult('浙江省', '杭州市')).toEqual({
      country: 'CN',
      region: 'CN-ZJ',
      city: '杭州市',
    });

    expect(mapCnGeoResult('北京市', '')).toEqual({
      country: 'CN',
      region: 'CN-BJ',
      city: '北京市',
    });

    expect(mapCnGeoResult('香港特别行政区', '香港')).toEqual({
      country: 'HK',
      region: undefined,
      city: '香港',
    });
  });

  test('resolveCnLocation resolves domestic IPs via ip2region_v4.xdb and skips non-CN IPs', async () => {
    const prevKey = process.env.AMAP_IP_API_KEY;
    const prevPath = process.env.IP2REGION_DB_PATH;
    delete process.env.AMAP_IP_API_KEY;
    process.env.IP2REGION_DB_PATH = path.resolve(process.cwd(), 'geo', 'ip2region_v4.xdb');

    try {
      const jh = await resolveCnLocation('183.131.147.1');
      expect(jh?.country).toBe('CN');
      expect(jh?.region).toBe('CN-ZJ');
      expect(jh?.city).toBeTruthy();

      const hz = await resolveCnLocation('223.5.5.5');
      expect(hz?.country).toBe('CN');
      expect(hz?.region).toBe('CN-ZJ');
      expect(hz?.city).toBeTruthy();

      const us = await resolveCnLocation('8.8.8.8');
      expect(us).toBeNull();
    } finally {
      if (prevKey !== undefined) process.env.AMAP_IP_API_KEY = prevKey;
      if (prevPath !== undefined) process.env.IP2REGION_DB_PATH = prevPath;
      else delete process.env.IP2REGION_DB_PATH;
    }
  });
});
