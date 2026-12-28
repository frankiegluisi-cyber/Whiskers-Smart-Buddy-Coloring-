export type TraceCategory = 'abc' | 'shapes';

export interface TracePoint {
  x: number;
  y: number;
}

export interface TraceStroke {
  points: TracePoint[];
  closed?: boolean;
}

export interface TraceItem {
  id: string;
  label: string;
  category: TraceCategory;
  strokes: TraceStroke[];
}

export interface TraceEvaluation {
  coverage: number;
  isComplete: boolean;
  isClose: boolean;
  matchedTargets: number;
  totalTargets: number;
}

export const DEFAULT_TRACE_STEP = 38;
export const DEFAULT_FORGIVING_RADIUS = 115;
export const COMPLETE_COVERAGE_THRESHOLD = 0.72;
export const CLOSE_COVERAGE_THRESHOLD = 0.4;

function roundPt(x: number, y: number): TracePoint {
  return { x: Math.round(x), y: Math.round(y) };
}

function pt(x: number, y: number): TracePoint {
  return { x, y };
}

function line(...coords: [number, number][]): TraceStroke {
  return { points: coords.map(([x, y]) => pt(x, y)) };
}

function arcPoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startDeg: number,
  endDeg: number,
  segments = 16
): TracePoint[] {
  const pts: TracePoint[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const rad = ((startDeg + (endDeg - startDeg) * t) * Math.PI) / 180;
    pts.push(roundPt(cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)));
  }
  return pts;
}

function cubicPoints(
  p0: TracePoint,
  p1: TracePoint,
  p2: TracePoint,
  p3: TracePoint,
  segments = 14
): TracePoint[] {
  const pts: TracePoint[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0.x +
      3 * mt * mt * t * p1.x +
      3 * mt * t * t * p2.x +
      t * t * t * p3.x;
    const y =
      mt * mt * mt * p0.y +
      3 * mt * mt * t * p1.y +
      3 * mt * t * t * p2.y +
      t * t * t * p3.y;
    pts.push(roundPt(x, y));
  }
  return pts;
}

function starPoints(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  tips = 5
): TracePoint[] {
  const pts: TracePoint[] = [];
  const total = tips * 2;
  for (let i = 0; i <= total; i++) {
    const idx = i % total;
    const r = idx % 2 === 0 ? outerR : innerR;
    const rad = ((-90 + (360 / total) * idx) * Math.PI) / 180;
    pts.push(roundPt(cx + r * Math.cos(rad), cy + r * Math.sin(rad)));
  }
  return pts;
}

function makeHeartPoints(): TracePoint[] {
  const topCleft = pt(500, 325);
  const bottomTip = pt(500, 825);
  // Start at top cleft, sweep clockwise down the right lobe to bottom tip, then back up left lobe
  const rightSide = cubicPoints(
    topCleft,
    pt(610, 145),
    pt(865, 250),
    pt(805, 485),
    12
  );
  const rightToTip = cubicPoints(
    pt(805, 485),
    pt(760, 630),
    pt(620, 725),
    bottomTip,
    10
  );
  const tipToLeft = cubicPoints(
    bottomTip,
    pt(380, 725),
    pt(240, 630),
    pt(195, 485),
    10
  );
  const leftSide = cubicPoints(
    pt(195, 485),
    pt(135, 250),
    pt(390, 145),
    topCleft,
    12
  );
  return [
    ...rightSide,
    ...rightToTip.slice(1),
    ...tipToLeft.slice(1),
    ...leftSide.slice(1),
  ];
}

function makeCloudPoints(): TracePoint[] {
  const start = pt(270, 675);
  const leftBump = cubicPoints(start, pt(140, 675), pt(145, 455), pt(295, 455), 10);
  const topLeft = cubicPoints(pt(295, 455), pt(300, 290), pt(505, 260), pt(565, 385), 10);
  const topRight = cubicPoints(pt(565, 385), pt(675, 305), pt(815, 385), pt(760, 495), 9);
  const rightSide = cubicPoints(pt(760, 495), pt(875, 515), pt(860, 675), pt(725, 675), 9);
  return [
    ...leftBump,
    ...topLeft.slice(1),
    ...topRight.slice(1),
    ...rightSide.slice(1),
    start,
  ];
}

