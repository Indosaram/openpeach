/**
 * Deterministic CoreLocation & WeatherKit Wasm host-bridge contract.
 *
 * Connects OpenPeach Mock Control Panel GPS/location presets (Tokyo Chiyoda-ku,
 * Seoul Seongdong-gu, Cupertino) and deterministic WeatherKit fixture payloads
 * into `OpenPeachSDK` (`CoreLocation` and `WeatherKit`) over `.openpeach_host/location_query`
 * and `.openpeach_host/weather_query` without requiring any live external network calls.
 */

export const LOCATION_HOST_CHANNEL = 'location_query' as const;
export const WEATHER_HOST_CHANNEL = 'weather_query' as const;

export const LOCATION_WEATHER_CONTRACT_VERSION = 1 as const;

export type LocationAuthorizationStatus =
  | 'notDetermined'
  | 'restricted'
  | 'denied'
  | 'authorizedAlways'
  | 'authorizedWhenInUse';

export type LocationPresetId = 'tokyo' | 'seoul' | 'cupertino';

export interface DeterministicPlacemarkPayload {
  name: string;
  locality: string;
  subLocality: string;
  administrativeArea: string;
  subAdministrativeArea?: string;
  country: string;
  isoCountryCode: string;
  postalCode: string;
  thoroughfare?: string;
  subThoroughfare?: string;
  timeZoneIdentifier: string;
  locale: string;
  latitude: number;
  longitude: number;
}

export interface LocationPresetDefinition {
  id: LocationPresetId;
  label: string;
  latitude: number;
  longitude: number;
  altitude: number;
  horizontalAccuracy: number;
  verticalAccuracy: number;
  placemark: DeterministicPlacemarkPayload;
}

export const LOCATION_PRESETS: readonly LocationPresetDefinition[] = [
  {
    id: 'tokyo',
    label: 'Tokyo (Chiyoda-ku)',
    latitude: 35.6940,
    longitude: 139.7536,
    altitude: 16,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    placemark: {
      name: '千代田区',
      locality: '千代田区',
      subLocality: '千代田',
      administrativeArea: '東京都',
      country: '日本',
      isoCountryCode: 'JP',
      postalCode: '100-0001',
      timeZoneIdentifier: 'Asia/Tokyo',
      locale: 'ja_JP',
      latitude: 35.6940,
      longitude: 139.7536,
    },
  },
  {
    id: 'seoul',
    label: 'Seoul (Seongdong-gu)',
    latitude: 37.5634,
    longitude: 127.0369,
    altitude: 24,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    placemark: {
      name: '성동구',
      locality: '성동구',
      subLocality: '행당동',
      administrativeArea: '서울특별시',
      country: '대한민국',
      isoCountryCode: 'KR',
      postalCode: '04750',
      timeZoneIdentifier: 'Asia/Seoul',
      locale: 'ko_KR',
      latitude: 37.5634,
      longitude: 127.0369,
    },
  },
  {
    id: 'cupertino',
    label: 'Cupertino',
    latitude: 37.3349,
    longitude: -122.0090,
    altitude: 72,
    horizontalAccuracy: 5,
    verticalAccuracy: 5,
    placemark: {
      name: 'Apple Park',
      locality: 'Cupertino',
      subLocality: 'Cupertino',
      administrativeArea: 'CA',
      country: 'United States',
      isoCountryCode: 'US',
      postalCode: '95014',
      thoroughfare: 'One Apple Park Way',
      timeZoneIdentifier: 'America/Los_Angeles',
      locale: 'en_US',
      latitude: 37.3349,
      longitude: -122.0090,
    },
  },
] as const;

export interface WeatherCurrentFixture {
  dateIso: string;
  temperatureC: number;
  apparentTemperatureC: number;
  dewPointC: number;
  humidity: number;
  condition: string;
  symbolName: string;
  isDaylight: boolean;
  cloudCover: number;
  uvIndex: number;
  windSpeedKph: number;
  windDirectionDegrees: number;
  windCompassDirection: string;
}

export interface WeatherHourFixture {
  hourOffset: number;
  temperatureC: number;
  apparentTemperatureC: number;
  humidity: number;
  condition: string;
  symbolName: string;
  isDaylight: boolean;
  precipitationChance: number;
  precipitationAmountMm: number;
  uvIndex: number;
}

export interface WeatherDayFixture {
  dayOffset: number;
  condition: string;
  symbolName: string;
  highTemperatureC: number;
  lowTemperatureC: number;
  precipitationChance: number;
  uvIndex: number;
}

