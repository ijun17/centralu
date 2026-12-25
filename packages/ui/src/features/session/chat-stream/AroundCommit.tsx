import { Component } from 'react'

type Props<Seen> = { before: () => Seen; after: (seen: Seen) => void }

export class AroundCommit<Seen> extends Component<Props<Seen>> {
  override getSnapshotBeforeUpdate(committed: Props<Seen>): Seen {
    return committed.before()
  }

  override componentDidUpdate(_props: Props<Seen>, _state: unknown, seen: Seen): void {
    this.props.after(seen)
  }

  override render(): null {
    return null
  }
}