function makeMoonPoints(): TracePoint[] {
  // Crescent moon: outer left curve from top tip to bottom tip, inner right curve back up to top tip
  const outerArc = arcPoints(520, 500, 310, 325, -62, -298, 22);
  const outerStart = outerArc[0];
  const outerEnd = outerArc[outerArc.length - 1];
  const innerArc = cubicPoints(
    outerEnd,
    pt(455, 690),
    pt(455, 310),
    outerStart,
    18
  );
  return [...outerArc, ...innerArc.slice(1)];
}

export const TRACE_LETTERS: TraceItem[] = [
  {
    id: 'A',
    label: 'A',
    category: 'abc',
    strokes: [
      line([500, 180], [235, 820]),
      line([500, 180], [765, 820]),
      line([335, 585], [665, 585]),
    ],
  },
  {
    id: 'B',
    label: 'B',
    category: 'abc',
    strokes: [
      line([285, 180], [285, 820]),
      {
        points: [
          pt(285, 180),
          pt(510, 180),
          ...arcPoints(510, 335, 185, 155, -90, 90, 14).slice(1),
          pt(285, 490),
        ],
      },
      {
        points: [
          pt(285, 490),
          pt(525, 490),
          ...arcPoints(525, 655, 205, 165, -90, 90, 14).slice(1),
          pt(285, 820),
        ],
      },
    ],
  },
  {
    id: 'C',
    label: 'C',
    category: 'abc',
    strokes: [
      { points: arcPoints(530, 500, 245, 310, -40, -320, 24) },
    ],
  },
  {
    id: 'D',
    label: 'D',
    category: 'abc',
    strokes: [
      line([290, 180], [290, 820]),
      {
        points: [
          pt(290, 180),
          pt(455, 180),
          ...arcPoints(455, 500, 285, 320, -90, 90, 20).slice(1),
          pt(290, 820),
        ],
      },
    ],
  },
  {
    id: 'E',
    label: 'E',
    category: 'abc',
    strokes: [
      line([295, 180], [295, 820]),
      line([295, 180], [720, 180]),
      line([295, 495], [645, 495]),
      line([295, 820], [725, 820]),
    ],
  },
  {
    id: 'F',
    label: 'F',
    category: 'abc',
    strokes: [
      line([300, 180], [300, 820]),
      line([300, 180], [720, 180]),
      line([300, 495], [640, 495]),
    ],
  },
  {
    id: 'G',
    label: 'G',
    category: 'abc',
    strokes: [
      { points: arcPoints(515, 500, 245, 310, -40, -352, 26) },
      line([520, 520], [755, 520]),
    ],
  },
  {
    id: 'H',
    label: 'H',
    category: 'abc',
    strokes: [
      line([285, 180], [285, 820]),
      line([715, 180], [715, 820]),
      line([285, 500], [715, 500]),
    ],
  },
  {
    id: 'I',
    label: 'I',
    category: 'abc',
    strokes: [
      line([500, 180], [500, 820]),
      line([340, 180], [660, 180]),
      line([340, 820], [660, 820]),
    ],
  },
  {
    id: 'J',
    label: 'J',
    category: 'abc',
    strokes: [
      {
        points: [
          pt(620, 180),
          pt(620, 620),
          ...arcPoints(460, 620, 160, 190, 0, 180, 16).slice(1),
        ],
      },
      line([400, 180], [740, 180]),
    ],
  },
  {
    id: 'K',
    label: 'K',
    category: 'abc',
    strokes: [
      line([295, 180], [295, 820]),
      line([705, 185], [305, 515]),
      line([410, 440], [720, 820]),
    ],
  },
  {
    id: 'L',
    label: 'L',
    category: 'abc',
    strokes: [
      line([310, 180], [310, 820]),
      line([310, 820], [725, 820]),
    ],
  },
  {
    id: 'M',
    label: 'M',
    category: 'abc',
    strokes: [
      line([215, 820], [215, 190]),
      line([215, 190], [500, 600]),
      line([500, 600], [785, 190]),
      line([785, 190], [785, 820]),
    ],
  },
  {
    id: 'N',
    label: 'N',
    category: 'abc',
    strokes: [
      line([275, 820], [275, 190]),
      line([275, 190], [725, 820]),
      line([725, 820], [725, 190]),
    ],
  },
  {
    id: 'O',
    label: 'O',
    category: 'abc',
    strokes: [
      { points: arcPoints(500, 500, 250, 310, -90, -450, 28), closed: true },
    ],
  },
  {
    id: 'P',
    label: 'P',
    category: 'abc',
    strokes: [
      line([290, 180], [290, 820]),
      {
        points: [
          pt(290, 180),
          pt(510, 180),
          ...arcPoints(510, 355, 205, 175, -90, 90, 16).slice(1),
          pt(290, 530),
        ],
      },
    ],
  },
  {
    id: 'Q',
    label: 'Q',
    category: 'abc',
    strokes: [
      { points: arcPoints(490, 485, 240, 295, -90, -450, 28), closed: true },
      line([560, 620], [770, 830]),
    ],
  },
  {
    id: 'R',
    label: 'R',
    category: 'abc',
    strokes: [
      line([290, 180], [290, 820]),
      {
        points: [
          pt(290, 180),
          pt(510, 180),
          ...arcPoints(510, 345, 205, 165, -90, 90, 16).slice(1),
          pt(290, 510),
        ],
      },
      line([470, 510], [730, 820]),
    ],
  },
  {
    id: 'S',
    label: 'S',
    category: 'abc',
    strokes: [
      {
        points: [
          ...cubicPoints(
            pt(675, 255),
            pt(570, 130),
            pt(315, 170),
            pt(325, 325),
            12
          ),
          ...cubicPoints(
            pt(325, 325),
            pt(335, 460),
            pt(680, 510),
            pt(685, 675),
            12
          ).slice(1),
          ...cubicPoints(
            pt(685, 675),
            pt(690, 845),
            pt(420, 875),
            pt(315, 735),
            12
          ).slice(1),
        ],
      },
    ],
  },
  {
    id: 'T',
    label: 'T',
    category: 'abc',
    strokes: [
      line([225, 185], [775, 185]),
      line([500, 185], [500, 820]),
    ],
  },
  {
    id: 'U',
    label: 'U',
    category: 'abc',
    strokes: [
      {
        points: [
          pt(270, 180),
          pt(270, 590),
          ...arcPoints(500, 590, 230, 225, 180, 0, 18).slice(1),
          pt(730, 180),
        ],
      },
    ],
  },
  {
    id: 'V',
    label: 'V',
    category: 'abc',
    strokes: [
      line([235, 185], [500, 820]),
      line([500, 820], [765, 185]),
    ],
  },
  {
    id: 'W',
    label: 'W',
    category: 'abc',
    strokes: [
      line([185, 185], [325, 815]),
      line([325, 815], [500, 420]),
      line([500, 420], [675, 815]),
      line([675, 815], [815, 185]),
    ],
  },
  {
    id: 'X',
    label: 'X',
    category: 'abc',
    strokes: [
      line([255, 185], [745, 815]),
      line([745, 185], [255, 815]),
    ],
  },
  {
    id: 'Y',
    label: 'Y',
    category: 'abc',
    strokes: [
      line([245, 185], [500, 520]),
      line([755, 185], [500, 520]),
      line([500, 520], [500, 820]),
    ],
  },
  {
    id: 'Z',
    label: 'Z',
    category: 'abc',
    strokes: [
      line([245, 185], [755, 185]),
      line([755, 185], [245, 815]),
      line([245, 815], [755, 815]),
    ],
  },
];

