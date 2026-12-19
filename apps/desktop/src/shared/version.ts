// Version comparison for the update check: "X.Y.Z" with an optional leading "v". A pre-release
// ("1.2.0-beta.1") counts as older than its release and is never offered over a release.

function parse(v: string): { nums: number[]; pre: string } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim())
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' } : null
}

/** true if `latest` is a newer release than `current`; false for anything unparsable */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b || a.pre) return false
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i]
  return !!b.pre // 1.2.0 over 1.2.0-beta.1
}
