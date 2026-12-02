import type {
  CameraPose,
  CameraPresetId,
  CameraViewId,
  LayoutMode,
  MarkSide,
  QuadViewportRect,
  Vec3Tuple,
} from '../types/viewer';

export const VEHICLE_LENGTH = 4.74;
export const VEHICLE_WIDTH = 1.84;
export const VEHICLE_HEIGHT = 1.80;
export const VEHICLE_CENTER_Y = 0.88;

export const MIN_EXTERIOR_DISTANCE = 2.4;
export const MAX_EXTERIOR_DISTANCE = 16.0;
export const MIN_INTERIOR_DISTANCE = 0.32;
export const MAX_INTERIOR_DISTANCE = 4.5;

export interface QuadPaneMeta {
  id: Exclude<CameraViewId, 'top'>;
  label: string;
  row: 0 | 1;
  col: 0 | 1;
}

/**
 * Exact 2x2 ordering from the PANELCO III Vehicle Sketch (Four View):
 * Top-Left: Right Side View | Top-Right: Left Side View
 * Bottom-Left: Front View   | Bottom-Right: Rear View
 */
export const QUAD_PANES: readonly QuadPaneMeta[] = [
  { id: 'right', label: 'Right Side View', row: 0, col: 0 },
  { id: 'left', label: 'Left Side View', row: 0, col: 1 },
  { id: 'front', label: 'Front View', row: 1, col: 0 },
  { id: 'rear', label: 'Rear View', row: 1, col: 1 },
] as const;

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Infers which of the 4 inspection elevations receives a mark clicked in 3D space.
 * In Single View, marks strictly route to the active elevation (except Top falls back to normal).
 */
export function inferMarkSideFromHit(
  worldPos: Vec3Tuple,
  normal: Vec3Tuple,
  layoutMode: LayoutMode,
  activeSingleView: CameraViewId,
): MarkSide {
  if (layoutMode === 'single' && activeSingleView !== 'top') {
    return activeSingleView;
  }
  const absX = Math.abs(normal.x);
  const absZ = Math.abs(normal.z);
  if (absX >= absZ && absX > 0.2) {
    return normal.x >= 0 ? 'left' : 'right';
  }
  if (absZ > 0.2) {
    return normal.z >= 0 ? 'front' : 'rear';
  }
  if (Math.abs(worldPos.z) > 1.35) {
    return worldPos.z >= 0 ? 'front' : 'rear';
  }
  return worldPos.x >= 0 ? 'left' : 'right';
}

/**
 * Converts OpenGL NDC (-1..1) into normalized top-left quadrant coordinates (0..1).
 */
export function ndcToQuadPercent(ndcX: number, ndcY: number): { quadX: number; quadY: number } {
  return {
    quadX: clamp((ndcX + 1) * 0.5, 0.02, 0.98),
    quadY: clamp((1 - ndcY) * 0.5, 0.02, 0.98),
  };
}

/**
 * Frame-rate independent exponential damping.
 */
export function dampValue(
  current: number,
  target: number,
  lambda: number,
  dt: number,
): number {
  const safeDt = clamp(dt, 0, 0.1);
  const alpha = 1 - Math.exp(-lambda * safeDt);
  return current + (target - current) * alpha;
}

/**
 * Computes normalized 0..359 degree heading azimuth around the vehicle from a camera offset.
 */
export function computeAzimuthDegrees(dx: number, dz: number): number {
  const rawDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
  return ((Math.round(rawDeg) % 360) + 360) % 360;
}

/**
 * Computes orthographic camera frustum half-extents for a given viewport size,
 * ensuring the required world width/height fits without clipping.
 */
export function computeOrthoFrustum(
  viewportW: number,
  viewportH: number,
  reqW: number,
  reqH: number,
  zoom: number,
  panX: number,
  panY: number,
): {
  left: number;
  right: number;
  top: number;
  bottom: number;
  viewW: number;
  viewH: number;
} {
  const safeAspect = Math.max(viewportW / Math.max(viewportH, 1), 0.2);
  let viewH = reqH;
  let viewW = viewH * safeAspect;
  if (viewW < reqW) {
    viewW = reqW;
    viewH = viewW / safeAspect;
  }
  const safeZoom = Math.max(zoom, 0.25);
  const halfH = (viewH * 0.5) / safeZoom;
  const halfW = (viewW * 0.5) / safeZoom;
  return {
    left: -halfW + panX,
    right: halfW + panX,
    top: halfH + panY,
    bottom: -halfH + panY,
    viewW,
    viewH,
  };
}

/**
 * Computes camera distance required to fit a bounding box projection
 * cleanly inside a viewport of the given FOV and aspect ratio without clipping.
 */
export function computeFitDistance(
  subjectWidth: number,
  subjectHeight: number,
  fovDeg: number,
  aspect: number,
  padding = 1.28,
): number {
  const safeAspect = Math.max(aspect, 0.35);
  const vFovRad = (fovDeg * Math.PI) / 180;
  const tanHalfV = Math.tan(vFovRad * 0.5);
  const tanHalfH = tanHalfV * safeAspect;

  const distForHeight = (subjectHeight * 0.5 * padding) / tanHalfV;
  const distForWidth = (subjectWidth * 0.5 * padding) / tanHalfH;

  return Math.max(distForHeight, distForWidth);
}

/**
 * Computes pixel rectangles (both CSS top-left and WebGL bottom-left) for the full-bleed 4-view quad.
 */
