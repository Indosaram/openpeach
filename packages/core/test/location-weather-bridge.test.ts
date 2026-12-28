import { describe, expect, test } from 'bun:test';
import {
  createLocationWeatherBridge,
  createMockBusLocationWeatherBridge,
  DEFAULT_WEATHER_FIXTURES,
  LOCATION_HOST_CHANNEL,
  LOCATION_PRESETS,
  LOCATION_WEATHER_CONTRACT_VERSION,
  validateCoordinates,
  WEATHER_HOST_CHANNEL,
  type MockBridgeBusLocationAdapter,
} from '../src/location-weather-bridge.ts';
import {
  createDefaultOpenPeachHostImports,
  OPENPEACH_HOST_DEFAULT_FUNCTIONS,
} from '../src/swiftwasm-runtime.ts';

describe('CoreLocation / WeatherKit host-bridge contract', () => {
  test('registers location_query and weather_query in OPENPEACH_HOST_DEFAULT_FUNCTIONS', () => {
    expect(OPENPEACH_HOST_DEFAULT_FUNCTIONS).toContain(LOCATION_HOST_CHANNEL);
    expect(OPENPEACH_HOST_DEFAULT_FUNCTIONS).toContain(WEATHER_HOST_CHANNEL);
    const imports = createDefaultOpenPeachHostImports();
    expect(typeof imports.location_query).toBe('function');
    expect(typeof imports.weather_query).toBe('function');
    expect(imports.location_query()).toBe(0);
    expect(imports.weather_query()).toBe(0);
  });

  test('resolves deterministic Tokyo Chiyoda-ku placemark for (35.6940, 139.7536)', () => {
    const bridge = createLocationWeatherBridge();
    const res = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 35.6940,
      longitude: 139.7536,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.contractVersion).toBe(LOCATION_WEATHER_CONTRACT_VERSION);
    expect(res.placemarks).toBeDefined();
    expect(res.placemarks!.length).toBe(1);
    const placemark = res.placemarks![0];
    expect(placemark.locality).toBe('千代田区');
    expect(placemark.administrativeArea).toBe('東京都');
    expect(placemark.country).toBe('日本');
    expect(placemark.isoCountryCode).toBe('JP');
    expect(placemark.timeZoneIdentifier).toBe('Asia/Tokyo');
  });

  test('resolves deterministic Seoul Seongdong-gu placemark for (37.5634, 127.0369)', () => {
    const bridge = createLocationWeatherBridge();
    const res = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 37.5634,
      longitude: 127.0369,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.placemarks).toBeDefined();
    expect(res.placemarks!.length).toBe(1);
    const placemark = res.placemarks![0];
    expect(placemark.locality).toBe('성동구');
    expect(placemark.administrativeArea).toBe('서울특별시');
    expect(placemark.country).toBe('대한민국');
    expect(placemark.isoCountryCode).toBe('KR');
    expect(placemark.timeZoneIdentifier).toBe('Asia/Seoul');
  });

  test('resolves deterministic Cupertino placemark for (37.3349, -122.0090)', () => {
    const bridge = createLocationWeatherBridge();
    const res = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 37.3349,
      longitude: -122.0090,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const placemark = res.placemarks![0];
    expect(placemark.locality).toBe('Cupertino');
    expect(placemark.administrativeArea).toBe('CA');
    expect(placemark.isoCountryCode).toBe('US');
    expect(placemark.timeZoneIdentifier).toBe('America/Los_Angeles');
  });

  test('returns clean INVALID_COORDINATES error without crash for out-of-range (999, 999) and NaN coords', () => {
    const bridge = createLocationWeatherBridge();

    const outOfRange = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: 999,
      longitude: 999,
    });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) {
      expect(outOfRange.code).toBe('INVALID_COORDINATES');
      expect(outOfRange.error.length).toBeGreaterThan(0);
    }

    const weatherOutOfRange = bridge.weatherQuery({
      op: 'weather',
      latitude: 999,
      longitude: 999,
    });
    expect(weatherOutOfRange.ok).toBe(false);
    if (!weatherOutOfRange.ok) {
      expect(weatherOutOfRange.code).toBe('INVALID_COORDINATES');
    }

    const nanLat = bridge.locationQuery({
      op: 'reverseGeocode',
      latitude: Number.NaN,
      longitude: 139.7536,
    });
    expect(nanLat.ok).toBe(false);
    if (!nanLat.ok) {
      expect(nanLat.code).toBe('INVALID_COORDINATES');
    }

    const nanLng = bridge.weatherQuery({
      op: 'weather',
      latitude: 35.6940,
      longitude: Number.NaN,
    });
    expect(nanLng.ok).toBe(false);
    if (!nanLng.ok) {
      expect(nanLng.code).toBe('INVALID_COORDINATES');
    }

    expect(validateCoordinates(999, 999).valid).toBe(false);
    expect(validateCoordinates(Number.NaN, 0).valid).toBe(false);
    expect(validateCoordinates(0, Number.POSITIVE_INFINITY).valid).toBe(false);
    expect(validateCoordinates(-90.1, 0).valid).toBe(false);
    expect(validateCoordinates(0, 180.1).valid).toBe(false);
    expect(validateCoordinates(null, 127.0369).valid).toBe(false);
  });

  test('returns deterministic WeatherKit fixture payloads and supports custom fixture injection', () => {
    const bridge = createLocationWeatherBridge({ defaultPreset: 'tokyo' });
    const tokyoWeather = bridge.weatherQuery({
      op: 'weather',
      latitude: 35.6940,
      longitude: 139.7536,
    });
    expect(tokyoWeather.ok).toBe(true);
    if (!tokyoWeather.ok) return;
    expect(tokyoWeather.weather.presetId).toBe('tokyo');
    expect(tokyoWeather.weather.currentWeather.temperatureC).toBe(
      DEFAULT_WEATHER_FIXTURES.tokyo.currentWeather.temperatureC
    );
    expect(tokyoWeather.weather.hourlyForecast.length).toBe(24);
    expect(tokyoWeather.weather.dailyForecast.length).toBe(7);

    // Custom fixture injection for deterministic conformance overrides
    bridge.setWeatherFixture?.('seoul', {
      ...DEFAULT_WEATHER_FIXTURES.seoul,
      currentWeather: {
        ...DEFAULT_WEATHER_FIXTURES.seoul.currentWeather,
        temperatureC: 12,
        condition: 'rain',
        symbolName: 'cloud.rain.fill',
      },
    });
    const seoulWeather = bridge.weatherQuery({
      op: 'weather',
      latitude: 37.5634,
      longitude: 127.0369,
    });
    expect(seoulWeather.ok).toBe(true);
    if (!seoulWeather.ok) return;
    expect(seoulWeather.weather.presetId).toBe('seoul');
    expect(seoulWeather.weather.currentWeather.temperatureC).toBe(12);
    expect(seoulWeather.weather.currentWeather.symbolName).toBe('cloud.rain.fill');
  });

  test('connects MockBridgeBus GPS overrides and location permission state cleanly', () => {
    let mockLocation: { latitude: number; longitude: number; altitude?: number } | null = {
      latitude: 35.6940,
      longitude: 139.7536,
      altitude: 16,
    };
    let mockPerm: 'granted' | 'denied' | 'undetermined' = 'granted';
    const recorded: Array<{ module: string; method: string; status: string }> = [];

    const mockBus: MockBridgeBusLocationAdapter = {
      getLocationOverride: () => mockLocation,
      getPermission: () => mockPerm,
      recordCall: (entry) => {
        recorded.push({ module: entry.module, method: entry.method, status: entry.status });
      },
    };

    const bridge = createMockBusLocationWeatherBridge(mockBus);

    // Tokyo initially
    const cur1 = bridge.locationQuery({ op: 'current' });
    expect(cur1.ok).toBe(true);
    if (cur1.ok) {
      expect(cur1.location?.latitude).toBe(35.6940);
      expect(cur1.location?.longitude).toBe(139.7536);
    }

    // Switch Mock Control Panel GPS to Seoul
    mockLocation = { latitude: 37.5634, longitude: 127.0369, altitude: 24 };
    const cur2 = bridge.locationQuery({ op: 'current' });
    expect(cur2.ok).toBe(true);
    if (cur2.ok) {
      expect(cur2.location?.latitude).toBe(37.5634);
      expect(cur2.location?.longitude).toBe(127.0369);
    }

    // Deny location permission -> clean LOCATION_DENIED error
    mockPerm = 'denied';
    const denied = bridge.locationQuery({ op: 'current' });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.code).toBe('LOCATION_DENIED');
    }

    expect(recorded.length).toBe(3);
    expect(LOCATION_PRESETS.map((p) => p.id)).toEqual(['tokyo', 'seoul', 'cupertino']);
  });

  test('STALE-1 regression: clearing MockBridgeBus GPS override to null reverts to default Tokyo preset', () => {
    let mockLocation: { latitude: number; longitude: number; altitude?: number } | null = {
      latitude: 37.5634,
      longitude: 127.0369,
      altitude: 24,
    };
    const mockBus: MockBridgeBusLocationAdapter = {
      getLocationOverride: () => mockLocation,
      getPermission: () => 'granted',
    };

    const bridge = createMockBusLocationWeatherBridge(mockBus);

    // Override active -> Seoul
    const overridden = bridge.locationQuery({ op: 'current' });
    expect(overridden.ok).toBe(true);
    if (overridden.ok) {
      expect(overridden.location?.latitude).toBe(37.5634);
      expect(overridden.location?.longitude).toBe(127.0369);
    }

    // Clear override to null -> reverts to default Tokyo preset
    mockLocation = null;
    const reverted = bridge.locationQuery({ op: 'current' });
    expect(reverted.ok).toBe(true);
    const tokyoPreset = LOCATION_PRESETS.find((p) => p.id === 'tokyo')!;
    if (reverted.ok) {
      expect(reverted.location?.latitude).toBe(tokyoPreset.latitude);
      expect(reverted.location?.longitude).toBe(tokyoPreset.longitude);
      expect(reverted.location?.altitude).toBe(tokyoPreset.altitude);
    }

    // Subsequent default weather query also reflects Tokyo preset
    const weatherAfterClear = bridge.weatherQuery({ op: 'weather' });
    expect(weatherAfterClear.ok).toBe(true);
    if (weatherAfterClear.ok) {
      expect(weatherAfterClear.weather.presetId).toBe('tokyo');
    }
  });

  test('STALE-2 regression: mutating weatherQuery response or setWeatherFixture input does not poison fixtures', () => {
    const originalTokyoTemp = DEFAULT_WEATHER_FIXTURES.tokyo.currentWeather.temperatureC;
    const originalCupertinoTemp = DEFAULT_WEATHER_FIXTURES.cupertino.currentWeather.temperatureC;

    const bridge1 = createLocationWeatherBridge({ defaultPreset: 'tokyo' });
    const first = bridge1.weatherQuery({
      op: 'weather',
      latitude: 35.6940,
      longitude: 139.7536,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Mutate nested fields on the returned response
    first.weather.currentWeather.temperatureC = -999;
    first.weather.hourlyForecast[0].temperatureC = -888;
    first.weather.dailyForecast[0].highTemperatureC = -777;
    first.weather.attribution.serviceName = 'POISONED';

    // Subsequent query on same bridge and fresh bridge must remain unpoisoned
    const second = bridge1.weatherQuery({
      op: 'weather',
      latitude: 35.6940,
      longitude: 139.7536,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.weather.currentWeather.temperatureC).toBe(originalTokyoTemp);
      expect(second.weather.attribution.serviceName).not.toBe('POISONED');
    }

    const bridge2 = createLocationWeatherBridge({ defaultPreset: 'tokyo' });
    const fresh = bridge2.weatherQuery({
      op: 'weather',
      latitude: 35.6940,
      longitude: 139.7536,
    });
    expect(fresh.ok).toBe(true);
    if (fresh.ok) {
      expect(fresh.weather.currentWeather.temperatureC).toBe(originalTokyoTemp);
    }
    expect(DEFAULT_WEATHER_FIXTURES.tokyo.currentWeather.temperatureC).toBe(originalTokyoTemp);

    // Fallback (custom coordinates far from presets) must also be deep-cloned
    const fallback1 = bridge1.weatherQuery({ op: 'weather', latitude: 0, longitude: 0 });
    expect(fallback1.ok).toBe(true);
    if (fallback1.ok) {
      fallback1.weather.currentWeather.temperatureC = -999;
    }
    const fallback2 = bridge1.weatherQuery({ op: 'weather', latitude: 0, longitude: 0 });
    expect(fallback2.ok).toBe(true);
    if (fallback2.ok) {
      expect(fallback2.weather.currentWeather.temperatureC).toBe(originalCupertinoTemp);
    }

    // Mutating the caller's object after setWeatherFixture must not poison stored override
    const customFixture = structuredClone(DEFAULT_WEATHER_FIXTURES.seoul);
    customFixture.currentWeather.temperatureC = 15;
    bridge1.setWeatherFixture?.('seoul', customFixture);
    customFixture.currentWeather.temperatureC = -999;

    const seoulRes = bridge1.weatherQuery({
      op: 'weather',
      latitude: 37.5634,
      longitude: 127.0369,
    });
    expect(seoulRes.ok).toBe(true);
    if (seoulRes.ok) {
      expect(seoulRes.weather.currentWeather.temperatureC).toBe(15);
    }
  });
});
