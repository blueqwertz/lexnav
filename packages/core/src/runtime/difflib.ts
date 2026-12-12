// Python's difflib.SequenceMatcher (isjunk=None, autojunk=False) – the same matching blocks and
// opcodes, so the comparison view marks exactly what the Python core marked.

export type Opcode = [tag: 'replace' | 'delete' | 'insert' | 'equal', i1: number, i2: number, j1: number, j2: number]
export type MatchBlock = [a: number, b: number, size: number]

export class SequenceMatcher<T extends string> {
  private readonly a: T[]
  private readonly b: T[]
  private b2j = new Map<T, number[]>()

  constructor(a: T[], b: T[]) {
    this.a = a
    this.b = b
    b.forEach((x, j) => {
      const l = this.b2j.get(x)
      if (l) l.push(j)
      else this.b2j.set(x, [j])
    })
  }

  findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): MatchBlock {
    const { a, b, b2j } = this
    let besti = alo
    let bestj = blo
    let bestsize = 0
    let j2len = new Map<number, number>()
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>()
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue
        if (j >= bhi) break
        const k = (j2len.get(j - 1) ?? 0) + 1
        newj2len.set(j, k)
        if (k > bestsize) {
          besti = i - k + 1
          bestj = j - k + 1
          bestsize = k
        }
      }
      j2len = newj2len
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--
      bestj--
      bestsize++
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++
    return [besti, bestj, bestsize]
  }

  getMatchingBlocks(): MatchBlock[] {
    const la = this.a.length
    const lb = this.b.length
    const queue: [number, number, number, number][] = [[0, la, 0, lb]]
    const blocks: MatchBlock[] = []
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop()!
      const x = this.findLongestMatch(alo, ahi, blo, bhi)
      const [i, j, k] = x
      if (k) {
        blocks.push(x)
        if (alo < i && blo < j) queue.push([alo, i, blo, j])
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi])
      }
    }
    blocks.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2])
    let i1 = 0
    let j1 = 0
    let k1 = 0
    const out: MatchBlock[] = []
    for (const [i2, j2, k2] of blocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2
      else {
        if (k1) out.push([i1, j1, k1])
        i1 = i2
        j1 = j2
        k1 = k2
      }
    }
    if (k1) out.push([i1, j1, k1])
    out.push([la, lb, 0])
    return out
  }

  getOpcodes(): Opcode[] {
    let i = 0
    let j = 0
    const answer: Opcode[] = []
    for (const [ai, bj, size] of this.getMatchingBlocks()) {
      let tag: Opcode[0] | '' = ''
      if (i < ai && j < bj) tag = 'replace'
      else if (i < ai) tag = 'delete'
      else if (j < bj) tag = 'insert'
      if (tag) answer.push([tag, i, ai, j, bj])
      i = ai + size
      j = bj + size
      if (size) answer.push(['equal', ai, i, bj, j])
    }
    return answer
  }
}
