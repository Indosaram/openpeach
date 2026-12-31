/**
 * @openpeach/react-native — Production `react-native-maps` Runtime
 *
 * Implements `<MapView>`, `<Marker>`, `<Callout>`, `<Polyline>`, `<Polygon>`,
 * `<Circle>`, `PROVIDER_GOOGLE`, `PROVIDER_DEFAULT`, and `MAP_TYPES`.
 * Emits `mapRegion` directly compatible with `packages/core/src/map-renderer.ts`
 * (`MapRegion`) AND projects markers/polylines/polygons/circles into a real
 * OpenPeach `VectorDrawList` rendered by Skia while keeping child markers interactive.
 */

import React, {
  Children,
  forwardRef,
  isValidElement,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MapRegion } from '../../../core/src/map-renderer.ts';
import type { VectorDrawList, VectorDrawOp } from '../../../core/src/scene.ts';

export const PROVIDER_GOOGLE = 'google' as const;
export const PROVIDER_DEFAULT = null;

export const MAP_TYPES = {
  STANDARD: 'standard',
  SATELLITE: 'satellite',
  HYBRID: 'hybrid',
  TERRAIN: 'terrain',
  MUTEDSTANDARD: 'mutedStandard',
  NONE: 'none',
} as const;

export type MapType = (typeof MAP_TYPES)[keyof typeof MAP_TYPES];
export type MapProvider = typeof PROVIDER_GOOGLE | typeof PROVIDER_DEFAULT | string | null;

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Camera {
  center: LatLng;
  pitch: number;
  heading: number;
  altitude?: number;
  zoom?: number;
}

export interface MapBoundaries {
  northEast: LatLng;
  southWest: LatLng;
}

export interface Region extends MapRegion {}

export interface MapViewProps {
  testID?: string;
  accessibilityLabel?: string;
  provider?: MapProvider;
  region?: Region;
  initialRegion?: Region;
  camera?: Partial<Camera>;
  initialCamera?: Partial<Camera>;
  mapType?: MapType;
  showsUserLocation?: boolean;
  followsUserLocation?: boolean;
  showsCompass?: boolean;
  showsScale?: boolean;
  showsTraffic?: boolean;
  zoomEnabled?: boolean;
  scrollEnabled?: boolean;
  rotateEnabled?: boolean;
  pitchEnabled?: boolean;
  onMapReady?: () => void;
  onRegionChange?: (region: Region, details?: { isGesture: boolean }) => void;
  onRegionChangeComplete?: (region: Region, details?: { isGesture: boolean }) => void;
  onPress?: (event: { nativeEvent: { coordinate: LatLng; position: Point } }) => void;
  onLongPress?: (event: { nativeEvent: { coordinate: LatLng; position: Point } }) => void;
  onMarkerPress?: (event: { nativeEvent: { id?: string; coordinate: LatLng } }) => void;
  style?: unknown;
  children?: ReactNode;
}

export interface MapViewRef {
  animateToRegion(region: Region, duration?: number): void;
  animateCamera(camera: Partial<Camera>, opts?: { duration?: number }): void;
  setCamera(camera: Partial<Camera>): void;
  fitToCoordinates(coordinates?: LatLng[], options?: { edgePadding?: Record<string, number>; animated?: boolean }): void;
  fitToElements(options?: { edgePadding?: Record<string, number>; animated?: boolean }): void;
  getCamera(): Promise<Camera>;
  getMapBoundaries(): Promise<MapBoundaries>;
  pointForCoordinate(coordinate: LatLng): Promise<Point>;
  coordinateForPoint(point: Point): Promise<LatLng>;
  getRegion(): Region;
}

export interface MarkerProps {
  testID?: string;
  identifier?: string;
  coordinate: LatLng;
  title?: string;
  description?: string;
  pinColor?: string;
  draggable?: boolean;
  flat?: boolean;
  opacity?: number;
  zIndex?: number;
  onPress?: (event?: { nativeEvent: { id?: string; coordinate: LatLng } }) => void;
  onDragEnd?: (event: { nativeEvent: { coordinate: LatLng } }) => void;
  style?: unknown;
  children?: ReactNode;
}

