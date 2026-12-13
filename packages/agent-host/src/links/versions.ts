import { isNewerVersion, isSupportedVersion, releaseOf, type MachineSide, type MachineVersions } from '@cc/protocol'

export function compareVersions(hub: MachineSide, remote: MachineSide, accepted: boolean): MachineVersions {
  const hubRelease = releaseOf(hub.version)
  const remoteRelease = releaseOf(remote.version)
  const sameChannel = channel(hubRelease) === channel(remoteRelease)
  const dev = hub.dev || remote.dev
  let older: 'hub' | 'remote' | null = null
  if (!dev && sameChannel && hubRelease !== remoteRelease) {
    older = isNewerVersion(hubRelease, remoteRelease) ? 'remote' : isNewerVersion(remoteRelease, hubRelease) ? 'hub' : null
  }
  const compatible = hub.protocolVersion === remote.protocolVersion && !(older === 'remote' && !isSupportedVersion(remote.version))
  return { hub, remote, older, compatible, sameChannel, accepted: compatible && accepted }
}

export function mayConnect(v: MachineVersions): boolean {
  return v.compatible
}

export function acceptanceKey(hub: MachineSide, remote: MachineSide): string {
  return `${hub.version}|${remote.version}`
}

function channel(version: string): string {
  const dash = version.indexOf('-')
  if (dash === -1) return 'stable'
  return version.slice(dash + 1).split('.')[0] ?? 'stable'
}
