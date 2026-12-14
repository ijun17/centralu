export class HeldKeys {
  private readonly holds = new Map<string, number>()

  hold(key: string): void {
    this.holds.set(key, (this.holds.get(key) ?? 0) + 1)
  }

  letGo(key: string): boolean {
    const left = (this.holds.get(key) ?? 1) - 1
    if (left > 0) this.holds.set(key, left)
    else this.holds.delete(key)
    return left === 0
  }

  has(key: string): boolean {
    return this.holds.has(key)
  }
}
