import { Component } from 'react'

type Props = { before: () => void; after: () => void }

export class AroundCommit extends Component<Props> {
  override getSnapshotBeforeUpdate(committed: Props): null {
    committed.before()
    return null
  }

  override componentDidUpdate(): void {
    this.props.after()
  }

  override render(): null {
    return null
  }
}
