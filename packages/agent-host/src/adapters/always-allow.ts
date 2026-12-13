import { matchesAllowRule } from '@cc/protocol'

export class AlwaysAllowRules {
  private readonly matchers = new Set<string>()

  add(matcher: string): void {
    this.matchers.add(matcher)
  }

  addAll(matchers: readonly string[]): void {
    for (const m of matchers) this.matchers.add(m)
  }

  allows(key: string): boolean {
    for (const m of this.matchers) if (matchesAllowRule(key, m)) return true
    return false
  }
}

export { alwaysAllowKey } from '@cc/protocol'