export interface WeatherAttributionFixture {
  serviceName: string;
  legalPageURL: string;
  combinedMarkDarkURL: string;
  combinedMarkLightURL: string;
}

export interface WeatherFixturePayload {
  presetId: LocationPresetId | 'custom';
  latitude: number;
  longitude: number;
  currentWeather: WeatherCurrentFixture;
  hourlyForecast: WeatherHourFixture[];
  dailyForecast: WeatherDayFixture[];
  attribution: WeatherAttributionFixture;
}

const DEFAULT_WEATHER_ATTRIBUTION: WeatherAttributionFixture = {
  serviceName: 'Weather',
  legalPageURL: 'https://weatherkit.apple.com/legal-attribution.html',
  combinedMarkDarkURL:
    'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_blk_en_3X_090122.png',
  combinedMarkLightURL:
    'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_wht_en_3X_090122.png',
};

function buildHourlyFixture(
  baseTempC: number,
  condition: string,
  symbolName: string,
  precipitationChance: number
): WeatherHourFixture[] {
  const result: WeatherHourFixture[] = [];
  for (let offset = 0; offset < 24; offset++) {
    const temp = baseTempC + ((offset % 8) - 3);
    result.push({
      hourOffset: offset,
      temperatureC: temp,
      apparentTemperatureC: temp - 1,
      humidity: 0.55,
      condition,
      symbolName,
      isDaylight: offset >= 6 && offset <= 18,
      precipitationChance,
      precipitationAmountMm: precipitationChance >= 0.4 ? 1.2 : 0,
      uvIndex: offset >= 10 && offset <= 15 ? 4 : 1,
    });
  }
  return result;
}

function buildDailyFixture(
  baseHighC: number,
  baseLowC: number,
  condition: string,
  symbolName: string,
  precipitationChance: number
): WeatherDayFixture[] {
  const result: WeatherDayFixture[] = [];
  for (let offset = 0; offset < 7; offset++) {
    result.push({
      dayOffset: offset,
      condition,
      symbolName,
      highTemperatureC: baseHighC + (offset % 4) - 1,
      lowTemperatureC: baseLowC + (offset % 3) - 1,
      precipitationChance,
      uvIndex: 4 + (offset % 3),
    });
  }
  return result;
}

export const DEFAULT_WEATHER_FIXTURES: Readonly<Record<LocationPresetId, WeatherFixturePayload>> = {
  tokyo: {
    presetId: 'tokyo',
    latitude: 35.6940,
    longitude: 139.7536,
    currentWeather: {
      dateIso: '2026-04-01T09:00:00Z',
      temperatureC: 19,
      apparentTemperatureC: 18,
      dewPointC: 11,
      humidity: 0.62,
      condition: 'cloudy',
      symbolName: 'cloud.fill',
      isDaylight: true,
      cloudCover: 0.75,
      uvIndex: 3,
      windSpeedKph: 11,
      windDirectionDegrees: 135,
      windCompassDirection: 'southeast',
    },
    hourlyForecast: buildHourlyFixture(19, 'cloudy', 'cloud.fill', 0.2),
    dailyForecast: buildDailyFixture(21, 13, 'cloudy', 'cloud.fill', 0.25),
    attribution: DEFAULT_WEATHER_ATTRIBUTION,
  },
  seoul: {
    presetId: 'seoul',
    latitude: 37.5634,
    longitude: 127.0369,
    currentWeather: {
      dateIso: '2026-04-01T09:00:00Z',
      temperatureC: 16,
      apparentTemperatureC: 15,
      dewPointC: 8,
      humidity: 0.52,
      condition: 'partlyCloudy',
      symbolName: 'cloud.sun.fill',
      isDaylight: true,
      cloudCover: 0.35,
      uvIndex: 4,
      windSpeedKph: 14,
      windDirectionDegrees: 290,
      windCompassDirection: 'westNorthwest',
    },
    hourlyForecast: buildHourlyFixture(16, 'partlyCloudy', 'cloud.sun.fill', 0.1),
    dailyForecast: buildDailyFixture(19, 9, 'partlyCloudy', 'cloud.sun.fill', 0.15),
    attribution: DEFAULT_WEATHER_ATTRIBUTION,
  },
  cupertino: {
    presetId: 'cupertino',
    latitude: 37.3349,
    longitude: -122.0090,
    currentWeather: {
      dateIso: '2026-04-01T16:00:00Z',
      temperatureC: 22,
      apparentTemperatureC: 22,
      dewPointC: 10,
      humidity: 0.45,
      condition: 'clear',
      symbolName: 'sun.max.fill',
      isDaylight: true,
      cloudCover: 0.1,
      uvIndex: 6,
      windSpeedKph: 9,
      windDirectionDegrees: 270,
      windCompassDirection: 'west',
    },
    hourlyForecast: buildHourlyFixture(22, 'clear', 'sun.max.fill', 0.05),
    dailyForecast: buildDailyFixture(24, 12, 'clear', 'sun.max.fill', 0.05),
    attribution: DEFAULT_WEATHER_ATTRIBUTION,
  },
};

