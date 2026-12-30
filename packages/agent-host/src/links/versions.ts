import { isNewerVersion, releaseOf, saysNoRelease, versionHold, type MachineSide, type MachineVersions } from '@cc/protocol'

export function compareVersions(hub: MachineSide, remote: MachineSide, accepted: boolean): MachineVersions {
  const hubRelease = releaseOf(hub.version)
  const remoteRelease = releaseOf(remote.version)
  const fromSource = [hub, remote].some((side) => side.dev || saysNoRelease(side.version))
  const older = fromSource ? null : isNewerVersion(hubRelease, remoteRelease) ? 'remote' : isNewerVersion(remoteRelease, hubRelease) ? 'hub' : null
  const compatible = versionHold({ hub, remote }) === null
  return { hub, remote, older, compatible, accepted: compatible && accepted }
}

export function acceptanceKey(hub: MachineSide, remote: MachineSide): string {
  return `${hub.version}|${remote.version}`
}
