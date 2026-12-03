import { useEffect, useRef, type ReactNode } from 'react';
import { readIsDarkTheme } from './casperLogoGeometry';

interface CosmicBackgroundProps {
  burstSignal: number;
  children: ReactNode;
}

export function CosmicBackground({
  burstSignal,
  children,
}: CosmicBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rippleStartRef = useRef<number | null>(null);

  useEffect(() => {
    if (burstSignal > 0) {
      rippleStartRef.current = performance.now();
    }
  }, [burstSignal]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduceMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let rafId = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = (now: number) => {
      resize();
      const w = window.innerWidth;
      const h = window.innerHeight;
      const minDim = Math.min(w, h);
      const isDark = readIsDarkTheme();

      ctx.clearRect(0, 0, w, h);

      const drift = reduceMotion
        ? 0
        : Math.sin((now / 12000) * Math.PI * 2) * 0.05;
      const breathe = reduceMotion
        ? 0.9
        : 0.9 + Math.sin((now / 7500) * Math.PI * 2) * 0.1;

      const primaryAlpha = isDark ? 0.11 : 0.075;
      const secondaryAlpha = isDark ? 0.045 : 0.035;
      const accentRgb = isDark ? '41, 151, 255' : '0, 113, 227';
      const hiRgb = isDark ? '100, 181, 255' : '0, 91, 191';
      const okRgb = isDark ? '48, 209, 88' : '36, 138, 61';

      const heroX = w * (0.5 + drift);
      const heroY = h * 0.18;
      const heroR = minDim * 0.85;
      const heroGrad = ctx.createRadialGradient(heroX, heroY, 0, heroX, heroY, heroR);
      heroGrad.addColorStop(0, `rgba(${accentRgb}, ${(primaryAlpha * breathe).toFixed(4)})`);
      heroGrad.addColorStop(0.5, `rgba(${hiRgb}, ${(primaryAlpha * 0.35 * breathe).toFixed(4)})`);
      heroGrad.addColorStop(1, `rgba(${accentRgb}, 0)`);
      ctx.fillStyle = heroGrad;
      ctx.beginPath();
      ctx.arc(heroX, heroY, heroR, 0, Math.PI * 2);
      ctx.fill();

      const lowerX = w * (0.35 - drift * 0.7);
      const lowerY = h * 0.82;
      const lowerR = minDim * 0.68;
      const lowerGrad = ctx.createRadialGradient(lowerX, lowerY, 0, lowerX, lowerY, lowerR);
      lowerGrad.addColorStop(0, `rgba(${okRgb}, ${secondaryAlpha})`);
      lowerGrad.addColorStop(1, `rgba(${okRgb}, 0)`);
      ctx.fillStyle = lowerGrad;
      ctx.beginPath();
      ctx.arc(lowerX, lowerY, lowerR, 0, Math.PI * 2);
      ctx.fill();

      const rippleStart = rippleStartRef.current;
      if (rippleStart !== null) {
        const t = (now - rippleStart) / 680;
        if (t >= 1) {
          rippleStartRef.current = null;
        } else if (t > 0) {
          const ease = 1 - (1 - t) * (1 - t);
          ctx.strokeStyle = `rgba(${accentRgb}, ${((1 - ease) * 0.28).toFixed(3)})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(w * 0.5, h * 0.22, minDim * (0.14 + 0.36 * ease), 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (!reduceMotion || rippleStartRef.current !== null) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    rafId = requestAnimationFrame(drawFrame);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [burstSignal]);

  return (
    <div className="relative min-h-dvh w-full bg-[var(--casper-canvas)] text-[var(--casper-ink)] overflow-x-hidden">
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full"
      />
      <div className="relative z-10 min-h-dvh w-full">{children}</div>
    </div>
  );
}
