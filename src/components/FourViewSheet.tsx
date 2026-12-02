import type { MouseEvent } from 'react';
import type { CameraViewId, InspectionMark, MarkSide } from '../types/viewer';

interface FourViewSheetProps {
  snapshots: Record<MarkSide, string>;
  marks: readonly InspectionMark[];
  activeSingleView: CameraViewId;
  markMode: boolean;
  onSelectQuadView: (side: MarkSide) => void;
  onPlaceSheetMark: (side: MarkSide, quadX: number, quadY: number) => void;
  onRemoveMark: (markId: string) => void;
}

const SHEET_CELLS: { side: MarkSide; title: string }[] = [
  { side: 'right', title: 'RIGHT SIDE VIEW' },
  { side: 'left', title: 'LEFT SIDE VIEW' },
  { side: 'front', title: 'FRONT VIEW' },
  { side: 'rear', title: 'REAR VIEW' },
];

export function FourViewSheet({
  snapshots,
  marks,
  activeSingleView,
  markMode,
  onSelectQuadView,
  onPlaceSheetMark,
  onRemoveMark,
}: FourViewSheetProps) {
  const handleCellClick = (side: MarkSide, e: MouseEvent<HTMLDivElement>) => {
    if (!markMode) {
      onSelectQuadView(side);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const quadX = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / Math.max(rect.width, 1)));
    const quadY = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / Math.max(rect.height, 1)));
    onPlaceSheetMark(side, quadX, quadY);
  };

  return (
    <section
      aria-label="Synchronized Four-View Inspection Sheet"
      className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-xs"
    >
      <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 border-slate-200">
        {SHEET_CELLS.map((cell, idx) => {
          const cellMarks = marks.filter((m) => m.side === cell.side);
          const isFocused = activeSingleView === cell.side;
          const borderClasses = [
            idx % 2 === 0 ? 'md:border-r md:border-slate-200/80' : '',
            idx < 2 ? 'md:border-b md:border-slate-200/80' : '',
          ].join(' ');

          return (
            <div
              key={cell.side}
              className={`relative bg-[#f4f6f9] aspect-[16/10] flex flex-col items-center justify-center overflow-hidden transition-colors select-none hover:bg-[#eef1f5] ${borderClasses}`}
            >
              {/* Centered Top Elevation Label */}
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 pointer-events-none">
                <span
                  className={`text-[11px] font-semibold tracking-[0.06em] uppercase whitespace-nowrap ${
                    isFocused ? 'text-[#146c38]' : 'text-slate-400'
                  }`}
                >
                  {cell.title}
                </span>
              </div>

              {/* Crisp Orthographic Render Snapshot */}
              {snapshots[cell.side] ? (
                <img
                  src={snapshots[cell.side]}
                  alt={`Toyota Innova AN140 ${cell.title}`}
                  className="w-full h-full object-contain pointer-events-none"
                  draggable={false}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                  Rendering {cell.title}...
                </div>
              )}

              {/* Quadrant Hit Surface (sibling behind mark badges) */}
              <button
                type="button"
                onClick={(e) => handleCellClick(cell.side, e as unknown as MouseEvent<HTMLDivElement>)}
                aria-label={
                  markMode
                    ? `Place inspection mark on ${cell.title}`
                    : `Focus ${cell.title} in 3D viewport`
                }
                title={
                  markMode
                    ? `Click anywhere on ${cell.title} to place an inspection mark`
                    : `Focus ${cell.title} in the 3D inspection viewport`
                }
                className={`absolute inset-0 z-10 bg-transparent ${
                  markMode ? 'cursor-crosshair' : 'cursor-pointer'
                }`}
              />

              {/* Placed Inspection Marks */}
              {cellMarks.map((mark) => (
                <button
                  key={mark.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveMark(mark.id);
                  }}
                  style={{
                    left: `${mark.quadX * 100}%`,
                    top: `${mark.quadY * 100}%`,
                  }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 z-20 w-6 h-6 rounded-full bg-red-600 text-white border-2 border-white shadow-md text-[11px] font-bold flex items-center justify-center hover:scale-110 transition-transform cursor-pointer tabular-nums"
                  title={`Mark #${mark.number} (${mark.note}) — Click to remove`}
                  aria-label={`Remove inspection mark ${mark.number}`}
                >
                  {mark.number}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