export function computeQuadViewports(
  canvasWidth: number,
  canvasHeight: number,
  topInset = 0,
  bottomInset = 0,
): QuadViewportRect[] {
  const safeW = Math.max(1, Math.floor(canvasWidth));
  const safeH = Math.max(1, Math.floor(canvasHeight));
  const clampedTop = clamp(Math.floor(topInset), 0, Math.floor(safeH * 0.25));
  const clampedBottom = clamp(Math.floor(bottomInset), 0, Math.floor(safeH * 0.25));
  const usableH = Math.max(2, safeH - clampedTop - clampedBottom);

  const halfW = Math.floor(safeW / 2);
  const rightW = safeW - halfW;
  const topH = Math.floor(usableH / 2);
  const bottomH = usableH - topH;

  return QUAD_PANES.map((pane) => {
    const cssLeft = pane.col === 0 ? 0 : halfW;
    const width = pane.col === 0 ? halfW : rightW;
    const cssTop = pane.row === 0 ? clampedTop : clampedTop + topH;
    const height = pane.row === 0 ? topH : bottomH;
    const glX = cssLeft;
    const glY = safeH - (cssTop + height);

    return {
      id: pane.id,
      label: pane.label,
      cssLeft,
      cssTop,
      glX,
      glY,
      width,
      height,
      aspect: width / Math.max(1, height),
    };
  });
}

/**
 * Hit-tests a pointer coordinate (relative to canvas CSS pixels) against quad viewports.
 */
export function hitTestQuadPane(
  x: number,
  y: number,
  rects: readonly QuadViewportRect[],
): Exclude<CameraViewId, 'top'> | null {
  for (const r of rects) {
    if (
      x >= r.cssLeft &&
      x < r.cssLeft + r.width &&
      y >= r.cssTop &&
      y < r.cssTop + r.height
    ) {
      return r.id;
    }
  }
  return null;
}

/**
 * Computes calibrated camera poses for hero 360° perspective view and interior cabin viewpoints.
 *
 * Coordinate system:
 * +Z = Front nose, -Z = Rear tailgate, +Y = Up, +X = Vehicle Left (Driver LHD), -X = Vehicle Right
 */
export function getCameraPresetPose(
  preset: CameraPresetId,
  aspect: number,
): CameraPose {
  const safeAspect = Math.max(aspect, 0.4);

  switch (preset) {
    case 'right': {
      const fov = 32;
      const dist = computeFitDistance(VEHICLE_LENGTH, VEHICLE_HEIGHT * 1.12, fov, safeAspect, 1.32);
      return {
        position: { x: -dist, y: 0.94, z: 0 },
        target: { x: 0, y: 0.86, z: 0 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'left': {
      const fov = 32;
      const dist = computeFitDistance(VEHICLE_LENGTH, VEHICLE_HEIGHT * 1.12, fov, safeAspect, 1.32);
      return {
        position: { x: dist, y: 0.94, z: 0 },
        target: { x: 0, y: 0.86, z: 0 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'front': {
      const fov = 32;
      const dist = computeFitDistance(VEHICLE_WIDTH * 1.55, VEHICLE_HEIGHT * 1.18, fov, safeAspect, 1.32) + VEHICLE_LENGTH * 0.36;
      return {
        position: { x: 0, y: 0.96, z: dist },
        target: { x: 0, y: 0.86, z: 0.35 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'rear': {
      const fov = 32;
      const dist = computeFitDistance(VEHICLE_WIDTH * 1.55, VEHICLE_HEIGHT * 1.18, fov, safeAspect, 1.32) + VEHICLE_LENGTH * 0.36;
      return {
        position: { x: 0, y: 0.96, z: -dist },
        target: { x: 0, y: 0.86, z: -0.35 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'top': {
      const fov = 34;
      const dist = computeFitDistance(VEHICLE_WIDTH * 1.4, VEHICLE_LENGTH * 1.05, fov, safeAspect, 1.24);
      return {
        position: { x: 0.01, y: dist + 1.0, z: 0.01 },
        target: { x: 0, y: 0.85, z: 0 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'cockpit': {
      return {
        position: { x: 0.34, y: 1.24, z: 0.08 },
        target: { x: 0.22, y: 1.03, z: 0.92 },
        fov: 56,
        minDistance: MIN_INTERIOR_DISTANCE,
        maxDistance: MAX_INTERIOR_DISTANCE,
      };
    }
    case 'dashboard': {
      return {
        position: { x: -0.06, y: 1.28, z: -0.42 },
        target: { x: 0.02, y: 1.03, z: 0.94 },
        fov: 56,
        minDistance: MIN_INTERIOR_DISTANCE,
        maxDistance: MAX_INTERIOR_DISTANCE,
      };
    }
    case 'secondRow': {
      return {
        position: { x: 0.16, y: 1.34, z: 0.45 },
        target: { x: 0, y: 1.02, z: -1.12 },
        fov: 58,
        minDistance: MIN_INTERIOR_DISTANCE,
        maxDistance: MAX_INTERIOR_DISTANCE,
      };
    }
    case 'fullCabin': {
      const dist = computeFitDistance(3.0, 1.5, 42, safeAspect, 1.15);
      return {
        position: { x: dist * 0.72, y: 1.72, z: dist * 0.48 },
        target: { x: 0.08, y: 1.04, z: 0.12 },
        fov: 42,
        minDistance: MIN_INTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
    case 'hero':
    default: {
      const fov = 34;
      const dist = computeFitDistance(VEHICLE_LENGTH * 0.9, VEHICLE_HEIGHT * 1.18, fov, safeAspect, 1.46);
      return {
        position: {
          x: dist * 0.68,
          y: 1.48,
          z: dist * 0.73,
        },
        target: { x: 0, y: 0.85, z: 0.02 },
        fov,
        minDistance: MIN_EXTERIOR_DISTANCE,
        maxDistance: MAX_EXTERIOR_DISTANCE,
      };
    }
  }
}