export const TRACE_SHAPES: TraceItem[] = [
  {
    id: 'circle',
    label: 'Circle',
    category: 'shapes',
    strokes: [
      { points: arcPoints(500, 500, 295, 295, -90, -450, 30), closed: true },
    ],
  },
  {
    id: 'square',
    label: 'Square',
    category: 'shapes',
    strokes: [
      {
        points: [
          pt(225, 225),
          pt(775, 225),
          pt(775, 775),
          pt(225, 775),
          pt(225, 225),
        ],
        closed: true,
      },
    ],
  },
  {
    id: 'triangle',
    label: 'Triangle',
    category: 'shapes',
    strokes: [
      {
        points: [pt(500, 195), pt(805, 785), pt(195, 785), pt(500, 195)],
        closed: true,
      },
    ],
  },
  {
    id: 'star',
    label: 'Star',
    category: 'shapes',
    strokes: [{ points: starPoints(500, 505, 325, 140, 5), closed: true }],
  },
  {
    id: 'heart',
    label: 'Heart',
    category: 'shapes',
    strokes: [{ points: makeHeartPoints(), closed: true }],
  },
  {
    id: 'diamond',
    label: 'Diamond',
    category: 'shapes',
    strokes: [
      {
        points: [
          pt(500, 175),
          pt(765, 500),
          pt(500, 825),
          pt(235, 500),
          pt(500, 175),
        ],
        closed: true,
      },
    ],
  },
  {
    id: 'cloud',
    label: 'Cloud',
    category: 'shapes',
    strokes: [{ points: makeCloudPoints(), closed: true }],
  },
  {
    id: 'moon',
    label: 'Moon',
    category: 'shapes',
    strokes: [{ points: makeMoonPoints(), closed: true }],
  },
];

