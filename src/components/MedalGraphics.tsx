import { useEffect, useRef } from 'react';
import { MEDAL_META_MAP, type MedalId, type MedalInfo } from '../types/casper';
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

interface MedalInlaySpec {
  poly: readonly Point2D[];
  color: RgbColor;
  metallic: number;
}

interface MedalBlueprint {
  outerPoly: readonly Point2D[];
  innerPlatePoly: readonly Point2D[];
  inlays: MedalInlaySpec[];
  rimRgb: RgbColor;
  plateRgb: RgbColor;
  emblemRgb: RgbColor;
  accentRgb: RgbColor;
  emblemScale: number;
  emblemOffsetX: number;
  emblemOffsetY: number;
  hasReeding: boolean;
}

interface MedalMaterialSpec {
  rimBright: RgbColor;
  rimMid: RgbColor;
  rimDark: RgbColor;
  corePlate: RgbColor;
  emblemBright: RgbColor;
  emblemEdge: RgbColor;
  accentGlow: RgbColor;
  inlays: MedalInlaySpec[];
}

interface MedalSideQuad {
  p0: Point2DObj;
  p1: Point2DObj;
  p2: Point2DObj;
  p3: Point2DObj;
  avgZ: number;
  shade: number;
  reedDarken: boolean;
}

const MINI_PLAT: RgbColor = { r: 0.91, g: 0.93, b: 0.96 };
const MINI_TITAN: RgbColor = { r: 0.62, g: 0.66, b: 0.74 };
const MINI_COBALT: RgbColor = { r: 0.08, g: 0.48, b: 0.94 };
const MINI_OBS: RgbColor = { r: 0.075, g: 0.09, b: 0.135 };
const WHITE_RGB: RgbColor = { r: 1, g: 1, b: 1 };
const BLACK_RGB: RgbColor = { r: 0, g: 0, b: 0 };
const DARK_SLATE_RGB: RgbColor = { r: 0x14 / 255, g: 0x18 / 255, b: 0x20 / 255 };

function scalePoly(
  poly: readonly Point2D[],
  scale: number,
  dx = 0,
  dy = 0,
): Point2D[] {
  return poly.map(([x, y]) => [x * scale + dx, y * scale + dy]);
}

function circlePoly(
  radius: number,
  cx = 0,
  cy = 0,
  segments = 64,
): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (i / segments) * 2 * Math.PI;
    out.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return out;
}

function roundPolygon(
  poly: readonly Point2D[],
  radii: readonly number[],
  steps = 6,
): Point2D[] {
  const n = poly.length;
  const out: Point2D[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = poly[(i + n - 1) % n];
    const b = poly[i];
    const c = poly[(i + 1) % n];
    const l1 = Math.max(1e-5, Math.hypot(a[0] - b[0], a[1] - b[1]));
    const l2 = Math.max(1e-5, Math.hypot(c[0] - b[0], c[1] - b[1]));
    const r = radii[i % radii.length];
    const t1 = Math.min(r, l1 * 0.45);
    const t2 = Math.min(r, l2 * 0.45);
    const p1x = b[0] + ((a[0] - b[0]) / l1) * t1;
    const p1y = b[1] + ((a[1] - b[1]) / l1) * t1;
    const p2x = b[0] + ((c[0] - b[0]) / l2) * t2;
    const p2y = b[1] + ((c[1] - b[1]) / l2) * t2;
    for (let k = 0; k <= steps; k += 1) {
      const u = k / steps;
      const w = 1 - u;
      out.push([
        w * w * p1x + 2 * w * u * b[0] + u * u * p2x,
        w * w * p1y + 2 * w * u * b[1] + u * u * p2y,
      ]);
    }
  }
  return out;
}

function roundPolygonUniform(poly: readonly Point2D[], radius: number): Point2D[] {
  return roundPolygon(
    poly,
    poly.map(() => radius),
  );
}

function polyStarRounded(outerR: number, innerR: number): Point2D[] {
  const raw: Point2D[] = [];
  for (let i = 0; i < 10; i += 1) {
    const a = Math.PI / 2 + (i / 10) * 2 * Math.PI;
    const rr = i % 2 === 0 ? outerR : innerR;
    raw.push([Math.cos(a) * rr, Math.sin(a) * rr]);
  }
  return roundPolygonUniform(raw, 0.07);
}