export interface CalloutProps {
  testID?: string;
  tooltip?: boolean;
  alphaHitTest?: boolean;
  onPress?: () => void;
  style?: unknown;
  children?: ReactNode;
}

export interface PolylineProps {
  testID?: string;
  coordinates: LatLng[];
  strokeColor?: string;
  strokeWidth?: number;
  lineDashPattern?: number[];
  lineCap?: 'butt' | 'round' | 'square';
  lineJoin?: 'miter' | 'round' | 'bevel';
  geodesic?: boolean;
  zIndex?: number;
}

export interface PolygonProps {
  testID?: string;
  coordinates: LatLng[];
  holes?: LatLng[][];
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  zIndex?: number;
}

export interface CircleProps {
  testID?: string;
  center: LatLng;
  radius: number;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  zIndex?: number;
}

const DEFAULT_REGION: Region = {
  latitude: 37.78825,
  longitude: -122.4324,
  latitudeDelta: 0.0922,
  longitudeDelta: 0.0421,
};

function normalizeRegion(region?: Partial<Region> | null): Region {
  if (!region) return { ...DEFAULT_REGION };
  const latitude = Number.isFinite(region.latitude) ? region.latitude! : DEFAULT_REGION.latitude;
  const longitude = Number.isFinite(region.longitude) ? region.longitude! : DEFAULT_REGION.longitude;
  const latitudeDelta =
    Number.isFinite(region.latitudeDelta) && (region.latitudeDelta ?? 0) > 0
      ? region.latitudeDelta!
      : DEFAULT_REGION.latitudeDelta;
  const longitudeDelta =
    Number.isFinite(region.longitudeDelta) && (region.longitudeDelta ?? 0) > 0
      ? region.longitudeDelta!
      : DEFAULT_REGION.longitudeDelta;
  return { latitude, longitude, latitudeDelta, longitudeDelta };
}

