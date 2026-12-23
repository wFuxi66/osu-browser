// Toolbox, toggle and button icons drawn as SVG in the spirit of stable's default skin (not copies of its sprites).
// Tools are drawn as the objects they place; toggles are one colour (currentColor), so they light up with their label.
import type { ReactNode } from 'react';

const Svg = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 64 64" aria-hidden className="ico" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);

const BLUE = '#3f9eea';
const DEEP = '#2467a8';

export const SelectIcon = () => (
  <Svg>
    <rect x="7" y="7" width="38" height="38" rx="6" fill={BLUE} fillOpacity="0.15" stroke={BLUE} strokeWidth="4" strokeDasharray="7 7.6" />
    <path d="M28 25 V57 L36 49.5 L42 61 L48.5 57.5 L42.7 46.5 L54 46 Z" fill="#fff" stroke="#10202e" strokeWidth="2.5" />
  </Svg>
);

export const CircleIcon = () => (
  <Svg>
    <circle cx="32" cy="32" r="25" fill="#fff" />
    <circle cx="32" cy="32" r="20" fill={BLUE} />
    <path d="M15 28 A17.5 17.5 0 0 1 49 28 Q32 36 15 28 Z" fill="#fff" fillOpacity="0.28" />
  </Svg>
);

export const SliderIcon = () => (
  <Svg>
    <path d="M17 47 C17 22 47 42 47 17" fill="none" stroke="#fff" strokeWidth="28" />
    <path d="M17 47 C17 22 47 42 47 17" fill="none" stroke={DEEP} strokeWidth="21" />
    <circle cx="17" cy="47" r="10.5" fill={BLUE} stroke="#fff" strokeWidth="3" />
    <path d="M42 21 L47 14 L52 21" fill="none" stroke="#fff" strokeWidth="4" />
  </Svg>
);

export const SpinnerIcon = () => (
  <Svg>
    <circle cx="32" cy="32" r="27" fill={DEEP} fillOpacity="0.45" stroke="#fff" strokeWidth="4" />
    <path d="M17.5 32 A14.5 14.5 0 0 1 43 22.5 M46.5 32 A14.5 14.5 0 0 1 21 41.5" fill="none" stroke={BLUE} strokeWidth="5" />
    <path d="M45.5 14.5 V24.5 H35.5 M18.5 49.5 V39.5 H28.5" fill="none" stroke={BLUE} strokeWidth="5" />
    <circle cx="32" cy="32" r="4" fill="#fff" />
  </Svg>
);

export const NewComboIcon = () => (
  <Svg>
    <circle cx="32" cy="32" r="24" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="5" />
    <path d="M26 25 L33.5 20 V44" fill="none" stroke="currentColor" strokeWidth="6" />
  </Svg>
);

export const WhistleIcon = () => (
  <Svg>
    <path fillRule="evenodd" d="M24 25 H56 a3 3 0 0 1 3 3 V35 a3 3 0 0 1 -3 3 H40.8 A17 17 0 1 1 24 25 Z M24 35.5 a6.5 6.5 0 1 0 0.01 0 Z" fill="currentColor" />
    <path d="M30 16 V7 M42 17 L46 9 M18 17 L14 9" fill="none" stroke="currentColor" strokeWidth="4" />
  </Svg>
);

export const FinishIcon = () => (
  <Svg>
    <path d="M32 30 V58 M20 58 H44" fill="none" stroke="currentColor" strokeWidth="5" />
    <g transform="rotate(-12 32 27)">
      <ellipse cx="32" cy="27" rx="27" ry="7.5" fill="currentColor" />
      <path d="M23 21 a9 7 0 0 1 18 0 Z" fill="currentColor" />
    </g>
    <path d="M8 14 L12 19 M19 6 L21 12" fill="none" stroke="currentColor" strokeWidth="4" />
  </Svg>
);

export const ClapIcon = () => (
  <Svg>
    <g transform="rotate(18 34 38)" stroke="currentColor" fill="none">
      <path d="M25 40 V21 M33 38 V16 M41 38 V18 M49 40 V25" strokeWidth="6.4" />
      <path d="M26 46 L16 36" strokeWidth="7" />
      <path d="M25 38 H49 V44 Q49 56 37 56 Q30 56 25 48 Z" strokeWidth="6" fill="currentColor" />
    </g>
    <path d="M6 24 L13 27 M12 10 L18 16 M26 4 L28 10" fill="none" stroke="currentColor" strokeWidth="4" />
  </Svg>
);

export const GridSnapIcon = () => (
  <Svg>
    <path d="M8 16 H56 M8 34 H56 M8 52 H56 M14 10 V58 M32 10 V58 M50 10 V58" stroke="currentColor" strokeWidth="3" strokeOpacity="0.55" />
    <circle cx="32" cy="34" r="9.5" fill="currentColor" />
  </Svg>
);

export const DistanceSnapIcon = () => (
  <Svg>
    <circle cx="14" cy="23" r="9.5" fill="none" stroke="currentColor" strokeWidth="5" />
    <circle cx="50" cy="23" r="9.5" fill="none" stroke="currentColor" strokeWidth="5" />
    <path d="M14 49 H50 M21 42 L14 49 L21 56 M43 42 L50 49 L43 56" fill="none" stroke="currentColor" strokeWidth="4.5" />
  </Svg>
);