export interface LocationCoordinateValidationResult {
  valid: boolean;
  code?: 'INVALID_COORDINATES';
  error?: string;
}

export function validateCoordinates(
  latitude: unknown,
  longitude: unknown
): LocationCoordinateValidationResult {
  if (
    typeof latitude !== 'number' ||
    typeof longitude !== 'number' ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return {
      valid: false,
      code: 'INVALID_COORDINATES',
      error: `Coordinates must be finite numbers (received latitude=${String(latitude)}, longitude=${String(longitude)}).`,
    };
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return {
      valid: false,
      code: 'INVALID_COORDINATES',
      error: `Coordinates out of range: latitude must be in [-90, 90] and longitude in [-180, 180] (received ${latitude}, ${longitude}).`,
    };
  }
  return { valid: true };
}

function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const earthRadius = 6_371_000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return earthRadius * c;
}

const PRESET_MATCH_RADIUS_METERS = 25_000;

export function findNearestLocationPreset(
  latitude: number,
  longitude: number,
  maxDistanceMeters: number = PRESET_MATCH_RADIUS_METERS
): LocationPresetDefinition | null {
  let best: LocationPresetDefinition | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const preset of LOCATION_PRESETS) {
    const d = haversineDistanceMeters(latitude, longitude, preset.latitude, preset.longitude);
    if (d <= maxDistanceMeters && d < bestDistance) {
      best = preset;
      bestDistance = d;
    }
  }
  return best;
}

export interface LocationQueryRequest {
  op?: 'current' | 'authorization' | 'reverseGeocode';
  latitude?: unknown;
  longitude?: unknown;
  preferredLocale?: string;
}

export interface LocationQuerySuccessResponse {
  ok: true;
  contractVersion: typeof LOCATION_WEATHER_CONTRACT_VERSION;
  op: 'current' | 'authorization' | 'reverseGeocode';
  authorizationStatus: LocationAuthorizationStatus;
  location?: {
    latitude: number;
    longitude: number;
    altitude: number;
    horizontalAccuracy: number;
    verticalAccuracy: number;
    timestampMs: number;
  };
  placemarks?: DeterministicPlacemarkPayload[];
}

export interface LocationWeatherErrorResponse {
  ok: false;
  contractVersion: typeof LOCATION_WEATHER_CONTRACT_VERSION;
  code: 'INVALID_COORDINATES' | 'LOCATION_DENIED' | 'UNSUPPORTED_OP' | 'MALFORMED_REQUEST';
  error: string;
}

export type LocationQueryResponse = LocationQuerySuccessResponse | LocationWeatherErrorResponse;

export interface WeatherQueryRequest {
  op?: 'weather';
  latitude?: unknown;
  longitude?: unknown;
}

export interface WeatherQuerySuccessResponse {
  ok: true;
  contractVersion: typeof LOCATION_WEATHER_CONTRACT_VERSION;
  weather: WeatherFixturePayload;
}

export type WeatherQueryResponse = WeatherQuerySuccessResponse | LocationWeatherErrorResponse;

export interface SwiftWasmLocationWeatherBridge {
  locationQuery(req: LocationQueryRequest): LocationQueryResponse;
  weatherQuery(req: WeatherQueryRequest): WeatherQueryResponse;
  setLocationOverride?(location: { latitude: number; longitude: number; altitude?: number }): void;
  clearLocationOverride?(): void;
  setAuthorizationStatus?(status: LocationAuthorizationStatus): void;
  setWeatherFixture?(presetId: LocationPresetId, fixture: WeatherFixturePayload): void;
}