function projectCoord(coord: LatLng, region: Region, width: number, height: number): Point {
  const x = ((coord.longitude - (region.longitude - region.longitudeDelta / 2)) / region.longitudeDelta) * width;
  const y = (((region.latitude + region.latitudeDelta / 2) - coord.latitude) / region.latitudeDelta) * height;
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

function unprojectPoint(point: Point, region: Region, width: number, height: number): LatLng {
  const lon = region.longitude - region.longitudeDelta / 2 + (point.x / Math.max(1, width)) * region.longitudeDelta;
  const lat = region.latitude + region.latitudeDelta / 2 - (point.y / Math.max(1, height)) * region.latitudeDelta;
  return { latitude: lat, longitude: lon };
}

function resolveStyleDims(style: unknown): { width: number; height: number } {
  const flat: Record<string, unknown> = {};
  const apply = (s: unknown) => {
    if (!s) return;
    if (Array.isArray(s)) {
      for (const item of s) apply(item);
    } else if (typeof s === 'object') {
      Object.assign(flat, s);
    }
  };
  apply(style);
  const w = typeof flat.width === 'number' && flat.width > 0 ? flat.width : 393;
  const h = typeof flat.height === 'number' && flat.height > 0 ? flat.height : 300;
  return { width: w, height: h };
}

export interface CollectedMapOverlays {
  markers: Array<{
    identifier?: string;
    coordinate: LatLng;
    title?: string;
    description?: string;
    pinColor: string;
  }>;
  polylines: Array<{
    coordinates: LatLng[];
    strokeColor: string;
    strokeWidth: number;
  }>;
  polygons: Array<{
    coordinates: LatLng[];
    fillColor: string;
    strokeColor: string;
    strokeWidth: number;
  }>;
  circles: Array<{
    center: LatLng;
    radius: number;
    fillColor: string;
    strokeColor: string;
    strokeWidth: number;
  }>;
}

const MAP_CHILD_TAG = Symbol.for('openpeach.maps.childKind');

function collectOverlays(children: ReactNode): CollectedMapOverlays {
  const out: CollectedMapOverlays = {
    markers: [],
    polylines: [],
    polygons: [],
    circles: [],
  };

  const walk = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      const typeObj = child.type as unknown as { [MAP_CHILD_TAG]?: string };
      const kind = typeObj?.[MAP_CHILD_TAG];
      const props = (child.props ?? {}) as Record<string, unknown>;
      if (kind === 'marker' && props.coordinate && typeof props.coordinate === 'object') {
        out.markers.push({
          identifier: typeof props.identifier === 'string' ? props.identifier : undefined,
          coordinate: props.coordinate as LatLng,
          title: typeof props.title === 'string' ? props.title : undefined,
          description: typeof props.description === 'string' ? props.description : undefined,
          pinColor: typeof props.pinColor === 'string' ? props.pinColor : '#FF3B30',
        });
      } else if (kind === 'polyline' && Array.isArray(props.coordinates)) {
        out.polylines.push({
          coordinates: props.coordinates as LatLng[],
          strokeColor: typeof props.strokeColor === 'string' ? props.strokeColor : '#007AFF',
          strokeWidth: typeof props.strokeWidth === 'number' ? props.strokeWidth : 3,
        });
      } else if (kind === 'polygon' && Array.isArray(props.coordinates)) {
        out.polygons.push({
          coordinates: props.coordinates as LatLng[],
          fillColor: typeof props.fillColor === 'string' ? props.fillColor : 'rgba(0, 122, 255, 0.25)',
          strokeColor: typeof props.strokeColor === 'string' ? props.strokeColor : '#007AFF',
          strokeWidth: typeof props.strokeWidth === 'number' ? props.strokeWidth : 2,
        });
      } else if (kind === 'circle' && props.center && typeof props.center === 'object') {
        out.circles.push({
          center: props.center as LatLng,
          radius: typeof props.radius === 'number' ? props.radius : 100,
          fillColor: typeof props.fillColor === 'string' ? props.fillColor : 'rgba(0, 122, 255, 0.2)',
          strokeColor: typeof props.strokeColor === 'string' ? props.strokeColor : '#007AFF',
          strokeWidth: typeof props.strokeWidth === 'number' ? props.strokeWidth : 2,
        });
      } else if (props.children) {
        walk(props.children as ReactNode);
      }
    });
  };
  walk(children);
  return out;
}

