/** The version number inside a tag, title or file name, without a leading "v". */
export const versionIn = (s: string | null | undefined): string | null => /\d+(?:\.\d+)+/.exec(s ?? '')?.[0] ?? null

/** True when version text `a` is higher than `b`. Missing parts count as zero, so 2.1 equals 2.1.0.0. */
export function newer(a: string, b: string): boolean {
  const n = (s: string) => (/\d+(\.\d+)*/.exec(s)?.[0] ?? '').split('.').map(Number), x = n(a), y = n(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/** Version stamped into a Windows program: the VS_FIXEDFILEINFO block every versioned EXE carries. */
export function stampedVersion(b: Uint8Array): string | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 0; i + 16 <= b.length; i++) {
    if (b[i] !== 0xbd || b[i + 1] !== 0x04 || b[i + 2] !== 0xef || b[i + 3] !== 0xfe) continue
    const p = [v.getUint16(i + 10, true), v.getUint16(i + 8, true), v.getUint16(i + 14, true), v.getUint16(i + 12, true)]
    if (!p.some(Boolean)) return null
    return (p[3] ? p : p.slice(0, 3)).join('.')
  }
  return null
}
