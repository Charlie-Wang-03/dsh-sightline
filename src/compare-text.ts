/** Canonical UTF-16 code-unit order, independent of the host locale. */
export function compareText(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}
