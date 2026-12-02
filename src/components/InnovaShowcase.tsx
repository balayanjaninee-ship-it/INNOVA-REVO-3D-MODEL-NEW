import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Armchair,
  DoorOpen,
  Lightbulb,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { InnovaSceneManager, type MarkHitResult } from '../three/InnovaSceneManager';
import {
  INNOVA_SPECS,
  PAINT_FINISHES,
  type CameraViewId,
  type HoveredPartInfo,
  type InnovaSceneState,
  type InspectionMark,
  type InteractivePartId,
  type InteriorSpotId,
  type MarkSide,
  type PaintId,
  type RenderStyle,
} from '../types/viewer';
import { FourViewSheet } from './FourViewSheet';

const INITIAL_STATE: InnovaSceneState = {
  layoutMode: 'single',
  activeSingleView: 'front',
  interiorSpot: 'cockpit',
  paintId: 'superWhite',
  liveryEnabled: true,
  renderStyle: 'pbr',
  studioEnv: 'daylight',
  doorsOpen: false,
  tailgateOpen: false,
  wheelSteerAngled: false,
  lightsOn: true,
  autoSpin: false,
  showDimensions: false,
  markMode: false,
};

const SIDE_LABELS: Record<CameraViewId, string> = {
  front: 'FRONT VIEW',
  right: 'RIGHT SIDE VIEW',
  left: 'LEFT SIDE VIEW',
  rear: 'REAR VIEW',
  top: 'TOP VIEW',
};

const SIDE_CYCLE: MarkSide[] = ['front', 'right', 'left', 'rear'];

const INTERIOR_SPOTS: { id: InteriorSpotId; label: string }[] = [
  { id: 'cockpit', label: 'Driver Cockpit' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'secondRow', label: 'Second Row' },
  { id: 'fullCabin', label: 'Full Cabin' },
];

