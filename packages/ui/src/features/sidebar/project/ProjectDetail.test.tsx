import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProjectInfo } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { PlatformProvider } from '../../../app/PlatformProvider.jsx'
import { ProjectDetail } from './ProjectDetail.jsx'
import { TabBody } from '../../evidence/TabBody.jsx'

const project = (over: object) => ProjectInfo.parse({ id: 'p1', path: '/tmp/p1', name: 'p1', trusted: true, ...over })
const NOT_A_REPOSITORY = 'Not a git repository'

describe('a project whose git state has not been read yet (#3188)', () => {
  it('is not called a folder without git, on its card or in the panel, until git has said so', () => {
    const [unread, plain] = [project({ gitUnread: true }), project({})]
    expect(renderToStaticMarkup(<ProjectDetail project={unread} />)).not.toContain(NOT_A_REPOSITORY)
    expect(renderToStaticMarkup(<ProjectDetail project={plain} />)).toContain(NOT_A_REPOSITORY)
    expect(renderToStaticMarkup(<TabBody tab="git" projectId="p1" project={unread} />)).toContain('evidence-git-loading')
  })

  it('is not called a folder without git before trust: its card and both tabs say what trusting shows', () => {
    const [untrusted, platform] = [project({ trusted: false }), new MockPlatform()]
    const drawn = [<ProjectDetail project={untrusted} />, <TabBody tab="git" projectId="p1" project={untrusted} />, <TabBody tab="history" projectId="p1" project={untrusted} />].map((x) => renderToStaticMarkup(<PlatformProvider platform={platform}>{x}</PlatformProvider>))
    expect(drawn.map((html) => /Trust this project to see its [a-z ]+/.exec(html)?.[0])).toEqual([
      'Trust this project to see its branch and changes',
      'Trust this project to see its changes',
      'Trust this project to see its history',
    ])
    expect(drawn.join()).not.toContain(NOT_A_REPOSITORY)
  })

  it('that could not be read is not shown as one without changes', () => {
    const unknown = renderToStaticMarkup(<ProjectDetail project={project({ git: { branch: '', changedFiles: 0, isRepo: true, unknown: true } })} />)
    expect(unknown).toContain('Could not read the branch and changes')
    expect(unknown).not.toContain('No uncommitted changes')
  })
})
