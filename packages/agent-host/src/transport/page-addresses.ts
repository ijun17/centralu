import { randomBytes } from 'node:crypto'

type Address<T> = { page: T; url: string }

export class PageAddresses<T> {
  private readonly given = new Map<string, Address<T>>()

  constructor(
    private readonly max: number,
    private readonly open: (page: T) => boolean = () => false,
  ) {}

  give(port: number, page: T): string {
    const key = randomBytes(32).toString('base64url')
    const url = `http://127.0.0.1:${port}/${key}/`
    this.given.set(key, { page, url })
    const others = [...this.given].filter(([, address]) => !this.open(address.page))
    for (const [oldest] of others.slice(0, -this.max)) this.given.delete(oldest)
    return url
  }

  giveOnce(port: number, page: T, same: (page: T) => boolean): string {
    const known = [...this.given].find(([, address]) => same(address.page))
    if (!known) return this.give(port, page)
    const [key, address] = known
    this.given.delete(key)
    this.given.set(key, address)
    return address.url
  }

  forget(gone: (page: T) => boolean): void {
    for (const [key, { page }] of this.given) if (gone(page)) this.given.delete(key)
  }

  at(key: string): Address<T> | undefined {
    return this.given.get(key)
  }
}
