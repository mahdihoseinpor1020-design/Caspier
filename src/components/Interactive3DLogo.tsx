import { useEffect, useRef } from 'react';
import {
  BOTTOM_BOWL,
  TOP_ARCH,
  lerpRgb,
  normalizedEdgeNormal3D,
  project3D,
  readIsDarkTheme,
  rgbaCss,
  rotate3D,
  signedArea2D,
  type Point2D,
  type Point2DObj,
  type RgbColor,
  type Vec3,
} from './casperLogoGeometry';

interface InteractiveCasperLogoProps {
  onTapBurst: () => void;
  size?: number;
  className?: string;
}

interface LogoPieceRender {
  poly: readonly Point2D[];
  ySpread: number;
  zCenter: number;
  thickness: number;
  isBottomBowl: boolean;
  centerDepth: number;
}

interface LogoSideQuad {
  p0: Point2DObj;
  p1: Point2DObj;
  p2: Point2DObj;
  p3: Point2DObj;
  avgZ: number;
  lightDot: number;
  highlightDot: number;
}

const COBALT_CORE: RgbColor = { r: 0, g: 0x71 / 255, b: 0xe3 / 255 };
const COBALT_HI: RgbColor = { r: 0x64 / 255, g: 0xb5 / 255, b: 1 };
const COBALT_DEEP: RgbColor = { r: 0, g: 0x49 / 255, b: 0x99 / 255 };
const SILVER_HI: RgbColor = { r: 0xf2 / 255, g: 0xf5 / 255, b: 0xfa / 255 };
const SILVER_MID: RgbColor = { r: 0xbc / 255, g: 0xc4 / 255, b: 0xd4 / 255 };
const SILVER_DARK: RgbColor = { r: 0x45 / 255, g: 0x4c / 255, b: 0x5c / 255 };

const TOP_CCW = signedArea2D(TOP_ARCH) > 0;
const BOTTOM_CCW = signedArea2D(BOTTOM_BOWL) > 0;

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly Point2DObj[]) {
  ctx.beginPath();
  pts.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.closePath();
}