export function InnovaShowcase() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const managerRef = useRef<InnovaSceneManager | null>(null);

  const [sceneState, setSceneState] = useState<InnovaSceneState>(INITIAL_STATE);
  const [azimuthDeg, setAzimuthDeg] = useState(43);
  const [hoveredPart, setHoveredPart] = useState<HoveredPartInfo | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);

  const [marks, setMarks] = useState<InspectionMark[]>([]);
  const [snapshots, setSnapshots] = useState<Record<MarkSide, string>>({
    right: '',
    left: '',
    front: '',
    rear: '',
  });

  const handlePartClick = useCallback((part: InteractivePartId) => {
    setSceneState((prev) => {
      if (part === 'frontDoors') {
        return { ...prev, doorsOpen: !prev.doorsOpen };
      }
      if (part === 'tailgate') {
        return { ...prev, tailgateOpen: !prev.tailgateOpen };
      }
      return { ...prev, lightsOn: !prev.lightsOn };
    });
  }, []);

  const handlePlaceMarkFrom3D = useCallback((hit: MarkHitResult) => {
    setMarks((prev) => {
      const nextNum = prev.length + 1;
      const sideTitle = SIDE_LABELS[hit.side];
      const next: InspectionMark = {
        id: `mark-${Date.now()}-${nextNum}`,
        number: nextNum,
        side: hit.side,
        worldPos: hit.worldPos,
        normal: hit.normal,
        quadX: hit.quadX,
        quadY: hit.quadY,
        note: `Mark on ${sideTitle}`,
      };
      return [...prev, next];
    });
  }, []);

  const handlePartClickRef = useRef(handlePartClick);
  handlePartClickRef.current = handlePartClick;

  const handlePlaceMarkRef = useRef(handlePlaceMarkFrom3D);
  handlePlaceMarkRef.current = handlePlaceMarkFrom3D;

  // Mount Three.js engine once inside dedicated isolated WebGL container
  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    let manager: InnovaSceneManager | null = null;
    try {
      manager = new InnovaSceneManager(mountEl, INITIAL_STATE, {
        onPartClick: (part) => handlePartClickRef.current(part),
        onPartHover: (info) => setHoveredPart(info),
        onPlaceMark: (hit) => handlePlaceMarkRef.current(hit),
        onAzimuthChange: (deg) => setAzimuthDeg(deg),
        onContextLost: (lost) => {
          setContextError(
            lost
              ? 'WebGL graphics context was interrupted. Reload to resume 3D rendering.'
              : null,
          );
        },
      });
      managerRef.current = manager;
      const initialSnaps = manager.captureFourViewSnapshots(640, 380);
      setSnapshots(initialSnaps);
    } catch {
      setContextError('WebGL2 is unavailable in this browser environment.');
    }

    return () => {
      manager?.dispose();
      managerRef.current = null;
    };
  }, []);

  // Push React state changes to the 3D engine
  useEffect(() => {
    managerRef.current?.updateState(sceneState);
  }, [sceneState]);

  // Refresh the 2x2 Four-View orthographic renders whenever vehicle appearance/doors change
  useEffect(() => {
    const manager = managerRef.current;
    if (!manager) return;
    const timer = window.setTimeout(() => {
      setSnapshots(manager.captureFourViewSnapshots(640, 380));
    }, manager.isSoftwareGl ? 60 : 280);
    return () => window.clearTimeout(timer);
  }, [
    sceneState.paintId,
    sceneState.liveryEnabled,
    sceneState.doorsOpen,
    sceneState.tailgateOpen,
    sceneState.lightsOn,
    sceneState.renderStyle,
    sceneState.wheelSteerAngled,
  ]);

  // Sync 3D inspection pins on the Innova mesh
  useEffect(() => {
    managerRef.current?.setInspectionMarks(marks);
  }, [marks]);

  const handleSelectSingleView = useCallback(() => {
    setSceneState((prev) => {
      if (prev.layoutMode !== 'single') {
        return { ...prev, layoutMode: 'single', autoSpin: false };
      }
      const currentSide =
        prev.activeSingleView === 'top' ? 'front' : prev.activeSingleView;
      const nextSide = SIDE_CYCLE[(SIDE_CYCLE.indexOf(currentSide) + 1) % SIDE_CYCLE.length];
      return {
        ...prev,
        layoutMode: 'single',
        activeSingleView: nextSide,
        autoSpin: false,
      };
    });
  }, []);

  const handleFocusQuadView = useCallback((side: MarkSide) => {
    setSceneState((prev) => ({
      ...prev,
      layoutMode: 'single',
      activeSingleView: side,
      autoSpin: false,
    }));
  }, []);

  const handleSelect360 = useCallback(() => {
    setSceneState((prev) => {
      const next: InnovaSceneState = {
        ...prev,
        layoutMode: '360',
      };
      managerRef.current?.updateState(next, prev.layoutMode === '360');
      return next;
    });
  }, []);

  const handleToggleMarkMode = useCallback(() => {
    setSceneState((prev) => ({
      ...prev,
      markMode: !prev.markMode,
    }));
  }, []);

  const handleReset = useCallback(() => {
    setSceneState((prev) => ({
      ...prev,
      doorsOpen: false,
      tailgateOpen: false,
      wheelSteerAngled: false,
      autoSpin: false,
      showDimensions: false,
    }));
    managerRef.current?.resetAllCameras();
  }, []);

  const handlePlaceSheetMark = useCallback(
    (side: MarkSide, quadX: number, quadY: number) => {
      const x =
        side === 'right'
          ? -0.91
          : side === 'left'
            ? 0.91
            : (quadX - 0.5) * 1.75;
      const z =
        side === 'front'
          ? 2.28
          : side === 'rear'
            ? -2.28
            : side === 'right'
              ? (quadX - 0.5) * 4.5
              : (0.5 - quadX) * 4.5;
      const y = Math.max(0.25, Math.min(1.75, 0.9 + (0.5 - quadY) * 2.1));
      const normal =
        side === 'right'
          ? { x: -1, y: 0, z: 0 }
          : side === 'left'
            ? { x: 1, y: 0, z: 0 }
            : side === 'front'
              ? { x: 0, y: 0, z: 1 }
              : { x: 0, y: 0, z: -1 };

      setMarks((prev) => {
        const nextNum = prev.length + 1;
        return [
          ...prev,
          {
            id: `mark-${Date.now()}-${nextNum}`,
            number: nextNum,
            side,
            worldPos: { x, y, z },
            normal,
            quadX,
            quadY,
            note: `Mark on ${SIDE_LABELS[side]}`,
          },
        ];
      });
    },
    [],
  );

  const handleRemoveMark = useCallback((markId: string) => {
    setMarks((prev) =>
      prev
        .filter((m) => m.id !== markId)
        .map((m, idx) => ({ ...m, number: idx + 1 })),
    );
  }, []);

  const handleClearAllMarks = useCallback(() => {
    setMarks([]);
  }, []);

  const handleUpdateMarkNote = useCallback((markId: string, note: string) => {
    setMarks((prev) => prev.map((m) => (m.id === markId ? { ...m, note } : m)));
  }, []);

  const handlePrintFourViews = useCallback(() => {
    window.print();
  }, []);

  const handleSelectPaint = useCallback((paintId: PaintId) => {
    setSceneState((prev) => ({
      ...prev,
      paintId,
      renderStyle: prev.renderStyle === 'clay' ? 'pbr' : prev.renderStyle,
    }));
  }, []);

  const handleSelectInterior = useCallback((spot: InteriorSpotId) => {
    setSceneState((prev) => ({
      ...prev,
      layoutMode: 'interior',
      interiorSpot: spot,
      doorsOpen: true,
      autoSpin: false,
    }));
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      switch (e.key.toLowerCase()) {
        case '0':
          handleSelect360();
          break;
        case '1':
          handleFocusQuadView('right');
          break;
        case '2':
          handleFocusQuadView('left');
          break;
        case '3':
          handleFocusQuadView('front');
          break;
        case '4':
          handleFocusQuadView('rear');
          break;
        case 'm':
          handleToggleMarkMode();
          break;
        case 'r':
          handleReset();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSelect360, handleFocusQuadView, handleToggleMarkMode, handleReset]);

  const activeSideLabel = SIDE_LABELS[sceneState.activeSingleView];
  const barStatusText = sceneState.markMode
    ? sceneState.layoutMode === '360'
      ? 'MARK MODE ACTIVE — CLICK VEHICLE TO PLACE MARK'
      : `MARK MODE ACTIVE — MARKS GO TO ${activeSideLabel}`
    : sceneState.layoutMode === '360'
      ? '360° VIEW — DRAG TO ORBIT · SCROLL TO ZOOM'
      : sceneState.layoutMode === 'interior'
        ? `CABIN INTERIOR — ${INTERIOR_SPOTS.find((s) => s.id === sceneState.interiorSpot)?.label.toUpperCase()}`
        : `SINGLE VIEW — MARKS GO TO ${activeSideLabel}`;

  return (
    <div
      className="w-screen h-screen overflow-y-auto print-scroll-reset bg-[#f8fafc] text-slate-900"
      data-testid="innova-showcase-root"
      data-layout-mode={sceneState.layoutMode}
      data-single-view={sceneState.activeSingleView}
      data-interior-spot={sceneState.interiorSpot}
      data-paint={sceneState.paintId}
      data-livery={sceneState.liveryEnabled ? 'panelco' : 'clean'}
      data-render-style={sceneState.renderStyle}
      data-studio-env={sceneState.studioEnv}
      data-doors-open={sceneState.doorsOpen ? 'true' : 'false'}
      data-tailgate-open={sceneState.tailgateOpen ? 'true' : 'false'}
      data-steer-angled={sceneState.wheelSteerAngled ? 'true' : 'false'}
      data-lights-on={sceneState.lightsOn ? 'true' : 'false'}
      data-dimensions={sceneState.showDimensions ? 'true' : 'false'}
      data-mark-mode={sceneState.markMode ? 'true' : 'false'}
      data-mark-count={String(marks.length)}
    >
      <div className="max-w-[1220px] mx-auto px-4 sm:px-6 py-5 sm:py-6 flex flex-col gap-4">
        {/* Clean Header Row */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-900 leading-tight">
              Vehicle 4-view inspection
            </h1>
            <p className="text-xs text-slate-500">
              Toyota Innova 2.8 V (AN140) · {sceneState.liveryEnabled ? 'PANELCO III' : 'Standard Trim'} ·{' '}
              <span className="font-mono tabular-nums">
                {INNOVA_SPECS.lengthMm} × {INNOVA_SPECS.widthMm} × {INNOVA_SPECS.heightMm}
              </span>
            </p>
          </div>

          <div className="print-hide relative flex flex-wrap items-center gap-2 max-w-full">
            <button
              type="button"
              onClick={() => setOptionsOpen((v) => !v)}
              aria-expanded={optionsOpen}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                optionsOpen
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Vehicle Options</span>
            </button>

            <button
              type="button"
              onClick={handleClearAllMarks}
              disabled={marks.length === 0}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-default ${
                marks.length > 0
                  ? 'bg-white border border-red-200 text-red-700 hover:bg-red-50'
                  : 'bg-slate-200/70 text-slate-400 border border-transparent'
              }`}
            >
              Clear All Marks{marks.length > 0 ? ` (${marks.length})` : ''}
            </button>

            <button
              type="button"
              onClick={handlePrintFourViews}
              className="px-4 py-2 rounded-lg bg-[#146c38] hover:bg-[#0f582d] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              Print Four Views
            </button>

            {/* Compact Popover for Paint, Livery, Doors, Tailgate, Lights & Cabin */}
            {optionsOpen && (
              <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-[min(358px,calc(100vw-2rem))] sm:w-[390px] rounded-xl bg-white border border-slate-200 shadow-xl p-4 z-30 flex flex-col gap-3.5">
                <div className="flex flex-col gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Factory Body Paint
                  </span>
                  <div className="flex items-center gap-2">
                    {PAINT_FINISHES.map((paint) => {
                      const active =
                        sceneState.paintId === paint.id && sceneState.renderStyle === 'pbr';
                      return (
                        <button
                          key={paint.id}
                          type="button"
                          onClick={() => handleSelectPaint(paint.id)}
                          className={`w-6 h-6 rounded-full border cursor-pointer transition-transform ${
                            active
                              ? 'ring-2 ring-offset-2 ring-[#146c38] scale-105'
                              : 'border-slate-300 hover:scale-110'
                          }`}
                          style={{ backgroundColor: paint.swatchHex }}
                          title={`${paint.name} (${paint.code})`}
                          aria-label={`${paint.name} (${paint.code})`}
                        />
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Trim & Doors
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setSceneState((p) => ({ ...p, liveryEnabled: !p.liveryEnabled }))
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                        sceneState.liveryEnabled
                          ? 'bg-[#146c38] text-white border-[#146c38]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>PANELCO III</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSceneState((p) => ({ ...p, doorsOpen: !p.doorsOpen }))
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                        sceneState.doorsOpen
                          ? 'bg-[#146c38] text-white border-[#146c38]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <DoorOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Doors</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSceneState((p) => ({ ...p, tailgateOpen: !p.tailgateOpen }))
                      }
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                        sceneState.tailgateOpen
                          ? 'bg-[#146c38] text-white border-[#146c38]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      Tailgate
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSceneState((p) => ({
                          ...p,
                          wheelSteerAngled: !p.wheelSteerAngled,
                        }))
                      }
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                        sceneState.wheelSteerAngled
                          ? 'bg-[#146c38] text-white border-[#146c38]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      Steer
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSceneState((p) => ({ ...p, lightsOn: !p.lightsOn }))
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                        sceneState.lightsOn
                          ? 'bg-[#146c38] text-white border-[#146c38]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Lightbulb className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Lights</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Cabin Interior & Render Mode
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {INTERIOR_SPOTS.map((spot) => (
                      <button
                        key={spot.id}
                        type="button"
                        onClick={() => handleSelectInterior(spot.id)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                          sceneState.layoutMode === 'interior' &&
                          sceneState.interiorSpot === spot.id
                            ? 'bg-[#146c38] text-white border-[#146c38]'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Armchair className="w-3 h-3" aria-hidden="true" />
                        <span>{spot.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5 pt-1">
                    {(['pbr', 'clay', 'wireframe'] as RenderStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        onClick={() =>
                          setSceneState((p) => ({ ...p, renderStyle: style }))
                        }
                        className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer ${
                          sceneState.renderStyle === style
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {style === 'pbr' ? 'Studio PBR' : style}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </header>

        {/* Top Interactive 3D Viewport Card + Dark Action Bar */}
        <section
          aria-label="Interactive 3D Toyota Innova Inspection Viewport"
          className="print-hide rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-xs"
        >
          <div className="relative w-full h-[380px] sm:h-[430px] bg-[#f4f6f9]">
            <div
              ref={canvasMountRef}
              className="w-full h-full"
              aria-label="Interactive 3D Toyota Innova AN140 Viewport"
            />

            {hoveredPart && !sceneState.markMode && (
              <div className="pointer-events-none absolute top-3 right-3 px-2.5 py-1.5 rounded-lg bg-white/95 border border-slate-200 text-xs shadow-sm">
                <span className="font-semibold text-slate-900">
                  {hoveredPart.label}
                </span>
                <span className="text-slate-500 ml-1.5">
                  ({hoveredPart.actionHint})
                </span>
              </div>
            )}

            {contextError && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-900/90 p-6 text-center">
                <div className="max-w-sm text-white">
                  <p className="text-sm font-semibold">3D Viewport Unavailable</p>
                  <p className="text-xs text-slate-300 mt-1">{contextError}</p>
                </div>
              </div>
            )}
          </div>

          {/* Dark Bottom Control Strip */}
          <div className="bg-[#101318] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <span className="text-[11px] font-mono tracking-wider text-slate-300 uppercase">
              {barStatusText}
            </span>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleSelectSingleView}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  sceneState.layoutMode === 'single'
                    ? 'bg-[#146c38] text-white'
                    : 'bg-[#1e242d] text-slate-200 hover:bg-[#2a323e]'
                }`}
                title="Switch / Cycle Single Elevation View (1-4)"
              >
                Single View
              </button>

              <button
                type="button"
                onClick={handleSelect360}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  sceneState.layoutMode === '360'
                    ? 'bg-[#146c38] text-white'
                    : 'bg-[#1e242d] text-slate-200 hover:bg-[#2a323e]'
                }`}
                title="Orbit 360° Around Vehicle (0)"
              >
                360° View
              </button>

              <button
                type="button"
                onClick={handleToggleMarkMode}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  sceneState.markMode
                    ? 'bg-red-600 text-white'
                    : 'bg-[#1e242d] text-slate-200 hover:bg-[#2a323e]'
                }`}
                title="Toggle Click-to-Mark Condition Mode (M)"
              >
                Mark Mode
              </button>

              <button
                type="button"
                onClick={handleReset}
                className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[#1e242d] text-slate-200 hover:bg-[#2a323e] transition-colors whitespace-nowrap cursor-pointer"
                title="Reset Camera Zoom & Doors (R)"
              >
                Reset
              </button>
            </div>

            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              Azimuth: {azimuthDeg}°
            </span>
          </div>
        </section>

        {/* Synchronized 2x2 Four-View Sheet */}
        <FourViewSheet
          snapshots={snapshots}
          marks={marks}
          activeSingleView={sceneState.activeSingleView}
          markMode={sceneState.markMode}
          onSelectQuadView={handleFocusQuadView}
          onPlaceSheetMark={handlePlaceSheetMark}
          onRemoveMark={handleRemoveMark}
        />

        {/* Condition Marks Summary List (shown when marks exist) */}
        {marks.length > 0 && (
          <section
            aria-label="Recorded Condition Marks"
            className="rounded-2xl border border-slate-200/90 bg-white p-4 flex flex-col gap-3"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Condition Remarks ({marks.length})
              </h2>
              <span className="text-[11px] text-slate-400">
                Click a red badge in the four-view sheet to remove a mark
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {marks.map((mark) => (
                <div
                  key={mark.id}
                  className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-slate-200/80 bg-[#f7f8fa]"
                >
                  <span className="w-5 h-5 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                    {mark.number}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    {SIDE_LABELS[mark.side]}
                  </span>
                  <input
                    type="text"
                    value={mark.note}
                    onChange={(e) => handleUpdateMarkNote(mark.id, e.target.value)}
                    aria-label={`Condition remark for mark ${mark.number}`}
                    className="flex-1 min-w-0 bg-white border border-slate-200 rounded-md px-2 py-1 text-xs text-slate-800 focus:outline-none focus:border-[#146c38]"
                  />
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
