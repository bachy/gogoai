// Qualité d'un coup d'après les points perdus. Seuils de la bibliothèque goban d'Online-Go.com (Apache 2.0).
/** 1 excellent · 2 très bon · 3 bon · 4 imprécision · 5 erreur · 6 gaffe */
export type Quality = 1 | 2 | 3 | 4 | 5 | 6;
const LIMITS = [0.2, 0.6, 1.2, 4, 10];
export const QUALITY_NAMES = ['', 'excellent', 'très bon', 'bon', 'imprécision', 'erreur', 'gaffe'];

export function quality(loss: number): Quality {
  const i = LIMITS.findIndex((l) => loss < l);
  return (i < 0 ? 6 : i + 1) as Quality;
}

/** « −6.1 », « −12 », « 0 ». */
export function fmtLoss(loss: number): string {
  if (loss < 0.05) return '0';
  return '−' + (loss >= 9.95 ? Math.round(loss) : loss.toFixed(1).replace(/\.0$/, ''));
}
