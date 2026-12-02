export type LayoutMode = 'quad' | '360' | 'single' | 'interior';

export type CameraViewId = 'right' | 'left' | 'front' | 'rear' | 'top';

export type MarkSide = 'right' | 'left' | 'front' | 'rear';

export interface InspectionMark {
  id: string;
  number: number;
  side: MarkSide;
  worldPos: Vec3Tuple;
  normal: Vec3Tuple;
  quadX: number;
  quadY: number;
  note: string;
}

export type InteriorSpotId = 'cockpit' | 'dashboard' | 'secondRow' | 'fullCabin';

export type CameraPresetId =
  | 'hero'
  | CameraViewId
  | InteriorSpotId;

export type RenderStyle = 'pbr' | 'clay' | 'wireframe';

export type StudioEnvironment = 'obsidian' | 'daylight';

export type PaintId = 'superWhite' | 'silverMetallic' | 'pearlWhite' | 'greyMetallic' | 'attitudeBlack';

export interface PaintFinish {
  id: PaintId;
  code: string;
  name: string;
  swatchHex: string;
  bodyHex: number;
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  flakeStrength: number;
  decalInk: 'dark' | 'light';
}

export const PAINT_FINISHES: readonly PaintFinish[] = [
  {
    id: 'superWhite',
    code: '040',
    name: 'Super White II',
    swatchHex: '#f4f6f8',
    bodyHex: 0xf4f6f8,
    metalness: 0.08,
    roughness: 0.17,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    flakeStrength: 0.05,
    decalInk: 'dark',
  },
  {
    id: 'silverMetallic',
    code: '1D4',
    name: 'Silver Metallic',
    swatchHex: '#c6ccd2',
    bodyHex: 0xc2c8ce,
    metalness: 0.72,
    roughness: 0.21,
    clearcoat: 0.98,
    clearcoatRoughness: 0.05,
    flakeStrength: 0.24,
    decalInk: 'dark',
  },
  {
    id: 'pearlWhite',
    code: '070',
    name: 'White Pearl Crystal Shine',
    swatchHex: '#edece6',
    bodyHex: 0xedece6,
    metalness: 0.18,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
    flakeStrength: 0.15,
    decalInk: 'dark',
  },
  {
    id: 'greyMetallic',
    code: '1G3',
    name: 'Alumina Grey Metallic',
    swatchHex: '#7d858c',
    bodyHex: 0x767e85,
    metalness: 0.68,
    roughness: 0.24,
    clearcoat: 0.96,
    clearcoatRoughness: 0.07,
    flakeStrength: 0.22,
    decalInk: 'light',
  },
  {
    id: 'attitudeBlack',
    code: '218',
    name: 'Attitude Black Mica',
    swatchHex: '#181c22',
    bodyHex: 0x181c22,
    metalness: 0.48,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
    flakeStrength: 0.2,
    decalInk: 'light',
  },
] as const;

export type InteractivePartId = 'frontDoors' | 'tailgate' | 'headlights';

export interface HoveredPartInfo {
  id: InteractivePartId;
  label: string;
  actionHint: string;
  screenX: number;
  screenY: number;
}

export interface InnovaSceneState {
  layoutMode: LayoutMode;
  activeSingleView: CameraViewId;
  interiorSpot: InteriorSpotId;
  paintId: PaintId;
  liveryEnabled: boolean;
  renderStyle: RenderStyle;
  studioEnv: StudioEnvironment;
  doorsOpen: boolean;
  tailgateOpen: boolean;
  wheelSteerAngled: boolean;
  lightsOn: boolean;
  autoSpin: boolean;
  showDimensions: boolean;
  markMode: boolean;
}

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface CameraPose {
  position: Vec3Tuple;
  target: Vec3Tuple;
  fov: number;
  minDistance: number;
  maxDistance: number;
}

export interface QuadViewportRect {
  id: Exclude<CameraViewId, 'top'>;
  label: string;
  cssLeft: number;
  cssTop: number;
  glX: number;
  glY: number;
  width: number;
  height: number;
  aspect: number;
}

/** Factory dimensions of Toyota Innova AN140 (meters) */
export const INNOVA_SPECS = {
  lengthMm: '4,735 mm',
  widthMm: '1,830 mm',
  heightMm: '1,795 mm',
  wheelbaseMm: '2,750 mm',
} as const;
