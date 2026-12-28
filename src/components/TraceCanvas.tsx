import { useEffect, useMemo, useRef } from 'react';
import {
  DEFAULT_TRACE_STEP,
  evaluateTraceCoverage,
  getActiveStrokeIndex,
  sampleTraceTargets,
  type TraceItem,
  type TracePoint,
  type TraceStroke,
} from '../game/traceShapes';

export interface TraceCanvasProps {
  item: TraceItem;
  strokeColor: string;
  softBg: string;
  clearSignal: number;
  onInteract?: () => void;
  onComplete: (item: TraceItem, coverage: number) => void;
  onClose: (item: TraceItem, coverage: number) => void;
}

interface UserStroke {
  color: string;
  points: TracePoint[];
}

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  rotation: number;
  vRot: number;
  life: number;
  maxLife: number;
  shape: 'star' | 'circle';
}

const CONFETTI_COLORS = [
  '#FF5D8F',
  '#FFD166',
  '#38D399',
  '#4CC9F0',
  '#9B72FF',
  '#FF8C42',
];

function computeStrokeLength(points: TracePoint[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y
    );
  }
  return len;
}

function getPointAndTangentAtDistance(
  points: TracePoint[],
  targetDist: number
): { x: number; y: number; angle: number } | null {
  if (points.length < 2) return null;
  let traveled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 0.001) continue;
    if (traveled + segLen >= targetDist) {
      const t = (targetDist - traveled) / segLen;
      return {
        x: a.x + dx * t,
        y: a.y + dy * t,
        angle: Math.atan2(dy, dx),
      };
    }
    traveled += segLen;
  }
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  return {
    x: last.x,
    y: last.y,
    angle: Math.atan2(last.y - prev.y, last.x - prev.x),
  };
}

function drawStarShape(
  ctx: CanvasRenderingContext2D,
  rOuter: number,
  rInner: number
) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const rad = (-Math.PI / 2) + (i * Math.PI) / 5;
    const px = Math.cos(rad) * r;
    const py = Math.sin(rad) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function tracePolylinePath(
  ctx: CanvasRenderingContext2D,
  points: TracePoint[],
  toX: (x: number) => number,
  toY: (y: number) => number
) {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(toX(points[0].x), toY(points[0].y));
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(toX(points[i].x), toY(points[i].y));
  }
}