function drawMetallicLogoPiece(
  ctx: CanvasRenderingContext2D,
  isDark: boolean,
  piece: LogoPieceRender,
  isCcw: boolean,
  rotY: number,
  rotX: number,
  center: Point2DObj,
  radiusScale: number,
  keyLight: Vec3,
  rimLight: Vec3,
  faceNormal: Vec3,
  facingFront: boolean,
) {
  const poly = piece.poly;
  const frontZ = piece.zCenter + piece.thickness;
  const backZ = piece.zCenter - piece.thickness;

  const front3D = poly.map(([x, y]) =>
    rotate3D({ x, y: y + piece.ySpread, z: frontZ }, rotY, rotX),
  );
  const back3D = poly.map(([x, y]) =>
    rotate3D({ x, y: y + piece.ySpread, z: backZ }, rotY, rotX),
  );
  const front2D = front3D.map((v) => project3D(v, center, radiusScale));
  const back2D = back3D.map((v) => project3D(v, center, radiusScale));

  const quads: LogoSideQuad[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const next = (i + 1) % poly.length;
    const localN = normalizedEdgeNormal3D(
      { x: poly[i][0], y: poly[i][1], z: 0 },
      { x: poly[next][0], y: poly[next][1], z: 0 },
      isCcw,
    );
    const worldN = rotate3D(localN, rotY, rotX);
    const dotKey =
      worldN.x * keyLight.x + worldN.y * keyLight.y + worldN.z * keyLight.z;
    const dotRim =
      worldN.x * rimLight.x + worldN.y * rimLight.y + worldN.z * rimLight.z;
    const avgZ =
      (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25;
    quads.push({
      p0: front2D[i],
      p1: front2D[next],
      p2: back2D[next],
      p3: back2D[i],
      avgZ,
      lightDot: dotKey,
      highlightDot: dotRim,
    });
  }

  quads.sort((a, b) => a.avgZ - b.avgZ);
  for (const q of quads) {
    const t = Math.max(0, Math.min(1, q.lightDot * 0.5 + 0.5));
    const rimBounce = Math.max(0, Math.min(1, q.highlightDot)) * 0.35;
    const baseSide = lerpRgb(SILVER_DARK, SILVER_HI, t * 0.85);
    const tinted = piece.isBottomBowl
      ? lerpRgb(baseSide, COBALT_CORE, 0.35 + rimBounce * 0.45)
      : lerpRgb(baseSide, COBALT_HI, rimBounce * 0.38);
    ctx.beginPath();
    ctx.moveTo(q.p0.x, q.p0.y);
    ctx.lineTo(q.p1.x, q.p1.y);
    ctx.lineTo(q.p2.x, q.p2.y);
    ctx.lineTo(q.p3.x, q.p3.y);
    ctx.closePath();
    ctx.fillStyle = rgbaCss(tinted);
    ctx.fill();
  }

  const facePts = facingFront ? front2D : back2D;
  const capZ = facingFront ? frontZ : backZ;
  const insetPts = poly.map(([x, y]) => {
    const cx = piece.isBottomBowl ? 0 : -0.08;
    const cy = piece.isBottomBowl ? -0.34 : 0.31;
    const ix = cx + (x - cx) * 0.87;
    const iy = cy + (y - cy) * 0.85;
    return project3D(
      rotate3D({ x: ix, y: iy + piece.ySpread, z: capZ }, rotY, rotX),
      center,
      radiusScale,
    );
  });

  const tiltX = Math.max(-0.6, Math.min(0.6, faceNormal.x * 0.55));
  const tiltY = Math.max(-0.6, Math.min(0.6, faceNormal.y * 0.55));
  const glintPos = Math.max(0.15, Math.min(0.85, 0.5 + tiltX * 0.6));

  if (facingFront) {
    const grad = ctx.createLinearGradient(
      center.x - radiusScale * (1 - tiltX * 0.4),
      center.y - radiusScale * (1 + tiltY * 0.4),
      center.x + radiusScale * (1 + tiltX * 0.4),
      center.y + radiusScale * (1 - tiltY * 0.4),
    );
    if (piece.isBottomBowl) {
      grad.addColorStop(0, rgbaCss(COBALT_DEEP));
      grad.addColorStop(Math.max(0.05, glintPos - 0.16), rgbaCss(COBALT_CORE));
      grad.addColorStop(glintPos, rgbaCss(COBALT_HI));
      grad.addColorStop(Math.min(0.95, glintPos + 0.18), '#2997FF');
      grad.addColorStop(1, rgbaCss(COBALT_DEEP));
    } else {
      grad.addColorStop(0, '#8E96A8');
      grad.addColorStop(Math.max(0.05, glintPos - 0.16), rgbaCss(SILVER_MID));
      grad.addColorStop(glintPos, '#FFFFFF');
      grad.addColorStop(Math.min(0.95, glintPos + 0.18), rgbaCss(SILVER_HI));
      grad.addColorStop(1, '#6B7384');
    }

    tracePoly(ctx, facePts);
    ctx.fillStyle = grad;
    ctx.fill();

    tracePoly(ctx, insetPts);
    ctx.strokeStyle = piece.isBottomBowl
      ? 'rgba(0, 37, 84, 0.27)'
      : rgbaCss(SILVER_DARK, 0.25);
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    const edgeGrad = ctx.createLinearGradient(
      center.x - radiusScale,
      center.y - radiusScale,
      center.x + radiusScale,
      center.y + radiusScale,
    );
    edgeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.88)');
    edgeGrad.addColorStop(
      0.5,
      piece.isBottomBowl ? rgbaCss(COBALT_HI) : rgbaCss(SILVER_HI),
    );
    edgeGrad.addColorStop(1, rgbaCss(SILVER_DARK, 0.8));

    tracePoly(ctx, facePts);
    ctx.strokeStyle = edgeGrad;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  } else {
    const backGrad = ctx.createLinearGradient(
      center.x - radiusScale,
      center.y - radiusScale,
      center.x + radiusScale,
      center.y + radiusScale,
    );
    backGrad.addColorStop(0, '#1D222B');
    backGrad.addColorStop(0.5, isDark ? '#23262F' : '#3E424C');
    backGrad.addColorStop(1, '#262D3A');
    tracePoly(ctx, facePts);
    ctx.fillStyle = backGrad;
    ctx.fill();

    tracePoly(ctx, insetPts);
    ctx.strokeStyle = rgbaCss(COBALT_HI, 0.48);
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    const backEdge = ctx.createLinearGradient(
      center.x - radiusScale,
      center.y - radiusScale,
      center.x + radiusScale,
      center.y + radiusScale,
    );
    backEdge.addColorStop(0, rgbaCss(SILVER_HI));
    backEdge.addColorStop(0.5, rgbaCss(SILVER_DARK));
    backEdge.addColorStop(1, rgbaCss(COBALT_CORE, 0.7));
    tracePoly(ctx, facePts);
    ctx.strokeStyle = backEdge;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

export function InteractiveCasperLogo({
  onTapBurst,
  size = 200,
  className = '',
}: InteractiveCasperLogoProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onTapBurstRef = useRef(onTapBurst);
  onTapBurstRef.current = onTapBurst;

  const physicsRef = useRef({
    rotY: 0.24,
    rotX: 0.08,
    velY: 0,
    velX: 0,
    bottomRotY: 0.24,
    bottomRotX: 0.08,
    bottomVelY: 0,
    bottomVelX: 0,
    lightX: 0.45,
    lightY: 0.58,
    scale: 0.92,
    scaleVel: 0,
    explode: 0,
    explodeVel: 0,
    isPressed: false,
    idleTime: 0,
    dragDistance: 0,
    lastPointerX: 0,
    lastPointerY: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const tau = Math.PI * 2;
    let lastTime = 0;
    let rafId = 0;
    const reduceMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const render = (now: number) => {
      if (lastTime === 0) lastTime = now;
      const dt = Math.max(0.001, Math.min(0.05, (now - lastTime) / 1000));
      lastTime = now;
      const p = physicsRef.current;

      if (!reduceMotion || p.isPressed || Math.abs(p.velY) > 0.05) {
        p.idleTime += dt;
      }

      if (!p.isPressed) {
        if (Math.abs(p.velY) > 0.7) {
          p.rotY += p.velY * dt;
          p.rotX = Math.max(-1.15, Math.min(1.15, p.rotX + p.velX * dt));
          p.velY *= Math.max(0.8, Math.min(0.99, 1 - 2.2 * dt));
          p.velX *= Math.max(0.8, Math.min(0.99, 1 - 3.0 * dt));
        } else {
          const restY =
            Math.round(p.rotY / tau) * tau + Math.sin(p.idleTime * 0.56) * 0.22;
          const restX = Math.sin(p.idleTime * 0.42) * 0.07 + 0.05;
          p.velY += ((restY - p.rotY) * 4.5 - p.velY * 2.8) * dt;
          p.velX += ((restX - p.rotX) * 4.5 - p.velX * 2.8) * dt;
          p.rotY += p.velY * dt;
          p.rotX = Math.max(-1.15, Math.min(1.15, p.rotX + p.velX * dt));
        }
      }

      p.bottomVelY += ((p.rotY - p.bottomRotY) * 140 - p.bottomVelY * 13) * dt;
      p.bottomRotY += p.bottomVelY * dt;
      p.bottomVelX += ((p.rotX - p.bottomRotX) * 140 - p.bottomVelX * 13) * dt;
      p.bottomRotX = Math.max(-1.2, Math.min(1.2, p.bottomRotX + p.bottomVelX * dt));

      const targetLx = p.isPressed
        ? Math.max(-1.2, Math.min(1.2, p.rotY * 0.4))
        : -0.42 + Math.cos(p.idleTime * 0.48) * 0.35;
      const targetLy = p.isPressed
        ? Math.max(-1.2, Math.min(1.2, -p.rotX * 0.5 + 0.4))
        : 0.58 + Math.sin(p.idleTime * 0.38) * 0.22;
      const lerpF = Math.max(0, Math.min(1, dt * 6));
      p.lightX += (targetLx - p.lightX) * lerpF;
      p.lightY += (targetLy - p.lightY) * lerpF;

      const targetScale = p.isPressed ? 0.95 : 1;
      p.scaleVel += ((targetScale - p.scale) * 95 - p.scaleVel * 10) * dt;
      p.scale += p.scaleVel * dt;

      const targetExplode = p.isPressed ? 0.38 : 0;
      p.explodeVel += ((targetExplode - p.explode) * 80 - p.explodeVel * 9) * dt;
      p.explode += p.explodeVel * dt;

      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const pxSize = Math.round(size * dpr);
      if (canvas.width !== pxSize || canvas.height !== pxSize) {
        canvas.width = pxSize;
        canvas.height = pxSize;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      const isDark = readIsDarkTheme();
      const accentRgb = isDark ? '41, 151, 255' : '0, 113, 227';
      const titanMidRgb = isDark ? '126, 132, 146' : '125, 130, 144';

      const center = { x: size / 2, y: size / 2 };
      const radiusScale = size * 0.44 * p.scale;
      const floatOffset = Math.sin(p.idleTime * 1.15) * 0.02;

      const glowR = size * 0.54;
      const glowGrad = ctx.createRadialGradient(
        center.x,
        center.y,
        0,
        center.x,
        center.y,
        glowR,
      );
      glowGrad.addColorStop(
        0,
        `rgba(${accentRgb}, ${p.isPressed ? 0.18 : 0.09})`,
      );
      glowGrad.addColorStop(1, `rgba(${accentRgb}, 0)`);
      ctx.fillStyle = glowGrad;
      ctx.beginPath();
      ctx.arc(center.x, center.y, glowR, 0, tau);
      ctx.fill();

      const dialR = size * 0.485;
      const innerDialR = size * 0.42;
      ctx.strokeStyle = `rgba(${accentRgb}, 0.24)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(center.x, center.y, dialR, 0, tau);
      ctx.stroke();

      ctx.strokeStyle = `rgba(${titanMidRgb}, 0.28)`;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.arc(center.x, center.y, innerDialR, 0, tau);
      ctx.stroke();

      const dialPhase = p.idleTime * 0.045;
      ctx.lineCap = 'round';
      for (let i = 0; i < 48; i += 1) {
        const angle = dialPhase + (i / 48) * tau;
        const isCardinal = i % 12 === 0;
        const isMajor = i % 4 === 0;
        const tickInner =
          dialR - (isCardinal ? 7 : isMajor ? 4 : 2.2);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        ctx.strokeStyle = isCardinal
          ? `rgba(${accentRgb}, 0.78)`
          : isMajor
            ? `rgba(${titanMidRgb}, 0.42)`
            : `rgba(${titanMidRgb}, 0.20)`;
        ctx.lineWidth = isCardinal ? 1.5 : 0.9;
        ctx.beginPath();
        ctx.moveTo(center.x + cosA * tickInner, center.y + sinA * tickInner);
        ctx.lineTo(center.x + cosA * dialR, center.y + sinA * dialR);
        ctx.stroke();
      }

      const pieces: LogoPieceRender[] = [
        {
          poly: TOP_ARCH,
          ySpread: p.explode * 0.075,
          zCenter: floatOffset + p.explode * 0.055,
          thickness: 0.115,
          isBottomBowl: false,
          centerDepth: rotate3D(
            { x: 0, y: 0.28 + p.explode * 0.075, z: floatOffset + p.explode * 0.055 },
            p.rotY,
            p.rotX,
          ).z,
        },
        {
          poly: BOTTOM_BOWL,
          ySpread: -p.explode * 0.075,
          zCenter: -floatOffset - p.explode * 0.055,
          thickness: 0.115,
          isBottomBowl: true,
          centerDepth: rotate3D(
            { x: 0, y: -0.34 - p.explode * 0.075, z: -floatOffset - p.explode * 0.055 },
            p.bottomRotY,
            p.bottomRotX,
          ).z,
        },
      ].sort((a, b) => a.centerDepth - b.centerDepth);

      const keyLight: Vec3 = { x: p.lightX, y: p.lightY, z: 0.72 };
      const rimLight: Vec3 = {
        x: -p.lightX * 0.9,
        y: -p.lightY * 0.55,
        z: 0.72,
      };

      for (const piece of pieces) {
        const pRotY = piece.isBottomBowl ? p.bottomRotY : p.rotY;
        const pRotX = piece.isBottomBowl ? p.bottomRotX : p.rotX;
        const faceNormal = rotate3D({ x: 0, y: 0, z: 1 }, pRotY, pRotX);
        const facingFront = faceNormal.z >= 0;
        drawMetallicLogoPiece(
          ctx,
          isDark,
          piece,
          piece.isBottomBowl ? BOTTOM_CCW : TOP_CCW,
          pRotY,
          pRotX,
          center,
          radiusScale,
          keyLight,
          rimLight,
          faceNormal,
          facingFront,
        );
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [size]);

  return (
    <div
      className={`relative select-none touch-none flex items-center justify-center ${className}`}
      style={{ width: size, height: size }}
    >
      <canvas
        ref={canvasRef}
        role="button"
        tabIndex={0}
        aria-label="نشان سه‌بعدی فلزی کاسپیر"
        data-testid="casper_3d_logo"
        className="h-full w-full cursor-grab active:cursor-grabbing rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--casper-accent)]"
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const p = physicsRef.current;
            p.scaleVel = -1.9;
            p.velY += 5.4;
            p.explodeVel = 3.0;
            onTapBurstRef.current();
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = physicsRef.current;
          p.isPressed = true;
          p.velY = 0;
          p.velX = 0;
          p.dragDistance = 0;
          p.lastPointerX = e.clientX;
          p.lastPointerY = e.clientY;
        }}
        onPointerMove={(e) => {
          const p = physicsRef.current;
          if (!p.isPressed) return;
          const dx = e.clientX - p.lastPointerX;
          const dy = e.clientY - p.lastPointerY;
          p.lastPointerX = e.clientX;
          p.lastPointerY = e.clientY;
          p.dragDistance += Math.hypot(dx, dy);
          p.rotY += dx * 0.0115;
          p.rotX = Math.max(-1.15, Math.min(1.15, p.rotX - dy * 0.009));
          p.velY = p.velY * 0.55 + dx * 0.3;
          p.velX = p.velX * 0.55 - dy * 0.22;
        }}
        onPointerUp={() => {
          const p = physicsRef.current;
          const wasTap = p.dragDistance < 8;
          p.isPressed = false;
          if (wasTap) {
            p.scaleVel = -1.9;
            p.velY += 5.4;
            p.explodeVel = 3.0;
            onTapBurstRef.current();
          }
        }}
        onPointerCancel={() => {
          physicsRef.current.isPressed = false;
        }}
      />
    </div>
  );
}