export interface LocationWeatherBridgeOptions {
  /** Initial GPS preset when no explicit coordinates are provided (defaults to `'tokyo'`). */
  defaultPreset?: LocationPresetId;
  /** Initial CoreLocation authorization status (defaults to `'authorizedWhenInUse'`). */
  authorizationStatus?: LocationAuthorizationStatus;
  /** Optional deterministic timestamp in ms (defaults to `1775034000000` = 2026-04-01T09:00:00Z). */
  timestampMs?: number;
  /** Optional custom WeatherKit fixture overrides keyed by preset id. */
  weatherFixtures?: Partial<Record<LocationPresetId, WeatherFixturePayload>>;
}

export function resolveDeterministicPlacemark(
  latitude: number,
  longitude: number
): DeterministicPlacemarkPayload {
  const matched = findNearestLocationPreset(latitude, longitude);
  if (matched) {
    return {
      ...matched.placemark,
      latitude,
      longitude,
    };
  }
  const formatted = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
  return {
    name: formatted,
    locality: formatted,
    subLocality: '',
    administrativeArea: '',
    country: '',
    isoCountryCode: '',
    postalCode: '',
    timeZoneIdentifier: 'UTC',
    locale: 'en_US',
    latitude,
    longitude,
  };
}

export function createLocationWeatherBridge(
  options: LocationWeatherBridgeOptions = {}
): SwiftWasmLocationWeatherBridge {
  const initialPreset =
    LOCATION_PRESETS.find((p) => p.id === (options.defaultPreset ?? 'tokyo')) ?? LOCATION_PRESETS[0];
  let currentLocation = {
    latitude: initialPreset.latitude,
    longitude: initialPreset.longitude,
    altitude: initialPreset.altitude,
    horizontalAccuracy: initialPreset.horizontalAccuracy,
    verticalAccuracy: initialPreset.verticalAccuracy,
  };
  let authorizationStatus: LocationAuthorizationStatus =
    options.authorizationStatus ?? 'authorizedWhenInUse';
  const timestampMs = options.timestampMs ?? 1775034000000;
  const fixtureOverrides = new Map<LocationPresetId, WeatherFixturePayload>();
  if (options.weatherFixtures) {
    for (const [key, value] of Object.entries(options.weatherFixtures)) {
      if (value) {
        fixtureOverrides.set(key as LocationPresetId, structuredClone(value));
      }
    }
  }

  return {
    setLocationOverride(location) {
      const check = validateCoordinates(location.latitude, location.longitude);
      if (!check.valid) return;
      currentLocation = {
        latitude: location.latitude,
        longitude: location.longitude,
        altitude: location.altitude ?? 0,
        horizontalAccuracy: 5,
        verticalAccuracy: 5,
      };
    },

    clearLocationOverride() {
      currentLocation = {
        latitude: initialPreset.latitude,
        longitude: initialPreset.longitude,
        altitude: initialPreset.altitude,
        horizontalAccuracy: initialPreset.horizontalAccuracy,
        verticalAccuracy: initialPreset.verticalAccuracy,
      };
    },

    setAuthorizationStatus(status) {
      authorizationStatus = status;
    },

    setWeatherFixture(presetId, fixture) {
      fixtureOverrides.set(presetId, structuredClone(fixture));
    },

    locationQuery(req: LocationQueryRequest): LocationQueryResponse {
      if (!req || typeof req !== 'object') {
        return {
          ok: false,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          code: 'MALFORMED_REQUEST',
          error: 'location_query request must be a JSON object.',
        };
      }
      const op = req.op ?? 'current';
      if (op === 'authorization') {
        return {
          ok: true,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          op: 'authorization',
          authorizationStatus,
        };
      }
      if (op === 'current') {
        if (authorizationStatus === 'denied' || authorizationStatus === 'restricted') {
          return {
            ok: false,
            contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
            code: 'LOCATION_DENIED',
            error: `Location access is ${authorizationStatus}.`,
          };
        }
        return {
          ok: true,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          op: 'current',
          authorizationStatus,
          location: {
            ...currentLocation,
            timestampMs,
          },
        };
      }
      if (op === 'reverseGeocode') {
        const check = validateCoordinates(req.latitude, req.longitude);
        if (!check.valid) {
          return {
            ok: false,
            contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
            code: 'INVALID_COORDINATES',
            error: check.error ?? 'Invalid coordinates.',
          };
        }
        const lat = req.latitude as number;
        const lng = req.longitude as number;
        const placemark = resolveDeterministicPlacemark(lat, lng);
        return {
          ok: true,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          op: 'reverseGeocode',
          authorizationStatus,
          placemarks: [placemark],
        };
      }
      return {
        ok: false,
        contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
        code: 'UNSUPPORTED_OP',
        error: `Unsupported location_query op: ${String(op)}.`,
      };
    },

    weatherQuery(req: WeatherQueryRequest): WeatherQueryResponse {
      if (!req || typeof req !== 'object') {
        return {
          ok: false,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          code: 'MALFORMED_REQUEST',
          error: 'weather_query request must be a JSON object.',
        };
      }
      const lat = req.latitude !== undefined ? req.latitude : currentLocation.latitude;
      const lng = req.longitude !== undefined ? req.longitude : currentLocation.longitude;
      const check = validateCoordinates(lat, lng);
      if (!check.valid) {
        return {
          ok: false,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          code: 'INVALID_COORDINATES',
          error: check.error ?? 'Invalid coordinates.',
        };
      }
      const validLat = lat as number;
      const validLng = lng as number;
      const matched = findNearestLocationPreset(validLat, validLng);
      if (matched) {
        const fixture = fixtureOverrides.get(matched.id) ?? DEFAULT_WEATHER_FIXTURES[matched.id];
        return {
          ok: true,
          contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
          weather: {
            ...structuredClone(fixture),
            latitude: validLat,
            longitude: validLng,
          },
        };
      }
      const fallback = structuredClone(DEFAULT_WEATHER_FIXTURES.cupertino);
      return {
        ok: true,
        contractVersion: LOCATION_WEATHER_CONTRACT_VERSION,
        weather: {
          ...fallback,
          presetId: 'custom',
          latitude: validLat,
          longitude: validLng,
        },
      };
    },
  };
}