function drawGuideArrows(
  ctx: CanvasRenderingContext2D,
  stroke: TraceStroke,
  toX: (x: number) => number,
  toY: (y: number) => number,
  scale: number,
  color: string
) {
  const totalLen = computeStrokeLength(stroke.points);
  if (totalLen < 160) return;

  const fracs =
    totalLen >= 1300
      ? [0.22, 0.5, 0.78]
      : totalLen >= 700
        ? [0.3, 0.7]
        : [0.54];

  const arrowSize = Math.max(9, 26 * scale);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.6, 8 * scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const frac of fracs) {
    const sample = getPointAndTangentAtDistance(stroke.points, totalLen * frac);
    if (!sample) continue;
    ctx.save();
    ctx.translate(toX(sample.x), toY(sample.y));
    ctx.rotate(sample.angle);
    ctx.beginPath();
    ctx.moveTo(-arrowSize * 0.65, -arrowSize * 0.6);
    ctx.lineTo(arrowSize * 0.45, 0);
    ctx.lineTo(-arrowSize * 0.65, arrowSize * 0.6);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

export function TraceCanvas({
  item,
  strokeColor,
  softBg,
  clearSignal,
  onInteract,
  onComplete,
  onClose,
}: TraceCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const itemRef = useRef(item);
  itemRef.current = item;

  const colorRef = useRef(strokeColor);
  colorRef.current = strokeColor;

  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;

  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const guideTargets = useMemo(
    () => sampleTraceTargets(item, DEFAULT_TRACE_STEP),
    [item]
  );
  const guideTargetsRef = useRef(guideTargets);
  guideTargetsRef.current = guideTargets;

  const userStrokesRef = useRef<UserStroke[]>([]);
  const allDrawnPointsRef = useRef<TracePoint[]>([]);
  const activePointerIdRef = useRef<number | null>(null);
  const activeStrokeIdxRef = useRef(0);
  const completedRef = useRef(false);
  const lastClosePointCountRef = useRef(0);
  const celebrationLockUntilRef = useRef(0);
  const particlesRef = useRef<ConfettiParticle[]>([]);
  const viewMetricsRef = useRef({
    width: 1,
    height: 1,
    size: 1,
    offsetX: 0,
    offsetY: 0,
    dpr: 1,
  });
  const reducedMotionRef = useRef(false);

  // Detect prefers-reduced-motion once
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionRef.current = mq.matches;
    const handleChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  // Reset ink & celebration whenever active item changes or Clear is tapped
  useEffect(() => {
    userStrokesRef.current = [];
    allDrawnPointsRef.current = [];
    activePointerIdRef.current = null;
    activeStrokeIdxRef.current = 0;
    completedRef.current = false;
    lastClosePointCountRef.current = 0;
    celebrationLockUntilRef.current = 0;
    particlesRef.current = [];
  }, [item.id, clearSignal]);

  // Size canvas responsively with DPR scaling and run crisp rAF render loop
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId: number | null = null;
    let lastTime = performance.now();

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const { width, height, size, offsetX, offsetY, dpr } = viewMetricsRef.current;
      const scale = size / 1000;
      const toX = (x: number) => offsetX + x * scale;
      const toY = (y: number) => offsetY + y * scale;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const curItem = itemRef.current;
      const curColor = colorRef.current;
      const guideWidth = Math.max(22, 92 * scale);

      // 1. Soft wide rounded under-track
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = guideWidth + Math.max(8, 20 * scale);
      for (const stroke of curItem.strokes) {
        tracePolylinePath(ctx, stroke.points, toX, toY);
        ctx.stroke();
      }
      ctx.restore();

      // 2. Thick rounded dashed guide track
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `${curColor}40`;
      ctx.lineWidth = guideWidth;
      for (const stroke of curItem.strokes) {
        tracePolylinePath(ctx, stroke.points, toX, toY);
        ctx.stroke();
      }
      ctx.strokeStyle = `${curColor}95`;
      ctx.lineWidth = Math.max(4, 14 * scale);
      ctx.setLineDash([Math.max(8, 22 * scale), Math.max(10, 26 * scale)]);
      for (const stroke of curItem.strokes) {
        tracePolylinePath(ctx, stroke.points, toX, toY);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Crisp directional arrows along each stroke
      for (const stroke of curItem.strokes) {
        drawGuideArrows(ctx, stroke, toX, toY, scale, `${curColor}CC`);
      }

      // 4. Forgiving free-finger ink strokes
      const userStrokes = userStrokesRef.current;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const inkWidth = Math.max(18, 62 * scale);
      for (const s of userStrokes) {
        const pts = s.points;
        if (pts.length === 0) continue;
        ctx.strokeStyle = s.color;
        ctx.fillStyle = s.color;
        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(toX(pts[0].x), toY(pts[0].y), inkWidth / 2, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        ctx.lineWidth = inkWidth;
        ctx.beginPath();
        ctx.moveTo(toX(pts[0].x), toY(pts[0].y));
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = (pts[i].x + pts[i + 1].x) / 2;
          const midY = (pts[i].y + pts[i + 1].y) / 2;
          ctx.quadraticCurveTo(toX(pts[i].x), toY(pts[i].y), toX(midX), toY(midY));
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(toX(last.x), toY(last.y));
        ctx.stroke();
      }
      ctx.restore();

      // 5. Glowing, gently pulsing start dot at the start of the active stroke
      if (!completedRef.current && curItem.strokes.length > 0) {
        const idx = Math.min(
          activeStrokeIdxRef.current,
          curItem.strokes.length - 1
        );
        const startPt = curItem.strokes[idx]?.points[0];
        if (startPt) {
          const sx = toX(startPt.x);
          const sy = toY(startPt.y);
          const pulse = reducedMotionRef.current
            ? 0
            : 0.5 + 0.5 * Math.sin(now * 0.0055);
          const baseR = Math.max(12, 34 * scale);

          // Outer glow halo
          ctx.save();
          ctx.beginPath();
          ctx.arc(sx, sy, baseR * (1.35 + pulse * 0.55), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(16, 185, 129, ${(0.22 + (1 - pulse) * 0.14).toFixed(3)})`;
          ctx.fill();

          // Crisp start button circle
          ctx.beginPath();
          ctx.arc(sx, sy, baseR, 0, Math.PI * 2);
          ctx.fillStyle = '#10B981';
          ctx.fill();
          ctx.lineWidth = Math.max(3, 8 * scale);
          ctx.strokeStyle = '#FFFFFF';
          ctx.stroke();

          // White inner dot
          ctx.beginPath();
          ctx.arc(sx, sy, baseR * 0.34, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.restore();
        }
      }

      // 6. Celebratory confetti & sparkles burst
      const particles = particlesRef.current;
      if (particles.length > 0) {
        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.life += dt;
          if (p.life >= p.maxLife) {
            particles.splice(i, 1);
            continue;
          }
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vy += 420 * dt;
          p.rotation += p.vRot * dt;
          const alpha = Math.max(0, 1 - p.life / p.maxLife);

          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(toX(p.x), toY(p.y));
          ctx.rotate(p.rotation);
          ctx.fillStyle = p.color;
          const pr = Math.max(4, p.size * scale);
          if (p.shape === 'star') {
            drawStarShape(ctx, pr, pr * 0.46);
          } else {
            ctx.beginPath();
            ctx.arc(0, 0, pr * 0.72, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    };

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const size = Math.min(width, height);
      viewMetricsRef.current = {
        width,
        height,
        size,
        offsetX: (width - size) / 2,
        offsetY: (height - size) / 2,
        dpr,
      };
      // Synchronously redraw preserved normalized strokes after resize/rotation
      drawFrame(performance.now());
    };

    const loop = (now: number) => {
      drawFrame(now);
      if (!document.hidden) {
        rafId = requestAnimationFrame(loop);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);

    const handleVisibility = () => {
      if (document.hidden && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (!document.hidden && rafId === null) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    rafId = requestAnimationFrame(loop);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  const toNormalizedPoint = (clientX: number, clientY: number): TracePoint => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 500, y: 500 };
    const rect = canvas.getBoundingClientRect();
    const { size, offsetX, offsetY } = viewMetricsRef.current;
    const scale = Math.max(0.001, size / 1000);
    return {
      x: (clientX - rect.left - offsetX) / scale,
      y: (clientY - rect.top - offsetY) / scale,
    };
  };

  const spawnCelebrationBurst = () => {
    const particles: ConfettiParticle[] = [];
    for (let i = 0; i < 36; i++) {
      const angle = (Math.PI * 2 * i) / 36 + (Math.random() - 0.5) * 0.25;
      const speed = 220 + Math.random() * 440;
      particles.push({
        x: 500 + (Math.random() - 0.5) * 140,
        y: 470 + (Math.random() - 0.5) * 140,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 180,
        size: 16 + Math.random() * 18,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 8,
        life: 0,
        maxLife: 1.05 + Math.random() * 0.45,
        shape: i % 2 === 0 ? 'star' : 'circle',
      });
    }
    particlesRef.current = particles;
  };

  const appendInterpolatedPoint = (nextPt: TracePoint) => {
    const strokes = userStrokesRef.current;
    const currentStroke = strokes[strokes.length - 1];
    if (!currentStroke) return;
    const pts = currentStroke.points;
    const prev = pts[pts.length - 1];
    if (!prev) {
      pts.push(nextPt);
      allDrawnPointsRef.current.push(nextPt);
      return;
    }
    const dx = nextPt.x - prev.x;
    const dy = nextPt.y - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) return;
    const steps = Math.max(1, Math.ceil(dist / 14));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = { x: prev.x + dx * t, y: prev.y + dy * t };
      pts.push(p);
      allDrawnPointsRef.current.push(p);
    }
  };

  const finishActiveStroke = () => {
    if (activePointerIdRef.current === null) return;
    activePointerIdRef.current = null;

    if (completedRef.current) return;

    const allPts = allDrawnPointsRef.current;
    const evaluation = evaluateTraceCoverage(allPts, guideTargetsRef.current);
    activeStrokeIdxRef.current = getActiveStrokeIndex(allPts, itemRef.current);

    if (evaluation.isComplete) {
      completedRef.current = true;
      celebrationLockUntilRef.current = Date.now() + 1100;
      spawnCelebrationBurst();
      onCompleteRef.current(itemRef.current, evaluation.coverage);
    } else if (
      evaluation.isClose &&
      allPts.length >= 4 &&
      allPts.length > lastClosePointCountRef.current + 3
    ) {
      lastClosePointCountRef.current = allPts.length;
      onCloseRef.current(itemRef.current, evaluation.coverage);
    }
  };

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => e.preventDefault()}
      className="relative flex-1 min-h-0 w-full rounded-[1.5rem] border-4 border-dashed transition-colors duration-300 overflow-hidden select-none touch-none"
      style={{
        borderColor: `${strokeColor}88`,
        backgroundColor: softBg,
        touchAction: 'none',
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Trace ${item.label}`}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          touchAction: 'none',
          WebkitTouchCallout: 'none',
          WebkitUserSelect: 'none',
        }}
        className="block h-full w-full cursor-crosshair select-none touch-none"
        onPointerDown={(e) => {
          onInteractRef.current?.();
          if (Date.now() < celebrationLockUntilRef.current) return;
          if (activePointerIdRef.current !== null) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          activePointerIdRef.current = e.pointerId;
          const pt = toNormalizedPoint(e.clientX, e.clientY);
          userStrokesRef.current.push({
            color: colorRef.current,
            points: [pt],
          });
          allDrawnPointsRef.current.push(pt);
        }}
        onPointerMove={(e) => {
          if (activePointerIdRef.current !== e.pointerId) return;
          e.preventDefault();
          const coalesced =
            typeof e.nativeEvent.getCoalescedEvents === 'function'
              ? e.nativeEvent.getCoalescedEvents()
              : [];
          if (coalesced.length > 0) {
            for (const ev of coalesced) {
              appendInterpolatedPoint(toNormalizedPoint(ev.clientX, ev.clientY));
            }
          } else {
            appendInterpolatedPoint(toNormalizedPoint(e.clientX, e.clientY));
          }
        }}
        onPointerUp={(e) => {
          if (activePointerIdRef.current !== e.pointerId) return;
          e.preventDefault();
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          finishActiveStroke();
        }}
        onPointerCancel={(e) => {
          if (activePointerIdRef.current !== e.pointerId) return;
          finishActiveStroke();
        }}
        onLostPointerCapture={(e) => {
          if (activePointerIdRef.current !== e.pointerId) return;
          finishActiveStroke();
        }}
      />
    </div>
  );
}
