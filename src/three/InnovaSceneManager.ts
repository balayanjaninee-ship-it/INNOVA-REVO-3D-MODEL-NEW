import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import type {
  CameraViewId,
  HoveredPartInfo,
  InnovaSceneState,
  InspectionMark,
  InteractivePartId,
  MarkSide,
  StudioEnvironment,
  Vec3Tuple,
} from '../types/viewer';
import {
  MAX_EXTERIOR_DISTANCE,
  MIN_INTERIOR_DISTANCE,
  clamp,
  computeAzimuthDegrees,
  computeOrthoFrustum,
  dampValue,
  getCameraPresetPose,
  inferMarkSideFromHit,
  ndcToQuadPercent,
} from '../utils/cameraMath';
import { createInnovaModel, type InnovaModelController } from './innovaModel';
import { createCycloramaStudio, type CycloramaStudioRig } from './studioEnvironment';
import { createInnovaTextures, type InnovaTextureSet } from './textures';

export interface MarkHitResult {
  side: MarkSide;
  worldPos: Vec3Tuple;
  normal: Vec3Tuple;
  quadX: number;
  quadY: number;
}

export interface SceneManagerCallbacks {
  onPartClick: (part: InteractivePartId) => void;
  onPartHover: (info: HoveredPartInfo | null) => void;
  onPlaceMark?: (hit: MarkHitResult) => void;
  onAzimuthChange?: (degrees: number) => void;
  onContextLost: (lost: boolean) => void;
}

interface OrthoViewConfig {
  zoom: number;
  targetZoom: number;
  panX: number;
  panY: number;
  targetPanX: number;
  targetPanY: number;
  reqW: number;
  reqH: number;
}

type OrthoKey = CameraViewId;
type ViewportPane = 'persp' | OrthoKey;

// Pre-allocated scratch math helpers (zero per-frame GC allocations)
const _mouseNdc = new THREE.Vector2();
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _orbitOffset = new THREE.Vector3();
const _normalMatrix = new THREE.Matrix3();
const _worldNormal = new THREE.Vector3();
const _projVec = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 0, 1);

