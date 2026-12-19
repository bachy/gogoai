// Références de position dans le texte du chat : « V2 », « V2a.3 », « coup 95 ».
export interface RefHit { index: number; length: number; ref: string }

const RE = /\bcoup (\d{1,3})\b|\b(V\d+(?:[a-z]+\d+)*[a-z]*)(?:\.(\d+))?(?![\p{L}\p{N}])/gu;

export function findRefs(text: string): RefHit[] {
  return [...text.matchAll(RE)].map((m) => ({
    index: m.index, length: m[0].length,
    ref: m[1] ?? (m[3] === undefined ? m[2] : `${m[2]}.${m[3]}`),
  }));
}
