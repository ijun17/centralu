

export class MockClock {
  private idc = 0
  now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  next(): number {
    return ++this.idc
  }

  get id(): number {
    return this.idc
  }
}
