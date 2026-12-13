export class Gate<T> {
  private send: ((value: T) => void) | null = null

  open(send: (value: T) => void): void {
    this.send = send
  }

  readonly push = (value: T): void => {
    this.send?.(value)
  }
}
