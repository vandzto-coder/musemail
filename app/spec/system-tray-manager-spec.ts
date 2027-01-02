import { shouldUseWindowsTrayGuid } from '../src/browser/system-tray-manager-utils';

describe('Windows tray identity', function () {
  it('uses the stable GUID for signed packaged Windows releases', function () {
    expect(shouldUseWindowsTrayGuid('win32', true, true)).toBe(true);
  });

  it('omits the GUID for unsigned portable Windows builds', function () {
    expect(shouldUseWindowsTrayGuid('win32', true, false)).toBe(false);
  });

  it('omits the GUID outside packaged Windows builds', function () {
    expect(shouldUseWindowsTrayGuid('win32', false, true)).toBe(false);
    expect(shouldUseWindowsTrayGuid('darwin', true, true)).toBe(false);
  });
});