function hexRounded(): Point2D[] {
  const raw: Point2D[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = Math.PI / 2 + (i / 6) * 2 * Math.PI;
    raw.push([Math.cos(a) * 1.03, Math.sin(a) * 1.03]);
  }
  return roundPolygonUniform(raw, 0.18);
}

function bannerRounded(): Point2D[] {
  const raw: Point2D[] = [
    [-0.88, 1.02],
    [-0.88, -0.96],
    [0, -0.48],
    [0.88, -0.96],
    [0.88, 1.02],
  ];
  return roundPolygon(raw, [0.18, 0.09, 0.07, 0.09, 0.18]);
}

const SHAPE_DISC = circlePoly(1, 0, 0);
const SHAPE_HEX = hexRounded();
const SHAPE_BANNER = bannerRounded();
const SHAPE_STAR = polyStarRounded(1.12, 0.62);

const BLUEPRINTS: Record<MedalId, MedalBlueprint> = {
  member: {
    outerPoly: SHAPE_DISC,
    innerPlatePoly: scalePoly(SHAPE_DISC, 0.84),
    inlays: [
      { poly: circlePoly(0.68, 0, 0), color: { r: 0.56, g: 0.62, b: 0.72 }, metallic: 0.7 },
      { poly: circlePoly(0.54, 0, 0), color: MINI_OBS, metallic: 0.1 },
    ],
    rimRgb: MINI_PLAT,
    plateRgb: MINI_OBS,
    emblemRgb: { r: 0.95, g: 0.96, b: 0.98 },
    accentRgb: MINI_COBALT,
    emblemScale: 0.36,
    emblemOffsetX: 0,
    emblemOffsetY: 0,
    hasReeding: true,
  },
  pioneer: {
    outerPoly: SHAPE_HEX,
    innerPlatePoly: scalePoly(SHAPE_HEX, 0.84),
    inlays: [
      { poly: circlePoly(0.64, 0, 0), color: MINI_COBALT, metallic: 0.82 },
      { poly: circlePoly(0.5, 0, 0), color: { r: 0.06, g: 0.08, b: 0.13 }, metallic: 0.1 },
    ],
    rimRgb: { r: 0.76, g: 0.8, b: 0.88 },
    plateRgb: { r: 0.06, g: 0.08, b: 0.13 },
    emblemRgb: MINI_PLAT,
    accentRgb: { r: 0.28, g: 0.65, b: 1 },
    emblemScale: 0.34,
    emblemOffsetX: 0,
    emblemOffsetY: 0,
    hasReeding: true,
  },
  explorer: {
    outerPoly: SHAPE_BANNER,
    innerPlatePoly: scalePoly(SHAPE_BANNER, 0.84),
    inlays: [
      { poly: circlePoly(0.5, 0, 0.1), color: MINI_COBALT, metallic: 0.84 },
      { poly: circlePoly(0.38, 0, 0.1), color: { r: 0.06, g: 0.08, b: 0.12 }, metallic: 0.1 },
    ],
    rimRgb: { r: 0.72, g: 0.76, b: 0.84 },
    plateRgb: { r: 0.065, g: 0.085, b: 0.125 },
    emblemRgb: { r: 0.94, g: 0.97, b: 1 },
    accentRgb: { r: 0.28, g: 0.65, b: 1 },
    emblemScale: 0.34,
    emblemOffsetX: 0,
    emblemOffsetY: -0.06,
    hasReeding: true,
  },
  companion: {
    outerPoly: SHAPE_BANNER,
    innerPlatePoly: scalePoly(SHAPE_BANNER, 0.84),
    inlays: [
      { poly: circlePoly(0.5, 0, 0.1), color: { r: 0.92, g: 0.32, b: 0.28 }, metallic: 0.68 },
      { poly: circlePoly(0.38, 0, 0.1), color: { r: 0.08, g: 0.08, b: 0.11 }, metallic: 0.1 },
    ],
    rimRgb: { r: 0.76, g: 0.78, b: 0.84 },
    plateRgb: { r: 0.07, g: 0.08, b: 0.11 },
    emblemRgb: MINI_PLAT,
    accentRgb: { r: 0.92, g: 0.32, b: 0.28 },
    emblemScale: 0.34,
    emblemOffsetX: 0,
    emblemOffsetY: -0.06,
    hasReeding: true,
  },
  bright: {
    outerPoly: SHAPE_HEX,
    innerPlatePoly: scalePoly(SHAPE_HEX, 0.84),
    inlays: [
      { poly: polyStarRounded(0.68, 0.38), color: { r: 0.19, g: 0.82, b: 0.35 }, metallic: 0.74 },
    ],
    rimRgb: MINI_TITAN,
    plateRgb: { r: 0.05, g: 0.1, b: 0.08 },
    emblemRgb: MINI_PLAT,
    accentRgb: { r: 0.19, g: 0.82, b: 0.35 },
    emblemScale: 0.3,
    emblemOffsetX: 0,
    emblemOffsetY: 0,
    hasReeding: true,
  },
  star: {
    outerPoly: SHAPE_STAR,
    innerPlatePoly: scalePoly(SHAPE_STAR, 0.84),
    inlays: [
      { poly: polyStarRounded(0.66, 0.36), color: { r: 0.39, g: 0.71, b: 1 }, metallic: 0.86 },
    ],
    rimRgb: MINI_PLAT,
    plateRgb: { r: 0.06, g: 0.09, b: 0.15 },
    emblemRgb: { r: 0.96, g: 0.98, b: 1 },
    accentRgb: MINI_COBALT,
    emblemScale: 0.3,
    emblemOffsetX: 0,
    emblemOffsetY: 0,
    hasReeding: true,
  },
};