export interface MockBridgeBusLocationAdapter {
  getLocationOverride(): {
    latitude: number;
    longitude: number;
    altitude?: number | null;
    accuracy?: number | null;
    timestamp?: number;
  } | null;
  getPermission(name: 'location'): 'granted' | 'denied' | 'undetermined';
  recordCall?(entry: {
    module: string;
    method: string;
    args?: unknown[];
    status: 'ok' | 'error';
    result?: unknown;
    error?: string;
  }): unknown;
}

/**
 * Adapts a `MockBridgeBus` instance into a `SwiftWasmLocationWeatherBridge` so
 * `CoreLocation` (`openpeach_host.location_query`) and `WeatherKit`
 * (`openpeach_host.weather_query`) share live reactive GPS/permission state
 * with the Simulator Mock Control Panel.
 */
export function createMockBusLocationWeatherBridge(
  bus: MockBridgeBusLocationAdapter,
  options: LocationWeatherBridgeOptions = {}
): SwiftWasmLocationWeatherBridge {
  const inner = createLocationWeatherBridge(options);

  const syncFromBus = () => {
    const perm = bus.getPermission('location');
    const authStatus: LocationAuthorizationStatus =
      perm === 'denied'
        ? 'denied'
        : perm === 'undetermined'
          ? 'notDetermined'
          : 'authorizedWhenInUse';
    inner.setAuthorizationStatus?.(authStatus);
    const loc = bus.getLocationOverride();
    if (loc) {
      inner.setLocationOverride?.({
        latitude: loc.latitude,
        longitude: loc.longitude,
        altitude: loc.altitude ?? 0,
      });
    } else {
      inner.clearLocationOverride?.();
    }
  };

  return {
    setLocationOverride: inner.setLocationOverride,
    clearLocationOverride: inner.clearLocationOverride,
    setAuthorizationStatus: inner.setAuthorizationStatus,
    setWeatherFixture: inner.setWeatherFixture,

    locationQuery(req: LocationQueryRequest): LocationQueryResponse {
      syncFromBus();
      const resp = inner.locationQuery(req);
      bus.recordCall?.({
        module: 'CoreLocation',
        method: `location_query:${req?.op ?? 'current'}`,
        args: [req],
        status: resp.ok ? 'ok' : 'error',
        ...(resp.ok ? { result: resp } : { error: resp.error }),
      });
      return resp;
    },

    weatherQuery(req: WeatherQueryRequest): WeatherQueryResponse {
      syncFromBus();
      const resp = inner.weatherQuery(req);
      bus.recordCall?.({
        module: 'WeatherKit',
        method: `weather_query:${req?.op ?? 'weather'}`,
        args: [req],
        status: resp.ok ? 'ok' : 'error',
        ...(resp.ok ? { result: resp } : { error: resp.error }),
      });
      return resp;
    },
  };
}