function sampleStrokePoints(
  stroke: TraceStroke,
  step: number
): TracePoint[] {
  const safeStep = Math.max(4, Number.isFinite(step) ? step : DEFAULT_TRACE_STEP);
  const src = stroke.points;
  if (src.length === 0) return [];
  if (src.length === 1) return [{ x: src[0].x, y: src[0].y }];

  const out: TracePoint[] = [{ x: src[0].x, y: src[0].y }];
  for (let i = 1; i < src.length; i++) {
    const a = src[i - 1];
    const b = src[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.001) continue;
    const count = Math.max(1, Math.ceil(dist / safeStep));
    for (let j = 1; j <= count; j++) {
      const t = j / count;
      out.push({ x: a.x + dx * t, y: a.y + dy * t });
    }
  }
  return out;
}

/**
 * Evenly sample guide target points along every stroke of a TraceItem.
 */
export function sampleTraceTargets(
  item: TraceItem,
  step = DEFAULT_TRACE_STEP
): TracePoint[] {
  const targets: TracePoint[] = [];
  for (const stroke of item.strokes) {
    const sampled = sampleStrokePoints(stroke, step);
    for (const p of sampled) {
      targets.push(p);
    }
  }
  return targets;
}

/**
 * Evaluate how well Ev's free-finger drawn points cover the guide points.
 * Uses a generous forgiving radius so a 4-year-old finger feels joyful and never hard-clamped.
 */
export function evaluateTraceCoverage(
  drawnPoints: ReadonlyArray<TracePoint>,
  guidePoints: ReadonlyArray<TracePoint>,
  forgivingRadius = DEFAULT_FORGIVING_RADIUS
): TraceEvaluation {
  const totalTargets = guidePoints.length;
  if (totalTargets === 0 || drawnPoints.length === 0) {
    return {
      coverage: 0,
      isComplete: false,
      isClose: false,
      matchedTargets: 0,
      totalTargets,
    };
  }

  const radiusSq = Math.max(0, forgivingRadius) * Math.max(0, forgivingRadius);
  let matchedTargets = 0;

  for (let i = 0; i < totalTargets; i++) {
    const g = guidePoints[i];
    for (let j = 0; j < drawnPoints.length; j++) {
      const d = drawnPoints[j];
      const dx = d.x - g.x;
      const dy = d.y - g.y;
      if (dx * dx + dy * dy <= radiusSq) {
        matchedTargets += 1;
        break;
      }
    }
  }

  const coverage = matchedTargets / totalTargets;
  const isComplete = coverage >= COMPLETE_COVERAGE_THRESHOLD;
  const isClose = !isComplete && coverage >= CLOSE_COVERAGE_THRESHOLD;

  return {
    coverage,
    isComplete,
    isClose,
    matchedTargets,
    totalTargets,
  };
}

/**
 * Wrap-around index stepping helper for Prev (-1) and Next (+1) controls.
 */
export function getNextTraceIndex(
  current: number,
  length: number,
  dir: 1 | -1
): number {
  if (length <= 0) return 0;
  return (((current + dir) % length) + length) % length;
}

/**
 * Pick the first stroke that is not yet complete so the glowing start dot advances smoothly.
 */
export function getActiveStrokeIndex(
  drawnPoints: ReadonlyArray<TracePoint>,
  item: TraceItem,
  forgivingRadius = DEFAULT_FORGIVING_RADIUS
): number {
  if (item.strokes.length <= 1 || drawnPoints.length === 0) return 0;
  for (let i = 0; i < item.strokes.length; i++) {
    const strokeTargets = sampleStrokePoints(item.strokes[i], DEFAULT_TRACE_STEP);
    const evalRes = evaluateTraceCoverage(
      drawnPoints,
      strokeTargets,
      forgivingRadius
    );
    if (!evalRes.isComplete) {
      return i;
    }
  }
  return item.strokes.length - 1;
}