function lockColor(c: RgbColor): RgbColor {
  const r = Math.max(0, Math.min(1, c.r * 0.46 + 0.12));
  const g = Math.max(0, Math.min(1, c.g * 0.46 + 0.12));
  const b = Math.max(0, Math.min(1, c.b * 0.46 + 0.13));
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return {
    r: Math.max(0, Math.min(1, r * 0.1 + lum * 0.9)),
    g: Math.max(0, Math.min(1, g * 0.1 + lum * 0.9)),
    b: Math.max(0, Math.min(1, b * 0.1 + lum * 0.9)),
    a: 1,
  };
}

function materialSpecFor(
  bp: MedalBlueprint,
  unlocked: boolean,
): MedalMaterialSpec {
  const rimBase = unlocked ? bp.rimRgb : lockColor(bp.rimRgb);
  const rimBright = lerpRgb(rimBase, WHITE_RGB, unlocked ? 0.42 : 0.18);
  const rimMid = rimBase;
  const rimDark = lerpRgb(rimBase, DARK_SLATE_RGB, unlocked ? 0.62 : 0.7);
  const plate = unlocked ? bp.plateRgb : lockColor(bp.plateRgb);
  const embBase = unlocked ? bp.emblemRgb : lockColor(bp.emblemRgb);
  const embBright = lerpRgb(embBase, WHITE_RGB, unlocked ? 0.24 : 0.12);
  const embEdge = unlocked ? bp.accentRgb : rimDark;
  const inlays = bp.inlays.map((inlay) => ({
    poly: inlay.poly,
    color: unlocked ? inlay.color : lockColor(inlay.color),
    metallic: unlocked ? inlay.metallic : inlay.metallic * 0.35,
  }));
  return {
    rimBright,
    rimMid,
    rimDark,
    corePlate: plate,
    emblemBright: embBright,
    emblemEdge: embEdge,
    accentGlow: bp.accentRgb,
    inlays,
  };
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly Point2DObj[]) {
  ctx.beginPath();
  pts.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.closePath();
}

function renderMedalToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  medalId: MedalId,
  unlocked: boolean,
  rotY: number,
  rotX: number,
) {
  const isDark = readIsDarkTheme();
  const titaniumDark: RgbColor = isDark
    ? { r: 0x23 / 255, g: 0x26 / 255, b: 0x2f / 255 }
    : { r: 0x3e / 255, g: 0x42 / 255, b: 0x4c / 255 };
  const bp = BLUEPRINTS[medalId];
  const spec = materialSpecFor(bp, unlocked);
  const outerPoly = bp.outerPoly;
  const innerPlatePoly = bp.innerPlatePoly;
  const isCcw = signedArea2D(outerPoly) > 0;

  ctx.clearRect(0, 0, width, height);
  const minDim = Math.min(width, height);
  const center: Point2DObj = { x: width / 2, y: height / 2 };
  const scale = minDim * 0.415;

  const proj = (x: number, y: number, z: number): Point2DObj =>
    project3D(rotate3D({ x, y, z }, rotY, rotX), center, scale, 0.2);

  const polyPts = (
    poly: readonly Point2D[],
    z: number,
    mirrorX = false,
  ): Point2DObj[] =>
    poly.map(([x, y]) => proj(mirrorX ? -x : x, y, z));

  if (unlocked) {
    const glowR = minDim * 0.5;
    const g = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, glowR);
    g.addColorStop(0, rgbaCss(spec.accentGlow, 0.16));
    g.addColorStop(1, rgbaCss(spec.accentGlow, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(center.x, center.y, glowR, 0, Math.PI * 2);
    ctx.fill();
  }

  const halfThick = 0.095;
  const front3D = outerPoly.map(([x, y]) =>
    rotate3D({ x, y, z: halfThick }, rotY, rotX),
  );
  const back3D = outerPoly.map(([x, y]) =>
    rotate3D({ x, y, z: -halfThick }, rotY, rotX),
  );
  const front2D = front3D.map((v) => project3D(v, center, scale, 0.2));
  const back2D = back3D.map((v) => project3D(v, center, scale, 0.2));

  const keyLight: Vec3 = { x: -0.5, y: 0.65, z: 0.8 };
  const sideQuads: MedalSideQuad[] = [];
  for (let i = 0; i < outerPoly.length; i += 1) {
    const next = (i + 1) % outerPoly.length;
    const localN = normalizedEdgeNormal3D(
      { x: outerPoly[i][0], y: outerPoly[i][1], z: 0 },
      { x: outerPoly[next][0], y: outerPoly[next][1], z: 0 },
      isCcw,
    );
    const worldN = rotate3D(localN, rotY, rotX);
    const dot =
      worldN.x * keyLight.x + worldN.y * keyLight.y + worldN.z * keyLight.z;
    const shade = Math.max(0, Math.min(1, dot * 0.45 + 0.52));
    const avgZ =
      (front3D[i].z + front3D[next].z + back3D[i].z + back3D[next].z) * 0.25;
    sideQuads.push({
      p0: front2D[i],
      p1: front2D[next],
      p2: back2D[next],
      p3: back2D[i],
      avgZ,
      shade,
      reedDarken: bp.hasReeding && i % 2 === 1,
    });
  }

  sideQuads.sort((a, b) => a.avgZ - b.avgZ);
  for (const q of sideQuads) {
    const baseMetal = lerpRgb(spec.rimDark, spec.rimBright, q.shade * 0.88);
    const finalSide = q.reedDarken
      ? lerpRgb(baseMetal, spec.rimDark, 0.24)
      : baseMetal;
    ctx.beginPath();
    ctx.moveTo(q.p0.x, q.p0.y);
    ctx.lineTo(q.p1.x, q.p1.y);
    ctx.lineTo(q.p2.x, q.p2.y);
    ctx.lineTo(q.p3.x, q.p3.y);
    ctx.closePath();
    ctx.fillStyle = rgbaCss(finalSide);
    ctx.fill();
  }

  const normal = rotate3D({ x: 0, y: 0, z: 1 }, rotY, rotX);
  const facingFront = normal.z >= 0;
  const tiltX = Math.max(-0.55, Math.min(0.55, normal.x * 0.5));
  const tiltY = Math.max(-0.55, Math.min(0.55, normal.y * 0.5));
  const glint = Math.max(0.18, Math.min(0.82, 0.48 + tiltX * 0.55));

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (facingFront) {
    const frontRimPts = polyPts(outerPoly, halfThick);
    const rimGrad = ctx.createLinearGradient(
      center.x - scale * (1 - tiltX * 0.35),
      center.y - scale * (1 + tiltY * 0.35),
      center.x + scale * (1 + tiltX * 0.35),
      center.y + scale * (1 - tiltY * 0.35),
    );
    rimGrad.addColorStop(0, rgbaCss(spec.rimDark));
    rimGrad.addColorStop(Math.max(0.05, glint - 0.18), rgbaCss(spec.rimMid));
    rimGrad.addColorStop(glint, rgbaCss(spec.rimBright));
    rimGrad.addColorStop(Math.min(0.95, glint + 0.18), rgbaCss(spec.rimMid));
    rimGrad.addColorStop(1, rgbaCss(spec.rimDark));

    tracePoly(ctx, frontRimPts);
    ctx.fillStyle = rimGrad;
    ctx.fill();
    ctx.strokeStyle = rgbaCss(spec.rimBright, 0.78);
    ctx.lineWidth = 1.4;
    ctx.stroke();

    const plateZ = halfThick + 0.01;
    const platePts = polyPts(innerPlatePoly, plateZ);
    const plateGrad = ctx.createLinearGradient(
      center.x - scale * 0.6,
      center.y - scale * 0.6,
      center.x + scale * 0.6,
      center.y + scale * 0.6,
    );
    plateGrad.addColorStop(0, rgbaCss(spec.corePlate));
    plateGrad.addColorStop(0.5, rgbaCss(lerpRgb(spec.corePlate, titaniumDark, 0.3)));
    plateGrad.addColorStop(1, rgbaCss(spec.corePlate));

    tracePoly(ctx, platePts);
    ctx.fillStyle = plateGrad;
    ctx.fill();
    ctx.strokeStyle = rgbaCss(spec.rimMid, 0.42);
    ctx.lineWidth = 1;
    ctx.stroke();

    spec.inlays.forEach((inlay, idx) => {
      const zLayer = plateZ + 0.008 + idx * 0.006;
      const inlayPts = polyPts(inlay.poly, zLayer);
      tracePoly(ctx, inlayPts);
      if (inlay.metallic > 0.3) {
        const hi = lerpRgb(inlay.color, WHITE_RGB, 0.28 * inlay.metallic);
        const lo = lerpRgb(inlay.color, BLACK_RGB, 0.34);
        const inlayGrad = ctx.createLinearGradient(
          center.x - scale * 0.65,
          center.y - scale * 0.65,
          center.x + scale * 0.65,
          center.y + scale * 0.65,
        );
        inlayGrad.addColorStop(0, rgbaCss(lo));
        inlayGrad.addColorStop(glint, rgbaCss(hi));
        inlayGrad.addColorStop(1, rgbaCss(lo));
        ctx.fillStyle = inlayGrad;
        ctx.fill();
        ctx.strokeStyle = rgbaCss(hi, 0.65);
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.fillStyle = rgbaCss(inlay.color);
        ctx.fill();
        ctx.strokeStyle = rgbaCss(spec.rimDark, 0.55);
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    });

    const shadowZ = plateZ + 0.022;
    const topZ = plateZ + 0.042;
    for (const part of [TOP_ARCH, BOTTOM_BOWL]) {
      const shadowPts = part.map(([x, y]) =>
        proj(x * bp.emblemScale + bp.emblemOffsetX, y * bp.emblemScale + bp.emblemOffsetY, shadowZ),
      );
      const topPts = part.map(([x, y]) =>
        proj(x * bp.emblemScale + bp.emblemOffsetX, y * bp.emblemScale + bp.emblemOffsetY, topZ),
      );
      tracePoly(ctx, shadowPts);
      ctx.fillStyle = rgbaCss(spec.rimDark);
      ctx.fill();

      tracePoly(ctx, topPts);
      ctx.fillStyle = rgbaCss(spec.emblemBright);
      ctx.fill();
      ctx.strokeStyle = rgbaCss(spec.emblemEdge, 0.72);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  } else {
    const backRimPts = polyPts(outerPoly, -halfThick);
    const backGrad = ctx.createLinearGradient(
      center.x - scale,
      center.y - scale,
      center.x + scale,
      center.y + scale,
    );
    backGrad.addColorStop(0, rgbaCss(spec.rimDark));
    backGrad.addColorStop(1 - glint, rgbaCss(spec.rimMid));
    backGrad.addColorStop(1, rgbaCss(spec.rimDark));
    tracePoly(ctx, backRimPts);
    ctx.fillStyle = backGrad;
    ctx.fill();
    ctx.strokeStyle = rgbaCss(spec.rimBright, 0.55);
    ctx.lineWidth = 1.3;
    ctx.stroke();

    const backPlateZ = -halfThick - 0.008;
    const backPlateColor = unlocked ? MINI_OBS : lockColor(MINI_OBS);
    const backCorePts = polyPts(innerPlatePoly, backPlateZ);
    tracePoly(ctx, backCorePts);
    ctx.fillStyle = rgbaCss(backPlateColor);
    ctx.fill();
    ctx.strokeStyle = rgbaCss(spec.rimMid, 0.35);
    ctx.lineWidth = 0.9;
    ctx.stroke();

    const markScale = bp.emblemScale * 0.82;
    const backEmblemZ = backPlateZ - 0.012;
    for (const part of [TOP_ARCH, BOTTOM_BOWL]) {
      const hallmarkPts = part.map(([x, y]) =>
        proj(-x * markScale + bp.emblemOffsetX, y * markScale + bp.emblemOffsetY, backEmblemZ),
      );
      tracePoly(ctx, hallmarkPts);
      ctx.fillStyle = rgbaCss(spec.rimMid, 0.88);
      ctx.fill();
      ctx.strokeStyle = rgbaCss(spec.rimDark);
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
  }
}

interface Medal3DCanvasProps {
  medalId: MedalId;
  unlocked: boolean;
  rotY: number;
  rotX: number;
  className?: string;
}

export function Medal3DCanvas({
  medalId,
  unlocked,
  rotY,
  rotX,
  className = '',
}: Medal3DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width || 120;
      const h = rect.height || 120;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderMedalToCanvas(ctx, w, h, medalId, unlocked, rotY, rotX);
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [medalId, unlocked, rotY, rotX]);

  return <canvas ref={canvasRef} className={`block h-full w-full ${className}`} />;
}

interface MedalTileProps {
  medal: MedalInfo;
  index: number;
  onClick: () => void;
}

export function MedalTile({ medal, index, onClick }: MedalTileProps) {
  const meta = MEDAL_META_MAP[medal.id];
  const floatDuration = `${3100 + index * 280}ms`;

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`medal_tile_${medal.id}`}
      aria-label={`مدال ${meta.titleFa}`}
      className="tactile-press group flex w-full flex-col items-center justify-center rounded-2xl px-1 py-2 transition-colors hover:bg-[var(--casper-surface-muted)]/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--casper-accent)]"
    >
      <div
        className="w-[86%] aspect-square"
        style={
          medal.unlocked
            ? {
                animation: `casperMedalFloat ${floatDuration} ease-in-out infinite`,
              }
            : undefined
        }
      >
        <Medal3DCanvas
          medalId={medal.id}
          unlocked={medal.unlocked}
          rotY={-0.26}
          rotX={0.12}
        />
      </div>
      <span
        className={`mt-1.5 text-center text-[12px] font-medium truncate max-w-full ${
          medal.unlocked
            ? 'text-[var(--casper-ink)]'
            : 'text-[var(--casper-muted)]'
        }`}
      >
        {meta.titleFa}
      </span>
    </button>
  );
}

interface MedalInspectorSheetProps {
  medal: MedalInfo;
  onDismiss: () => void;
}

export function MedalInspectorSheet({
  medal,
  onDismiss,
}: MedalInspectorSheetProps) {
  const meta = MEDAL_META_MAP[medal.id];
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    rotY: -1.2,
    rotX: 0,
    velY: 0,
    velX: 0,
    down: false,
    timeSec: 0,
    lastX: 0,
    lastY: 0,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  useEffect(() => {
    const s = stateRef.current;
    s.rotY = -1.2;
    s.rotX = 0;
    s.velY = 0;
    s.velX = 0;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const tau = Math.PI * 2;
    let lastTime = 0;
    let rafId = 0;

    const frame = (now: number) => {
      if (lastTime === 0) lastTime = now;
      const dt = Math.max(0.001, Math.min(0.05, (now - lastTime) / 1000));
      lastTime = now;
      s.timeSec += dt;

      if (!s.down) {
        if (Math.abs(s.velY) > 0.65) {
          s.rotY += s.velY * dt;
          s.rotX = Math.max(-1.15, Math.min(1.15, s.rotX + s.velX * dt));
          s.velY *= Math.max(0.82, Math.min(0.99, 1 - 2.1 * dt));
          s.velX *= Math.max(0.82, Math.min(0.99, 1 - 2.8 * dt));
        } else {
          const restY =
            Math.round(s.rotY / tau) * tau + Math.sin(s.timeSec * 0.6) * 0.25;
          const restX = Math.sin(s.timeSec * 0.5) * 0.08;
          s.velY += ((restY - s.rotY) * 7 - s.velY * 2.4) * dt;
          s.velX += ((restX - s.rotX) * 7 - s.velX * 2.4) * dt;
          s.rotY += s.velY * dt;
          s.rotX = Math.max(-1.15, Math.min(1.15, s.rotX + s.velX * dt));
        }
      }

      const size = 236;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const px = Math.round(size * dpr);
      if (canvas.width !== px || canvas.height !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderMedalToCanvas(ctx, size, size, medal.id, medal.unlocked, s.rotY, s.rotX);

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [medal.id, medal.unlocked]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
      onClick={onDismiss}
      role="dialog"
      aria-modal="true"
      aria-label={`جزئیات مدال ${meta.titleFa}`}
    >
      <div
        className="animate-casper-enter w-full max-w-[460px] rounded-t-[28px] sm:rounded-[28px] border border-[var(--casper-hairline)] bg-[var(--casper-surface)] p-6 pb-7 text-[var(--casper-ink)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-[var(--casper-hairline)] sm:hidden" />

        <div className="flex items-center justify-between">
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-[12px] font-medium ${
              medal.unlocked
                ? 'border-[var(--casper-accent)]/55 bg-[var(--casper-accent-soft)] text-[var(--casper-accent-highlight)]'
                : 'border-[var(--casper-hairline)] bg-[var(--casper-surface-muted)] text-[var(--casper-muted)]'
            }`}
          >
            {medal.unlocked ? 'نشان فعال' : 'قفل'}
          </span>
          <span className="text-[12px] font-medium text-[var(--casper-muted)]">
            {meta.editionCode}
          </span>
        </div>

        <div className="my-2 flex justify-center">
          <canvas
            ref={canvasRef}
            width={236}
            height={236}
            className="h-[236px] w-[236px] touch-none cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const s = stateRef.current;
              s.down = true;
              s.velY = 0;
              s.velX = 0;
              s.lastX = e.clientX;
              s.lastY = e.clientY;
            }}
            onPointerMove={(e) => {
              const s = stateRef.current;
              if (!s.down) return;
              const dx = e.clientX - s.lastX;
              const dy = e.clientY - s.lastY;
              s.lastX = e.clientX;
              s.lastY = e.clientY;
              s.rotY += dx * 0.0135;
              s.rotX = Math.max(-1.15, Math.min(1.15, s.rotX - dy * 0.01));
              s.velY = s.velY * 0.55 + dx * 0.34;
              s.velX = s.velX * 0.55 - dy * 0.24;
            }}
            onPointerUp={() => {
              stateRef.current.down = false;
            }}
            onPointerCancel={() => {
              stateRef.current.down = false;
            }}
          />
        </div>

        <p className="text-center text-[12px] text-[var(--casper-muted)]/85">
          برای بررسی ۳۶۰ درجه مدال را بکشید
        </p>

        <h3 className="mt-3 text-center text-[22px] font-bold text-[var(--casper-ink)]">
          {meta.titleFa}
        </h3>
        <p className="mt-2 text-center text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
          {medal.unlocked ? meta.storyFa : `شرط دریافت: ${medal.hintFa}`}
        </p>

        <button
          type="button"
          onClick={onDismiss}
          data-testid="close_medal_sheet_button"
          className="tactile-press mt-5 flex h-[50px] w-full items-center justify-center rounded-full border border-[var(--casper-hairline)] bg-[var(--casper-surface-muted)] text-[14px] font-medium text-[var(--casper-ink)]"
        >
          بستن
        </button>
      </div>
    </div>
  );
}
