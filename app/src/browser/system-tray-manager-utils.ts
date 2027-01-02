/**
 * Unsigned portable builds cannot reuse a Windows tray GUID from another install path.
 * Signed releases can use the stable GUID so Windows preserves the user's pinned state.
 */
export function shouldUseWindowsTrayGuid(
  platform: string,
  isPackaged: boolean,
  signedBuildSupportsStableGuid: boolean
) {
  return platform === 'win32' && isPackaged && signedBuildSupportsStableGuid;
}
