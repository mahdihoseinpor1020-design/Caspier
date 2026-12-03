export type Point2D = readonly [number, number];

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Point2DObj {
  x: number;
  y: number;
}

/**
 * Exact normalized 2-piece polygon geometry traced from the Casper emblem.
 * Coordinate space: x right-positive [-0.95..0.95], y up-positive [-0.66..0.66].
 */
export const TOP_ARCH: readonly Point2D[] = [
  [-0.939, -0.005],
  [-0.908, 0.037],
  [-0.876, 0.079],
  [-0.834, 0.121],
  [-0.792, 0.164],
  [-0.749, 0.206],
  [-0.718, 0.248],
  [-0.676, 0.29],
  [-0.633, 0.333],
  [-0.581, 0.375],
  [-0.538, 0.417],
  [-0.486, 0.459],
  [-0.433, 0.501],
  [-0.359, 0.544],
  [-0.285, 0.586],
  [-0.169, 0.628],
  [0.053, 0.66],
  [0.243, 0.639],
  [0.359, 0.596],
  [0.443, 0.554],
  [0.517, 0.512],
  [0.57, 0.47],
  [0.623, 0.428],
  [0.665, 0.385],
  [0.707, 0.343],
  [0.749, 0.301],
  [0.686, 0.269],
  [-0.127, 0.248],
  [-0.222, 0.206],
  [-0.285, 0.164],
  [-0.327, 0.121],
  [-0.359, 0.079],
  [-0.38, 0.037],
  [-0.401, -0.005],
];

export const BOTTOM_BOWL: readonly Point2D[] = [
  [-0.918, -0.132],
  [0.929, -0.132],
  [0.897, -0.164],
  [0.855, -0.206],
  [0.813, -0.248],
  [0.771, -0.29],
  [0.728, -0.333],
  [0.676, -0.375],
  [0.623, -0.417],
  [0.57, -0.459],
  [0.507, -0.501],
  [0.443, -0.544],
  [0.348, -0.586],
  [0.211, -0.628],
  [-0.021, -0.649],
  [-0.243, -0.607],
  [-0.348, -0.565],
  [-0.433, -0.523],
  [-0.496, -0.48],
  [-0.549, -0.438],
  [-0.612, -0.396],
  [-0.654, -0.354],
  [-0.707, -0.311],
  [-0.76, -0.269],
  [-0.802, -0.227],
  [-0.855, -0.185],
  [-0.897, -0.143],
];

export function rotate3D(p: Vec3, ry: number, rx: number): Vec3 {
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cp = Math.cos(rx);
  const sp = Math.sin(rx);
  const x1 = cy * p.x + sy * p.z;
  const z1 = -sy * p.x + cy * p.z;
  const y2 = cp * p.y - sp * z1;
  const z2 = sp * p.y + cp * z1;
  return { x: x1, y: y2, z: z2 };
}

export function project3D(
  p: Vec3,
  center: Point2DObj,
  scale: number,
  depthFactor = 0.22,
): Point2DObj {
  const perspective = 1 / Math.max(0.45, 1 - p.z * depthFactor);
  return {
    x: center.x + p.x * scale * perspective,
    y: center.y - p.y * scale * perspective,
  };
}

export function signedArea2D(poly: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    area += x1 * y2 - x2 * y1;
  }
  return area * 0.5;
}

export function normalizedEdgeNormal3D(
  a: Vec3,
  b: Vec3,
  isCcw: boolean,
): Vec3 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.max(1e-5, Math.hypot(dx, dy));
  return isCcw
    ? { x: dy / len, y: -dx / len, z: 0 }
    : { x: -dy / len, y: dx / len, z: 0 };
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export function lerpRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const u = Math.max(0, Math.min(1, t));
  const aa = a.a ?? 1;
  const ba = b.a ?? 1;
  return {
    r: a.r + (b.r - a.r) * u,
    g: a.g + (b.g - a.g) * u,
    b: a.b + (b.b - a.b) * u,
    a: aa + (ba - aa) * u,
  };
}

export function rgbaCss(c: RgbColor, alphaOverride?: number): string {
  const a = alphaOverride !== undefined ? alphaOverride : (c.a ?? 1);
  return `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${a.toFixed(3)})`;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  const num = Number.parseInt(full, 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255,
    a: 1,
  };
}

export function readIsDarkTheme(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}