function buildMapVectorDrawList(
  region: Region,
  width: number,
  height: number,
  mapType: MapType,
  overlays: CollectedMapOverlays,
): VectorDrawList {
  const ops: VectorDrawOp[] = [];

  // Map canvas backdrop matching Apple Maps pastel or satellite tint
  const bgColor =
    mapType === 'satellite' || mapType === 'hybrid'
      ? '#1B2D3A'
      : mapType === 'mutedStandard'
        ? '#ECEEEB'
        : '#E6F0D8';
  ops.push({
    type: 'rect',
    x: 0,
    y: 0,
    width,
    height,
    paint: { fill: bgColor },
  });

  // Subtle deterministic road/grid lines reflecting coordinate phase
  const gridColor = mapType === 'satellite' || mapType === 'hybrid' ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.85)';
  const step = Math.max(36, Math.round(Math.min(width, height) / 6));
  const phaseX = (((region.longitude * 100) % 1) + 1) % 1;
  const phaseY = (((region.latitude * 100) % 1) + 1) % 1;
  for (let gx = Math.round(phaseX * step); gx < width; gx += step) {
    ops.push({
      type: 'line',
      x1: gx,
      y1: 0,
      x2: gx,
      y2: height,
      paint: { stroke: gridColor, strokeWidth: 2 },
    });
  }
  for (let gy = Math.round(phaseY * step); gy < height; gy += step) {
    ops.push({
      type: 'line',
      x1: 0,
      y1: gy,
      x2: width,
      y2: gy,
      paint: { stroke: gridColor, strokeWidth: 2 },
    });
  }

  // Polygons
  for (const poly of overlays.polygons) {
    if (poly.coordinates.length < 2) continue;
    const pts = poly.coordinates.map((c) => {
      const p = projectCoord(c, region, width, height);
      return [p.x, p.y] as [number, number];
    });
    ops.push({
      type: 'polygon',
      points: pts,
      paint: {
        fill: poly.fillColor,
        stroke: poly.strokeColor,
        strokeWidth: poly.strokeWidth,
      },
    });
  }

  // Circles (convert radius in meters -> degrees latitude ~ 111,320 m/deg)
  for (const circle of overlays.circles) {
    const centerPt = projectCoord(circle.center, region, width, height);
    const degLat = circle.radius / 111320;
    const rPx = Math.max(2, (degLat / region.latitudeDelta) * height);
    ops.push({
      type: 'circle',
      cx: centerPt.x,
      cy: centerPt.y,
      r: rPx,
      paint: {
        fill: circle.fillColor,
        stroke: circle.strokeColor,
        strokeWidth: circle.strokeWidth,
      },
    });
  }

  // Polylines
  for (const line of overlays.polylines) {
    if (line.coordinates.length < 2) continue;
    const pts = line.coordinates.map((c) => {
      const p = projectCoord(c, region, width, height);
      return [p.x, p.y] as [number, number];
    });
    ops.push({
      type: 'polyline',
      points: pts,
      paint: {
        stroke: line.strokeColor,
        strokeWidth: line.strokeWidth,
        strokeLineCap: 'round',
        strokeLineJoin: 'round',
      },
    });
  }

  // Marker pins
  for (const marker of overlays.markers) {
    const pt = projectCoord(marker.coordinate, region, width, height);
    ops.push({
      type: 'circle',
      cx: pt.x,
      cy: pt.y,
      r: 8,
      paint: { fill: marker.pinColor, stroke: '#FFFFFF', strokeWidth: 2 },
    });
  }

  return {
    viewBox: { x: 0, y: 0, width, height },
    ops,
  };
}

export const Marker: React.FC<MarkerProps> & { [MAP_CHILD_TAG]: string } = Object.assign(
  function Marker(props: MarkerProps) {
    const handlePress = props.onPress
      ? () =>
          props.onPress?.({
            nativeEvent: { id: props.identifier, coordinate: props.coordinate },
          })
      : undefined;
    return React.createElement(
      'View',
      {
        testID: props.testID ?? (props.identifier ? `map-marker-${props.identifier}` : undefined),
        accessibilityRole: 'button',
        accessibilityLabel: props.title ?? props.description ?? 'Map marker',
        onPress: handlePress,
        markerCoordinate: props.coordinate,
        markerTitle: props.title,
        markerDescription: props.description,
        pinColor: props.pinColor ?? '#FF3B30',
        style: [
          {
            position: 'absolute',
            width: 24,
            height: 24,
            borderRadius: 12,
            backgroundColor: props.pinColor ?? '#FF3B30',
            borderWidth: 2,
            borderColor: '#FFFFFF',
          },
          props.style,
        ],
      },
      props.children,
    );
  },
  { [MAP_CHILD_TAG]: 'marker' },
);
Marker.displayName = 'Marker';

export const Callout: React.FC<CalloutProps> & { [MAP_CHILD_TAG]: string } = Object.assign(
  function Callout(props: CalloutProps) {
    return React.createElement(
      'View',
      {
        testID: props.testID ?? 'map-callout',
        onPress: props.onPress,
        style: [
          props.tooltip
            ? {}
            : {
                backgroundColor: '#FFFFFF',
                borderRadius: 8,
                padding: 8,
                borderWidth: 1,
                borderColor: '#E5E5EA',
              },
          props.style,
        ],
      },
      props.children,
    );
  },
  { [MAP_CHILD_TAG]: 'callout' },
);
Callout.displayName = 'Callout';