export const LockIcon = () => (
  <Svg>
    <path d="M20 30 V20 a12 12 0 0 1 24 0 V30" fill="none" stroke="currentColor" strokeWidth="6" />
    <path fillRule="evenodd" d="M16 28 H48 a4 4 0 0 1 4 4 V53 a4 4 0 0 1 -4 4 H16 a4 4 0 0 1 -4 -4 V32 a4 4 0 0 1 4 -4 Z M32 36 a4.5 4.5 0 0 0 -2 8.5 V50 h4 V44.5 A4.5 4.5 0 0 0 32 36 Z" fill="currentColor" />
  </Svg>
);

/** 24-unit icons for the bars' buttons. */
const Bar = ({ children, className = 'tico', w = 24 }: { children: ReactNode; className?: string; w?: number }) => (
  <svg viewBox={`0 0 ${w} 24`} className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);

export const PlayIcon = () => <Bar><path d="M6 4 L20 12 L6 20 Z" fill="currentColor" /></Bar>;
export const PauseIcon = () => <Bar><path d="M7.5 5 V19 M16.5 5 V19" strokeWidth="5" /></Bar>;
export const StopIcon = () => <Bar><path d="M6 6 H18 V18 H6 Z" fill="currentColor" /></Bar>;
export const TestIcon = () => <Bar w={30}><path d="M3 6 H17 V18 H3 Z M21 12 L28 7 V17 Z" fill="currentColor" /></Bar>;
export const UndoIcon = () => <Bar><path d="M8 4 L3 9 L8 14 M3 9 H14.5 a5.5 5.5 0 0 1 0 11 H8" /></Bar>;
export const RedoIcon = () => <Bar><path d="M16 4 L21 9 L16 14 M21 9 H9.5 a5.5 5.5 0 0 0 0 11 H16" /></Bar>;
export const SaveIcon = () => <Bar><path d="M4 4 H16.5 L20 7.5 V20 H4 Z M8 4 V9 H15 V4 M8 20 V14 H16 V20" strokeWidth="2.2" /></Bar>;
export const ExitIcon = () => <Bar><path d="M11 3.5 H4 V20.5 H11 M10 12 H21 M16.5 7.5 L21 12 L16.5 16.5" /></Bar>;
export const CopyIcon = () => <Bar><path d="M9 8 H20 V21 H9 Z M5 16 H4 V3 H15 V4" strokeWidth="2.2" /></Bar>;
export const PasteIcon = () => <Bar><path d="M8 5 H5 V21 H19 V5 H16 M9 3 H15 V7 H9 Z M12 11 V17 M9.5 14.8 L12 17.3 L14.5 14.8" strokeWidth="2.2" /></Bar>;
export const CloneIcon = () => <Bar><circle cx="7" cy="12" r="4.5" /><path d="M15 12 H22 M18.5 8.5 V15.5" /></Bar>;
export const DeleteIcon = () => <Bar><path d="M4 6.5 H20 M9 6 V3.5 H15 V6 M6 7 L7 21 H17 L18 7 M10.5 11 V17 M13.5 11 V17" strokeWidth="2.2" /></Bar>;
export const FlipHIcon = () => <Bar><path d="M12 3 V21" strokeWidth="2" strokeDasharray="2.5 3.6" /><path d="M8 6 V18 H2.5 Z" fill="currentColor" strokeWidth="1.6" /><path d="M16 6 V18 H21.5 Z" strokeWidth="1.6" /></Bar>;
export const FlipVIcon = () => <Bar><path d="M3 12 H21" strokeWidth="2" strokeDasharray="2.5 3.6" /><path d="M6 8 H18 V2.5 Z" fill="currentColor" strokeWidth="1.6" /><path d="M6 16 H18 V21.5 Z" strokeWidth="1.6" /></Bar>;
export const RotateCwIcon = () => <Bar><path d="M20 4 V10 H14 M19.5 9.5 A8.5 8.5 0 1 0 20 15" /></Bar>;
export const RotateCcwIcon = () => <Bar><path d="M4 4 V10 H10 M4.5 9.5 A8.5 8.5 0 1 1 4 15" /></Bar>;
export const ReverseIcon = () => <Bar><path d="M7 4 L3 8 L7 12 M3 8 H20 M17 12 L21 16 L17 20 M21 16 H4" /></Bar>;
export const StreamIcon = () => <Bar><path d="M4 18 L8.7 15 M9.5 14.5 L14 10.5 M15 9.5 L20 5" strokeWidth="1.6" /><circle cx="4" cy="18" r="2" fill="currentColor" /><circle cx="9.3" cy="14.6" r="2" fill="currentColor" /><circle cx="14.6" cy="10" r="2" fill="currentColor" /><circle cx="20" cy="5" r="2" fill="currentColor" /></Bar>;
export const PolygonIcon = () => <Bar><path d="M12 4 L20 10 L17 19.5 H7 L4 10 Z" strokeWidth="1.6" /><path d="M12 4 H12.01 M20 10 H20.01 M17 19.5 H17.01 M7 19.5 H7.01 M4 10 H4.01" strokeWidth="5" /></Bar>;
export const MoreIcon = () => <Bar><path d="M5 12 H5.01 M12 12 H12.01 M19 12 H19.01" strokeWidth="4.5" /></Bar>;
export const BackIcon = () => <Bar><path d="M15.5 4 L7.5 12 L15.5 20" strokeWidth="3.2" /></Bar>;
const Round = ({ d }: { d: string }) => <Bar className="zico"><circle cx="12" cy="12" r="11" fill="#fff" stroke="none" /><path d={d} stroke="#000" strokeWidth="3" /></Bar>;
export const PlusIcon = () => <Round d="M7 12 H17 M12 7 V17" />;
export const MinusIcon = () => <Round d="M7 12 H17" />;