const PART_LABELS: Record<InteractivePartId, { label: string; hint: string }> = {
  frontDoors: { label: 'Front Doors', hint: 'Click to open / close' },
  tailgate: { label: 'Rear Tailgate', hint: 'Click to lift / close' },
  headlights: { label: 'Bi-LED Projector Headlamps', hint: 'Click to toggle lights' },
};

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class InnovaSceneManager {
  public readonly isSoftwareGl: boolean;

  private readonly container: HTMLElement;
  private readonly callbacks: SceneManagerCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly textures: InnovaTextureSet;
  private readonly studio: CycloramaStudioRig;
  private readonly model: InnovaModelController;

  // 3D Inspection mark pins overlay
  private readonly markPinsGroup = new THREE.Group();
  private readonly pinSphereGeo = new THREE.SphereGeometry(0.038, 16, 12);
  private readonly pinRingGeo = new THREE.RingGeometry(0.044, 0.064, 20);
  private readonly pinRedMat = new THREE.MeshBasicMaterial({ color: 0xdc2626 });
  private readonly pinWhiteMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
  });

  // 1 Perspective Camera (360° & Cabin Interior) + 5 True Orthographic Elevations
  private readonly perspCamera: THREE.PerspectiveCamera;
  private readonly orthoCameras: Record<OrthoKey, THREE.OrthographicCamera>;
  private readonly orthoState: Record<OrthoKey, OrthoViewConfig>;
  private readonly controls: OrbitControls;

  // Lighting & Fog
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;

  // Raycasting
  private readonly raycaster = new THREE.Raycaster();
  private readonly surfaceRaycaster = new THREE.Raycaster();
  private lastHoverRaycastMs = 0;
  private hoveredPartId: InteractivePartId | null = null;
  private lastReportedAzimuth = -1;

  // Perspective camera transition state
  private transitionActive = false;
  private transitionTargetPos = new THREE.Vector3();
  private transitionTargetLook = new THREE.Vector3();
  private transitionTargetFov = 34;

  // Animated kinematics
  private doorsCurrent = 0;
  private tailgateCurrent = 0;
  private steerCurrent = 0;
  private interiorBoostCurrent = 0;

  // Orthographic pane pan interaction
  private activeOrthoDrag: {
    key: OrthoKey;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    viewportW: number;
    viewportH: number;
  } | null = null;
  private pointerDownPos = { x: 0, y: 0 };

  // State & on-demand render loop
  private state: InnovaSceneState;
  private width = 1;
  private height = 1;
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private lastTickTime = performance.now();
  private disposed = false;

  // Listeners
  private readonly resizeObserver: ResizeObserver;
  private readonly boundPointerDown: (e: PointerEvent) => void;
  private readonly boundPointerMove: (e: PointerEvent) => void;
  private readonly boundPointerUp: (e: PointerEvent) => void;
  private readonly boundWheel: (e: WheelEvent) => void;
  private readonly boundDblClick: (e: MouseEvent) => void;
  private readonly boundContextLost: (e: Event) => void;
  private readonly boundContextRestored: () => void;

  constructor(
    container: HTMLElement,
    initialState: InnovaSceneState,
    callbacks: SceneManagerCallbacks,
  ) {
    this.container = container;
    this.state = { ...initialState };
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareGl();

    this.width = Math.max(container.clientWidth, 1);
    this.height = Math.max(container.clientHeight, 1);

    // 1. WebGLRenderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    canvas.setAttribute('data-testid', 'innova-webgl-canvas');
    container.appendChild(canvas);

    // 2. Scene & Fog
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#f4f6f9');
    this.fog = new THREE.Fog('#f4f6f9', 18, 44);
    this.scene.fog = this.fog;

    // 3. Textures & Cyclorama Showroom Studio
    this.textures = createInnovaTextures(
      this.renderer.capabilities.getMaxAnisotropy(),
      () => this.requestRender(),
    );
    this.studio = createCycloramaStudio(this.renderer, this.textures, this.isSoftwareGl);
    this.scene.add(this.studio.group);

    // 4. Studio 3-Point Rig + Overhead Softbox
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xd2d8e2, 1.12);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff4e4, 1.85);
    this.keyLight.position.set(6.2, 8.6, 6.2);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 1.0;
    this.keyLight.shadow.camera.far = 24.0;
    const d = 4.6;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xc2dcff, 0.85);
    this.rimLight.position.set(-5.8, 5.2, -6.6);
    this.scene.add(this.rimLight);

    this.fillLight = new THREE.DirectionalLight(0xe4edf8, 0.68);
    this.fillLight.position.set(-6.0, 3.0, 3.6);
    this.scene.add(this.fillLight);

    if (!this.isSoftwareGl) {
      RectAreaLightUniformsLib.init();
      const overheadSoftbox = new THREE.RectAreaLight(0xffffff, 2.4, 6.0, 1.9);
      overheadSoftbox.position.set(0, 4.45, 0);
      overheadSoftbox.lookAt(0, 0.9, 0);
      this.scene.add(overheadSoftbox);
    }

    // 5. Toyota Innova AN140 Model
    this.model = createInnovaModel(this.textures, this.isSoftwareGl);
    this.applyStaticModelState(this.state);
    this.doorsCurrent = this.state.doorsOpen ? 1 : 0;
    this.tailgateCurrent = this.state.tailgateOpen ? 1 : 0;
    this.steerCurrent = this.state.wheelSteerAngled ? 1 : 0;
    this.model.setFrontDoorsOpenAmount(this.doorsCurrent);
    this.model.setTailgateOpenAmount(this.tailgateCurrent);
    this.model.setWheelSteerAmount(this.steerCurrent);
    this.scene.add(this.model.root);
    this.scene.add(this.markPinsGroup);

    // 6. Perspective Camera & Damped OrbitControls
    const heroPose = getCameraPresetPose('hero', this.width / this.height);
    this.perspCamera = new THREE.PerspectiveCamera(
      heroPose.fov,
      this.width / this.height,
      0.08,
      100,
    );
    this.perspCamera.position.set(heroPose.position.x, heroPose.position.y, heroPose.position.z);

    this.controls = new OrbitControls(this.perspCamera, canvas);
    this.controls.target.set(heroPose.target.x, heroPose.target.y, heroPose.target.z);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = heroPose.minDistance;
    this.controls.maxDistance = heroPose.maxDistance;
    this.controls.minAzimuthAngle = -Infinity;
    this.controls.maxAzimuthAngle = Infinity;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minPolarAngle = 0.06;
    this.controls.autoRotateSpeed = 1.45;
    this.controls.enabled =
      this.state.layoutMode === '360' || this.state.layoutMode === 'interior';
    this.controls.update();

    this.controls.addEventListener('start', () => {
      this.transitionActive = false;
    });
    this.controls.addEventListener('change', () => {
      this.reportAzimuth();
      this.requestRender();
    });

    // 7. Five True Orthographic CAD Cameras
    const createOrtho = (
      pos: [number, number, number],
      look: [number, number, number],
      up: [number, number, number] = [0, 1, 0],
    ) => {
      const cam = new THREE.OrthographicCamera(-3, 3, 2, -2, 0.1, 45);
      cam.up.set(...up);
      cam.position.set(...pos);
      cam.lookAt(...look);
      return cam;
    };

    this.orthoCameras = {
      right: createOrtho([-8.0, 0.90, 0], [0, 0.90, 0]),
      left: createOrtho([8.0, 0.90, 0], [0, 0.90, 0]),
      front: createOrtho([0, 0.88, 8.0], [0, 0.88, 0]),
      rear: createOrtho([0, 0.88, -8.0], [0, 0.88, 0]),
      top: createOrtho([0, 8.5, 0], [0, 0, 0], [-1, 0, 0]),
    };

    this.orthoState = {
      right: { zoom: 1, targetZoom: 1, panX: 0, panY: 0, targetPanX: 0, targetPanY: 0, reqW: 5.75, reqH: 2.38 },
      left: { zoom: 1, targetZoom: 1, panX: 0, panY: 0, targetPanX: 0, targetPanY: 0, reqW: 5.75, reqH: 2.38 },
      front: { zoom: 1, targetZoom: 1, panX: 0, panY: 0, targetPanX: 0, targetPanY: 0, reqW: 3.1, reqH: 2.38 },
      rear: { zoom: 1, targetZoom: 1, panX: 0, panY: 0, targetPanX: 0, targetPanY: 0, reqW: 3.1, reqH: 2.38 },
      top: { zoom: 1, targetZoom: 1, panX: 0, panY: 0, targetPanX: 0, targetPanY: 0, reqW: 6.2, reqH: 2.95 },
    };

    this.raycaster.layers.set(1);
    this.surfaceRaycaster.layers.enableAll();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.perspCamera);
    }

    // 8. Event Listeners & ResizeObserver
    this.boundPointerDown = this.handlePointerDown.bind(this);
    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);
    this.boundWheel = this.handleWheel.bind(this);
    this.boundDblClick = this.handleDoubleClick.bind(this);
    this.boundContextLost = (e: Event) => {
      e.preventDefault();
      this.callbacks.onContextLost(true);
    };
    this.boundContextRestored = () => {
      this.callbacks.onContextLost(false);
      this.requestRender();
    };

    canvas.addEventListener('pointerdown', this.boundPointerDown, { capture: true });
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    canvas.addEventListener('wheel', this.boundWheel, { passive: false, capture: true });
    canvas.addEventListener('dblclick', this.boundDblClick);
    canvas.addEventListener('webglcontextlost', this.boundContextLost);
    canvas.addEventListener('webglcontextrestored', this.boundContextRestored);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.applyStudioEnvironment(this.state.studioEnv);
    this.reportAzimuth();
    this.requestRender();
  }

  private applyStaticModelState(state: InnovaSceneState): void {
    this.model.setPaint(state.paintId);
    this.model.setRenderStyle(state.renderStyle);
    this.model.setLiveryVisible(state.liveryEnabled);
    this.model.setLightsOn(state.lightsOn);
    this.model.setShowDimensions(state.showDimensions);
  }

  public updateState(nextState: InnovaSceneState, triggerResetGlide = false): void {
    const prev = this.state;
    this.state = { ...nextState };

    if (prev.studioEnv !== nextState.studioEnv) {
      this.applyStudioEnvironment(nextState.studioEnv);
    }
    if (prev.paintId !== nextState.paintId) {
      this.model.setPaint(nextState.paintId);
    }
    if (prev.renderStyle !== nextState.renderStyle) {
      this.model.setRenderStyle(nextState.renderStyle);
    }
    if (prev.liveryEnabled !== nextState.liveryEnabled) {
      this.model.setLiveryVisible(nextState.liveryEnabled);
    }
    if (prev.lightsOn !== nextState.lightsOn) {
      this.model.setLightsOn(nextState.lightsOn);
    }
    if (prev.showDimensions !== nextState.showDimensions) {
      this.model.setShowDimensions(nextState.showDimensions);
    }

    const isPersp =
      nextState.layoutMode === '360' || nextState.layoutMode === 'interior';
    this.controls.enabled = isPersp;
    this.controls.autoRotate =
      !this.isSoftwareGl && nextState.layoutMode === '360' && nextState.autoSpin;

    if (nextState.layoutMode === '360' && (triggerResetGlide || prev.layoutMode !== '360')) {
      this.startPerspTransition('hero');
    } else if (
      nextState.layoutMode === 'interior' &&
      (triggerResetGlide ||
        prev.layoutMode !== 'interior' ||
        prev.interiorSpot !== nextState.interiorSpot)
    ) {
      this.startPerspTransition(nextState.interiorSpot);
    }

    if (prev.markMode !== nextState.markMode) {
      this.renderer.domElement.style.cursor = nextState.markMode ? 'crosshair' : 'grab';
      if (nextState.markMode) {
        this.hoveredPartId = null;
        this.callbacks.onPartHover(null);
      }
    }

    this.requestRender();
  }

  public setInspectionMarks(marks: readonly InspectionMark[]): void {
    while (this.markPinsGroup.children.length > 0) {
      this.markPinsGroup.remove(this.markPinsGroup.children[0]);
    }
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      const pin = new THREE.Group();
      const nx = m.normal.x;
      const ny = m.normal.y;
      const nz = m.normal.z;
      pin.position.set(
        m.worldPos.x + nx * 0.024,
        m.worldPos.y + ny * 0.024,
        m.worldPos.z + nz * 0.024,
      );

      const dot = new THREE.Mesh(this.pinSphereGeo, this.pinRedMat);
      pin.add(dot);

      const ring = new THREE.Mesh(this.pinRingGeo, this.pinWhiteMat);
      _worldNormal.set(nx, ny, nz);
      if (_worldNormal.lengthSq() > 0.01) {
        _worldNormal.normalize();
        ring.quaternion.setFromUnitVectors(_upVec, _worldNormal);
      }
      pin.add(ring);

      this.markPinsGroup.add(pin);
    }
    this.requestRender();
  }

  public captureFourViewSnapshots(
    snapW = 640,
    snapH = 380,
  ): Record<MarkSide, string> {
    const out: Record<MarkSide, string> = {
      right: '',
      left: '',
      front: '',
      rear: '',
    };
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = snapW;
    tempCanvas.height = snapH;
    const ctx2d = tempCanvas.getContext('2d');
    if (!ctx2d) return out;

    const prevPinsVisible = this.markPinsGroup.visible;
    this.markPinsGroup.visible = false;
    this.studio.setReflectorVisible(false);

    const prevPr = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(snapW, snapH, false);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, snapW, snapH);

    const sides: MarkSide[] = ['right', 'left', 'front', 'rear'];
    for (let i = 0; i < sides.length; i++) {
      const side = sides[i];
      const cam = this.orthoCameras[side];
      const cfg = this.orthoState[side];
      const f = computeOrthoFrustum(snapW, snapH, cfg.reqW, cfg.reqH, 1, 0, 0);
      cam.left = f.left;
      cam.right = f.right;
      cam.top = f.top;
      cam.bottom = f.bottom;
      cam.updateProjectionMatrix();

      this.renderer.clear();
      this.renderer.render(this.scene, cam);

      ctx2d.clearRect(0, 0, snapW, snapH);
      ctx2d.drawImage(this.renderer.domElement, 0, 0, snapW, snapH, 0, 0, snapW, snapH);
      out[side] = tempCanvas.toDataURL('image/png');
    }

    this.markPinsGroup.visible = prevPinsVisible;
    this.renderer.setPixelRatio(prevPr);
    this.renderer.setSize(this.width, this.height, false);
    this.renderFrame();
    return out;
  }

  public resetAllCameras(): void {
    if (this.state.layoutMode === 'interior') {
      this.startPerspTransition(this.state.interiorSpot);
    } else {
      this.startPerspTransition('hero');
    }

    (Object.keys(this.orthoState) as OrthoKey[]).forEach((k) => {
      const cfg = this.orthoState[k];
      cfg.targetZoom = 1;
      cfg.targetPanX = 0;
      cfg.targetPanY = 0;
      if (this.isSoftwareGl) {
        cfg.zoom = 1;
        cfg.panX = 0;
        cfg.panY = 0;
      }
    });
    this.requestRender();
  }

  public stepOrbit360(deltaDeg: number): void {
    const rad = THREE.MathUtils.degToRad(deltaDeg);
    _orbitOffset.subVectors(this.perspCamera.position, this.controls.target);
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);
    const nextX = _orbitOffset.x * cosA + _orbitOffset.z * sinA;
    const nextZ = -_orbitOffset.x * sinA + _orbitOffset.z * cosA;
    this.transitionTargetLook.copy(this.controls.target);
    this.transitionTargetPos.set(
      this.controls.target.x + nextX,
      this.perspCamera.position.y,
      this.controls.target.z + nextZ,
    );
    this.transitionTargetFov = this.perspCamera.fov;

    if (this.isSoftwareGl) {
      this.perspCamera.position.copy(this.transitionTargetPos);
      this.controls.update();
      this.transitionActive = false;
      this.reportAzimuth();
    } else {
      this.transitionActive = true;
    }
    this.requestRender();
  }

  private startPerspTransition(preset: 'hero' | InnovaSceneState['interiorSpot']): void {
    const pose = getCameraPresetPose(preset, this.width / Math.max(this.height, 1));
    const isInterior = preset !== 'hero';
    this.controls.minDistance = pose.minDistance;
    this.controls.maxDistance = pose.maxDistance;
    this.controls.maxPolarAngle = isInterior ? Math.PI * 0.74 : Math.PI * 0.49;

    this.transitionTargetPos.set(pose.position.x, pose.position.y, pose.position.z);
    this.transitionTargetLook.set(pose.target.x, pose.target.y, pose.target.z);
    this.transitionTargetFov = pose.fov;

    if (this.isSoftwareGl) {
      this.perspCamera.position.copy(this.transitionTargetPos);
      this.controls.target.copy(this.transitionTargetLook);
      this.perspCamera.fov = this.transitionTargetFov;
      this.perspCamera.updateProjectionMatrix();
      this.controls.update();
      this.transitionActive = false;
      this.reportAzimuth();
    } else {
      this.transitionActive = true;
    }
    this.requestRender();
  }

  private reportAzimuth(): void {
    if (!this.callbacks.onAzimuthChange) return;
    const dx = this.perspCamera.position.x - this.controls.target.x;
    const dz = this.perspCamera.position.z - this.controls.target.z;
    const normalized = computeAzimuthDegrees(dx, dz);
    if (normalized !== this.lastReportedAzimuth) {
      this.lastReportedAzimuth = normalized;
      this.callbacks.onAzimuthChange(normalized);
    }
  }

  private applyStudioEnvironment(env: StudioEnvironment): void {
    this.studio.applyTheme(env, this.scene, this.fog);
    if (env === 'daylight') {
      this.renderer.toneMappingExposure = 1.04;
      this.hemiLight.color.set(0xffffff);
      this.hemiLight.groundColor.set(0xd2d8e2);
      this.hemiLight.intensity = 1.12;
      this.keyLight.intensity = 1.85;
      this.rimLight.intensity = 0.85;
      this.fillLight.intensity = 0.68;
    } else {
      this.renderer.toneMappingExposure = 1.08;
      this.hemiLight.color.set(0xdbe8ff);
      this.hemiLight.groundColor.set(0x1e242e);
      this.hemiLight.intensity = 0.85;
      this.keyLight.intensity = 2.35;
      this.rimLight.intensity = 1.3;
      this.fillLight.intensity = 0.54;
    }
    this.requestRender();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.requestRender();
  }

  private getPaneAtClientPos(clientX: number, clientY: number): {
    pane: ViewportPane;
    localX: number;
    localY: number;
    paneW: number;
    paneH: number;
  } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    if (this.state.layoutMode === '360' || this.state.layoutMode === 'interior') {
      return {
        pane: 'persp',
        localX: x,
        localY: y,
        paneW: rect.width,
        paneH: rect.height,
      };
    }

    if (this.state.layoutMode === 'single') {
      return {
        pane: this.state.activeSingleView,
        localX: x,
        localY: y,
        paneW: rect.width,
        paneH: rect.height,
      };
    }

    const halfW = rect.width * 0.5;
    const halfH = rect.height * 0.5;
    const isRight = x >= halfW;
    const isBottom = y >= halfH;

    if (!isRight && !isBottom) {
      return { pane: 'right', localX: x, localY: y, paneW: halfW, paneH: halfH };
    }
    if (isRight && !isBottom) {
      return { pane: 'left', localX: x - halfW, localY: y, paneW: halfW, paneH: halfH };
    }
    if (!isRight && isBottom) {
      return { pane: 'front', localX: x, localY: y - halfH, paneW: halfW, paneH: halfH };
    }
    return {
      pane: 'rear',
      localX: x - halfW,
      localY: y - halfH,
      paneW: halfW,
      paneH: halfH,
    };
  }

  private handlePointerDown(e: PointerEvent): void {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    const hit = this.getPaneAtClientPos(e.clientX, e.clientY);

    if (hit.pane === 'persp') {
      this.controls.enabled = true;
      this.activeOrthoDrag = null;
    } else {
      this.controls.enabled = false;
      const cfg = this.orthoState[hit.pane];
      this.activeOrthoDrag = {
        key: hit.pane,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: cfg.targetPanX,
        startPanY: cfg.targetPanY,
        viewportW: hit.paneW,
        viewportH: hit.paneH,
      };
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.activeOrthoDrag) {
      const drag = this.activeOrthoDrag;
      const cfg = this.orthoState[drag.key];
      const { viewW, viewH } = computeOrthoFrustum(
        drag.viewportW,
        drag.viewportH,
        cfg.reqW,
        cfg.reqH,
        cfg.zoom,
        cfg.panX,
        cfg.panY,
      );

      const dxWorld =
        -((e.clientX - drag.startX) / Math.max(drag.viewportW, 1)) * (viewW / cfg.zoom);
      const dyWorld =
        ((e.clientY - drag.startY) / Math.max(drag.viewportH, 1)) * (viewH / cfg.zoom);

      cfg.targetPanX = clamp(drag.startPanX + dxWorld, -2.8, 2.8);
      cfg.targetPanY = clamp(drag.startPanY + dyWorld, -1.8, 1.8);
      if (this.isSoftwareGl) {
        cfg.panX = cfg.targetPanX;
        cfg.panY = cfg.targetPanY;
      }
      this.requestRender();
      return;
    }

    const now = performance.now();
    if (now - this.lastHoverRaycastMs < 48) return;
    this.lastHoverRaycastMs = now;

    if (this.state.markMode) {
      const hit = this.getPaneAtClientPos(e.clientX, e.clientY);
      const hitSurface = this.raycastModelSurface(
        hit.pane,
        hit.localX,
        hit.localY,
        hit.paneW,
        hit.paneH,
      );
      this.renderer.domElement.style.cursor = hitSurface ? 'crosshair' : 'default';
      return;
    }

    const hit = this.getPaneAtClientPos(e.clientX, e.clientY);
    const part = this.raycastPane(hit.pane, hit.localX, hit.localY, hit.paneW, hit.paneH);
    if (part !== this.hoveredPartId) {
      this.hoveredPartId = part;
      this.renderer.domElement.style.cursor = part ? 'pointer' : 'grab';
      if (part) {
        this.callbacks.onPartHover({
          id: part,
          label: PART_LABELS[part].label,
          actionHint: PART_LABELS[part].hint,
          screenX: e.clientX,
          screenY: e.clientY,
        });
      } else {
        this.callbacks.onPartHover(null);
      }
    } else if (part) {
      this.callbacks.onPartHover({
        id: part,
        label: PART_LABELS[part].label,
        actionHint: PART_LABELS[part].hint,
        screenX: e.clientX,
        screenY: e.clientY,
      });
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    const moved = Math.hypot(
      e.clientX - this.pointerDownPos.x,
      e.clientY - this.pointerDownPos.y,
    );
    this.activeOrthoDrag = null;
    this.controls.enabled =
      this.state.layoutMode === '360' || this.state.layoutMode === 'interior';

    if (moved < 6) {
      const hit = this.getPaneAtClientPos(e.clientX, e.clientY);
      if (this.state.markMode && this.callbacks.onPlaceMark) {
        const markHit = this.raycastModelSurface(
          hit.pane,
          hit.localX,
          hit.localY,
          hit.paneW,
          hit.paneH,
        );
        if (markHit) {
          this.callbacks.onPlaceMark(markHit);
          return;
        }
      }
      const part = this.raycastPane(hit.pane, hit.localX, hit.localY, hit.paneW, hit.paneH);
      if (part) {
        this.callbacks.onPartClick(part);
      }
    }
  }

  private handleWheel(e: WheelEvent): void {
    const hit = this.getPaneAtClientPos(e.clientX, e.clientY);
    if (hit.pane === 'persp') {
      this.controls.enabled = true;
      return;
    }

    e.preventDefault();
    e.stopImmediatePropagation();
    this.controls.enabled = false;

    const cfg = this.orthoState[hit.pane];
    const factor = e.deltaY > 0 ? 0.9 : 1.11;
    cfg.targetZoom = clamp(cfg.targetZoom * factor, 0.58, 2.6);
    if (this.isSoftwareGl) {
      cfg.zoom = cfg.targetZoom;
    }
    this.requestRender();
  }

  private handleDoubleClick(e: MouseEvent): void {
    const hit = this.getPaneAtClientPos(e.clientX, e.clientY);
    if (hit.pane === 'persp') {
      this.startPerspTransition(
        this.state.layoutMode === 'interior' ? this.state.interiorSpot : 'hero',
      );
    } else {
      const cfg = this.orthoState[hit.pane];
      cfg.targetZoom = 1;
      cfg.targetPanX = 0;
      cfg.targetPanY = 0;
      if (this.isSoftwareGl) {
        cfg.zoom = 1;
        cfg.panX = 0;
        cfg.panY = 0;
      }
      this.requestRender();
    }
  }

  private raycastPane(
    pane: ViewportPane,
    localX: number,
    localY: number,
    paneW: number,
    paneH: number,
  ): InteractivePartId | null {
    if (paneW <= 1 || paneH <= 1) return null;
    _mouseNdc.x = (localX / paneW) * 2 - 1;
    _mouseNdc.y = -(localY / paneH) * 2 + 1;

    if (pane === 'persp') {
      this.perspCamera.aspect = paneW / paneH;
      this.perspCamera.updateProjectionMatrix();
      this.raycaster.setFromCamera(_mouseNdc, this.perspCamera);
    } else {
      this.updateOrthoFrustum(pane, paneW, paneH);
      this.raycaster.setFromCamera(_mouseNdc, this.orthoCameras[pane]);
    }

    const hits = this.raycaster.intersectObjects(this.model.interactiveTargets, false);
    if (hits.length > 0) {
      const part = hits[0].object.userData.interactivePart as InteractivePartId | undefined;
      return part ?? null;
    }
    return null;
  }

  private raycastModelSurface(
    pane: ViewportPane,
    localX: number,
    localY: number,
    paneW: number,
    paneH: number,
  ): MarkHitResult | null {
    if (paneW <= 1 || paneH <= 1) return null;
    _mouseNdc.x = (localX / paneW) * 2 - 1;
    _mouseNdc.y = -(localY / paneH) * 2 + 1;

    if (pane === 'persp') {
      this.perspCamera.aspect = paneW / paneH;
      this.perspCamera.updateProjectionMatrix();
      this.surfaceRaycaster.setFromCamera(_mouseNdc, this.perspCamera);
    } else {
      this.updateOrthoFrustum(pane, paneW, paneH);
      this.surfaceRaycaster.setFromCamera(_mouseNdc, this.orthoCameras[pane]);
    }

    const hits = this.surfaceRaycaster.intersectObject(this.model.root, true);
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const obj = h.object as THREE.Mesh;
      if (!obj.isMesh || !obj.visible) continue;

      const worldPos: Vec3Tuple = {
        x: h.point.x,
        y: h.point.y,
        z: h.point.z,
      };
      if (h.face) {
        _normalMatrix.getNormalMatrix(obj.matrixWorld);
        _worldNormal.copy(h.face.normal).applyMatrix3(_normalMatrix).normalize();
      } else {
        _worldNormal.set(h.point.x, h.point.y - 0.88, h.point.z).normalize();
      }
      const normal: Vec3Tuple = {
        x: _worldNormal.x,
        y: _worldNormal.y,
        z: _worldNormal.z,
      };

      const side = inferMarkSideFromHit(
        worldPos,
        normal,
        this.state.layoutMode,
        this.state.activeSingleView,
      );

      // Project onto the unzoomed 640x380 elevation snapshot frustum
      const cam = this.orthoCameras[side];
      const cfg = this.orthoState[side];
      const f = computeOrthoFrustum(640, 380, cfg.reqW, cfg.reqH, 1, 0, 0);
      cam.left = f.left;
      cam.right = f.right;
      cam.top = f.top;
      cam.bottom = f.bottom;
      cam.updateProjectionMatrix();

      _projVec.set(worldPos.x, worldPos.y, worldPos.z).project(cam);
      const { quadX, quadY } = ndcToQuadPercent(_projVec.x, _projVec.y);

      return { side, worldPos, normal, quadX, quadY };
    }
    return null;
  }

  private updateOrthoFrustum(key: OrthoKey, vw: number, vh: number): void {
    const cam = this.orthoCameras[key];
    const cfg = this.orthoState[key];
    const f = computeOrthoFrustum(vw, vh, cfg.reqW, cfg.reqH, cfg.zoom, cfg.panX, cfg.panY);
    cam.left = f.left;
    cam.right = f.right;
    cam.top = f.top;
    cam.bottom = f.bottom;
    cam.updateProjectionMatrix();
  }

  public requestRender(): void {
    if (this.disposed) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }

    this.renderBusy = true;
    this.frameId = requestAnimationFrame(() => {
      if (this.disposed) return;
      this.renderDirty = false;

      const now = performance.now();
      const dt = Math.min((now - this.lastTickTime) / 1000, 0.08);
      this.lastTickTime = now;

      const keepRunning = this.stepSimulation(dt);
      this.renderFrame();

      const done = () => {
        if (this.disposed) return;
        this.renderBusy = false;
        if (this.renderDirty || keepRunning) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }

  private stepSimulation(dt: number): boolean {
    let active = false;

    // 1. Damped kinematics for front doors, rear tailgate, and front wheel steering
    const doorTarget = this.state.doorsOpen ? 1 : 0;
    const tailgateTarget = this.state.tailgateOpen ? 1 : 0;
    const steerTarget = this.state.wheelSteerAngled ? 1 : 0;

    if (this.isSoftwareGl) {
      this.doorsCurrent = doorTarget;
      this.tailgateCurrent = tailgateTarget;
      this.steerCurrent = steerTarget;
      this.model.setFrontDoorsOpenAmount(this.doorsCurrent);
      this.model.setTailgateOpenAmount(this.tailgateCurrent);
      this.model.setWheelSteerAmount(this.steerCurrent);
    } else {
      if (Math.abs(this.doorsCurrent - doorTarget) > 0.002) {
        this.doorsCurrent = dampValue(this.doorsCurrent, doorTarget, 7.5, dt);
        if (Math.abs(this.doorsCurrent - doorTarget) <= 0.002) {
          this.doorsCurrent = doorTarget;
        } else {
          active = true;
        }
        this.model.setFrontDoorsOpenAmount(this.doorsCurrent);
      }

      if (Math.abs(this.tailgateCurrent - tailgateTarget) > 0.002) {
        this.tailgateCurrent = dampValue(this.tailgateCurrent, tailgateTarget, 6.2, dt);
        if (Math.abs(this.tailgateCurrent - tailgateTarget) <= 0.002) {
          this.tailgateCurrent = tailgateTarget;
        } else {
          active = true;
        }
        this.model.setTailgateOpenAmount(this.tailgateCurrent);
      }

      if (Math.abs(this.steerCurrent - steerTarget) > 0.002) {
        this.steerCurrent = dampValue(this.steerCurrent, steerTarget, 7.5, dt);
        if (Math.abs(this.steerCurrent - steerTarget) <= 0.002) {
          this.steerCurrent = steerTarget;
        } else {
          active = true;
        }
        this.model.setWheelSteerAmount(this.steerCurrent);
      }
    }

    // 2. Interior glass clarity boost when inspecting cabin or zooming close
    let targetBoost = this.state.layoutMode === 'interior' ? 1.0 : 0.0;
    if (this.state.layoutMode === '360') {
      const dist = this.perspCamera.position.distanceTo(this.controls.target);
      targetBoost = clamp((2.9 - dist) / 1.5, 0, 1);
    }
    if (Math.abs(this.interiorBoostCurrent - targetBoost) > 0.004) {
      if (this.isSoftwareGl) {
        this.interiorBoostCurrent = targetBoost;
      } else {
        this.interiorBoostCurrent = dampValue(this.interiorBoostCurrent, targetBoost, 7, dt);
        active = true;
      }
      this.model.setInteriorVisibilityBoost(this.interiorBoostCurrent);
    }

    // 3. Smooth perspective camera transition
    if (this.transitionActive) {
      const k = 7.2;
      const alpha = 1 - Math.exp(-k * dt);
      _targetPos.copy(this.perspCamera.position).lerp(this.transitionTargetPos, alpha);
      _targetLook.copy(this.controls.target).lerp(this.transitionTargetLook, alpha);

      this.perspCamera.position.copy(_targetPos);
      this.controls.target.copy(_targetLook);

      const nextFov = dampValue(this.perspCamera.fov, this.transitionTargetFov, 7.2, dt);
      if (Math.abs(nextFov - this.perspCamera.fov) > 0.02) {
        this.perspCamera.fov = nextFov;
        this.perspCamera.updateProjectionMatrix();
      }

      if (
        this.perspCamera.position.distanceToSquared(this.transitionTargetPos) < 0.00015 &&
        this.controls.target.distanceToSquared(this.transitionTargetLook) < 0.00015
      ) {
        this.perspCamera.position.copy(this.transitionTargetPos);
        this.controls.target.copy(this.transitionTargetLook);
        this.perspCamera.fov = this.transitionTargetFov;
        this.perspCamera.updateProjectionMatrix();
        this.transitionActive = false;
      } else {
        active = true;
      }
    }

    // 4. OrbitControls damping & continuous 360° turntable spin
    if (this.state.layoutMode === '360' || this.state.layoutMode === 'interior') {
      const prevX = this.perspCamera.position.x;
      const prevY = this.perspCamera.position.y;
      const prevZ = this.perspCamera.position.z;
      this.controls.update();
      this.reportAzimuth();
      if (
        this.controls.autoRotate ||
        Math.abs(this.perspCamera.position.x - prevX) +
          Math.abs(this.perspCamera.position.y - prevY) +
          Math.abs(this.perspCamera.position.z - prevZ) >
          0.00015
      ) {
        active = true;
      }
      if (this.controls.autoRotate) {
        this.model.spinWheels(dt * 0.45);
      }
    }

    // 5. Damped orthographic zoom & pan
    if (!this.isSoftwareGl) {
      const keys: OrthoKey[] = ['right', 'left', 'front', 'rear', 'top'];
      for (let i = 0; i < keys.length; i++) {
        const cfg = this.orthoState[keys[i]];
        cfg.zoom = THREE.MathUtils.damp(cfg.zoom, cfg.targetZoom, 10, dt);
        cfg.panX = THREE.MathUtils.damp(cfg.panX, cfg.targetPanX, 12, dt);
        cfg.panY = THREE.MathUtils.damp(cfg.panY, cfg.targetPanY, 12, dt);

        if (
          Math.abs(cfg.zoom - cfg.targetZoom) > 0.0008 ||
          Math.abs(cfg.panX - cfg.targetPanX) > 0.0008 ||
          Math.abs(cfg.panY - cfg.targetPanY) > 0.0008
        ) {
          active = true;
        } else {
          cfg.zoom = cfg.targetZoom;
          cfg.panX = cfg.targetPanX;
          cfg.panY = cfg.targetPanY;
        }
      }
    }

    return active;
  }

  private renderFrame(): void {
    const w = this.width;
    const h = this.height;

    if (this.state.layoutMode === '360' || this.state.layoutMode === 'interior') {
      this.studio.setReflectorVisible(this.state.layoutMode === '360');
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.clear();
      this.perspCamera.aspect = w / Math.max(h, 1);
      this.perspCamera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.perspCamera);
      return;
    }

    if (this.state.layoutMode === 'single') {
      this.studio.setReflectorVisible(false);
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, w, h);
      this.renderer.clear();
      this.updateOrthoFrustum(this.state.activeSingleView, w, h);
      this.renderer.render(this.scene, this.orthoCameras[this.state.activeSingleView]);
      return;
    }

    // Synchronized 4-View Orthographic Elevation Sheet
    const halfW = Math.floor(w * 0.5);
    const halfH = Math.floor(h * 0.5);
    const rightW = w - halfW;
    const bottomH = h - halfH;

    this.studio.setReflectorVisible(false);
    this.renderer.setScissorTest(true);

    // Quadrant 1 (Top-Left): Right Side View
    this.renderer.setViewport(0, bottomH, halfW, halfH);
    this.renderer.setScissor(0, bottomH, halfW, halfH);
    this.renderer.clear();
    this.updateOrthoFrustum('right', halfW, halfH);
    this.renderer.render(this.scene, this.orthoCameras.right);

    // Quadrant 2 (Top-Right): Left Side View
    this.renderer.setViewport(halfW, bottomH, rightW, halfH);
    this.renderer.setScissor(halfW, bottomH, rightW, halfH);
    this.renderer.clear();
    this.updateOrthoFrustum('left', rightW, halfH);
    this.renderer.render(this.scene, this.orthoCameras.left);

    // Quadrant 3 (Bottom-Left): Front View
    this.renderer.setViewport(0, 0, halfW, bottomH);
    this.renderer.setScissor(0, 0, halfW, bottomH);
    this.renderer.clear();
    this.updateOrthoFrustum('front', halfW, bottomH);
    this.renderer.render(this.scene, this.orthoCameras.front);

    // Quadrant 4 (Bottom-Right): Rear View
    this.renderer.setViewport(halfW, 0, rightW, bottomH);
    this.renderer.setScissor(halfW, 0, rightW, bottomH);
    this.renderer.clear();
    this.updateOrthoFrustum('rear', rightW, bottomH);
    this.renderer.render(this.scene, this.orthoCameras.rear);

    this.renderer.setScissorTest(false);
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.boundPointerDown, { capture: true });
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);
    canvas.removeEventListener('wheel', this.boundWheel, { capture: true });
    canvas.removeEventListener('dblclick', this.boundDblClick);
    canvas.removeEventListener('webglcontextlost', this.boundContextLost);
    canvas.removeEventListener('webglcontextrestored', this.boundContextRestored);

    this.controls.dispose();
    this.pinSphereGeo.dispose();
    this.pinRingGeo.dispose();
    this.pinRedMat.dispose();
    this.pinWhiteMat.dispose();
    this.model.dispose();
    this.studio.dispose();
    this.textures.dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