export const Polyline: React.FC<PolylineProps> & { [MAP_CHILD_TAG]: string } = Object.assign(
  function Polyline(_props: PolylineProps) {
    return null;
  },
  { [MAP_CHILD_TAG]: 'polyline' },
);
Polyline.displayName = 'Polyline';

export const Polygon: React.FC<PolygonProps> & { [MAP_CHILD_TAG]: string } = Object.assign(
  function Polygon(_props: PolygonProps) {
    return null;
  },
  { [MAP_CHILD_TAG]: 'polygon' },
);
Polygon.displayName = 'Polygon';

export const Circle: React.FC<CircleProps> & { [MAP_CHILD_TAG]: string } = Object.assign(
  function Circle(_props: CircleProps) {
    return null;
  },
  { [MAP_CHILD_TAG]: 'circle' },
);
Circle.displayName = 'Circle';

export const UrlTile: React.FC<Record<string, unknown>> = () => null;
export const LocalTile: React.FC<Record<string, unknown>> = () => null;
export const Overlay: React.FC<Record<string, unknown>> = () => null;
export const Heatmap: React.FC<Record<string, unknown>> = () => null;
export const Geojson: React.FC<Record<string, unknown>> = () => null;

const MapViewBase = forwardRef<MapViewRef, MapViewProps>(function MapView(props, ref) {
  const initial = normalizeRegion(props.region ?? props.initialRegion);
  const [internalRegion, setInternalRegion] = useState<Region>(initial);
  const activeRegion = props.region ? normalizeRegion(props.region) : internalRegion;
  const activeRegionRef = useRef<Region>(activeRegion);
  activeRegionRef.current = activeRegion;

  const { width, height } = resolveStyleDims(props.style);
  const overlays = collectOverlays(props.children);
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;

  const onRegionChangeRef = useRef(props.onRegionChange);
  onRegionChangeRef.current = props.onRegionChange;
  const onRegionChangeCompleteRef = useRef(props.onRegionChangeComplete);
  onRegionChangeCompleteRef.current = props.onRegionChangeComplete;
  const onMapReadyRef = useRef(props.onMapReady);
  onMapReadyRef.current = props.onMapReady;

  useEffect(() => {
    onMapReadyRef.current?.();
  }, []);

  const applyRegion = (next: Region) => {
    const normalized = normalizeRegion(next);
    activeRegionRef.current = normalized;
    setInternalRegion(normalized);
    onRegionChangeRef.current?.(normalized, { isGesture: false });
    onRegionChangeCompleteRef.current?.(normalized, { isGesture: false });
  };

  useImperativeHandle(
    ref,
    () => ({
      animateToRegion(nextRegion: Region) {
        applyRegion(nextRegion);
      },
      animateCamera(cam: Partial<Camera>) {
        if (cam.center) {
          applyRegion({
            ...activeRegionRef.current,
            latitude: cam.center.latitude,
            longitude: cam.center.longitude,
          });
        }
      },
      setCamera(cam: Partial<Camera>) {
        if (cam.center) {
          applyRegion({
            ...activeRegionRef.current,
            latitude: cam.center.latitude,
            longitude: cam.center.longitude,
          });
        }
      },
      fitToCoordinates(coordinates?: LatLng[]) {
        const coords = coordinates && coordinates.length > 0
          ? coordinates
          : overlaysRef.current.markers.map((m) => m.coordinate);
        if (coords.length === 0) return;
        let minLat = Infinity;
        let maxLat = -Infinity;
        let minLon = Infinity;
        let maxLon = -Infinity;
        for (const c of coords) {
          if (c.latitude < minLat) minLat = c.latitude;
          if (c.latitude > maxLat) maxLat = c.latitude;
          if (c.longitude < minLon) minLon = c.longitude;
          if (c.longitude > maxLon) maxLon = c.longitude;
        }
        applyRegion({
          latitude: (minLat + maxLat) / 2,
          longitude: (minLon + maxLon) / 2,
          latitudeDelta: Math.max(0.01, (maxLat - minLat) * 1.3),
          longitudeDelta: Math.max(0.01, (maxLon - minLon) * 1.3),
        });
      },
      fitToElements() {
        const coords = overlaysRef.current.markers.map((m) => m.coordinate);
        if (coords.length === 0) return;
        let minLat = Infinity;
        let maxLat = -Infinity;
        let minLon = Infinity;
        let maxLon = -Infinity;
        for (const c of coords) {
          if (c.latitude < minLat) minLat = c.latitude;
          if (c.latitude > maxLat) maxLat = c.latitude;
          if (c.longitude < minLon) minLon = c.longitude;
          if (c.longitude > maxLon) maxLon = c.longitude;
        }
        applyRegion({
          latitude: (minLat + maxLat) / 2,
          longitude: (minLon + maxLon) / 2,
          latitudeDelta: Math.max(0.01, (maxLat - minLat) * 1.3),
          longitudeDelta: Math.max(0.01, (maxLon - minLon) * 1.3),
        });
      },
      async getCamera() {
        const r = activeRegionRef.current;
        return {
          center: { latitude: r.latitude, longitude: r.longitude },
          pitch: props.camera?.pitch ?? 0,
          heading: props.camera?.heading ?? 0,
          zoom: Math.max(1, Math.min(20, Math.round(Math.log2(360 / Math.max(0.0005, r.longitudeDelta))))),
        };
      },
      async getMapBoundaries() {
        const r = activeRegionRef.current;
        return {
          northEast: {
            latitude: r.latitude + r.latitudeDelta / 2,
            longitude: r.longitude + r.longitudeDelta / 2,
          },
          southWest: {
            latitude: r.latitude - r.latitudeDelta / 2,
            longitude: r.longitude - r.longitudeDelta / 2,
          },
        };
      },
      async pointForCoordinate(coordinate: LatLng) {
        return projectCoord(coordinate, activeRegionRef.current, width, height);
      },
      async coordinateForPoint(point: Point) {
        return unprojectPoint(point, activeRegionRef.current, width, height);
      },
      getRegion() {
        return { ...activeRegionRef.current };
      },
    }),
    [width, height],
  );

  const mapType = props.mapType ?? MAP_TYPES.STANDARD;
  const vectorDrawList = buildMapVectorDrawList(activeRegion, width, height, mapType, overlays);

  const handleMapPress = props.onPress
    ? () =>
        props.onPress?.({
          nativeEvent: {
            coordinate: {
              latitude: activeRegionRef.current.latitude,
              longitude: activeRegionRef.current.longitude,
            },
            position: { x: width / 2, y: height / 2 },
          },
        })
    : undefined;

  return React.createElement(
    'View',
    {
      testID: props.testID ?? 'rn-map-view',
      accessibilityRole: 'image',
      accessibilityLabel: props.accessibilityLabel ?? 'Map',
      mapRegion: activeRegion,
      mapProvider: props.provider ?? PROVIDER_DEFAULT,
      mapType,
      mapOverlays: overlays,
      showsUserLocation: Boolean(props.showsUserLocation),
      vectorDrawList,
      onPress: handleMapPress,
      style: [{ overflow: 'hidden', backgroundColor: '#E6F0D8' }, props.style],
    },
    props.children,
  );
});

export const MapView = Object.assign(MapViewBase, {
  Marker,
  Callout,
  Polyline,
  Polygon,
  Circle,
  UrlTile,
  LocalTile,
  Overlay,
  Heatmap,
  Geojson,
  PROVIDER_GOOGLE,
  PROVIDER_DEFAULT,
  MAP_TYPES,
});

export default MapView;
