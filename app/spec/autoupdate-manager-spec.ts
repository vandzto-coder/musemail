import AutoUpdateManager from '../src/browser/autoupdate-manager';

describe('Muse Workbench update policy', function () {
  it('does not initialize, query, or install Mailspring updates', function () {
    const config = {
      set: jasmine.createSpy('config.set'),
      get: () => undefined,
      onDidChange: jasmine.createSpy('config.onDidChange'),
    } as any;
    const setup = spyOn(AutoUpdateManager.prototype, 'setupAutoUpdater');
    const previousMode = process.env.MUSE_WORKBENCH;
    process.env.MUSE_WORKBENCH = '1';

    try {
      const manager = new AutoUpdateManager('2.0.3', config, true);
      expect(manager.getState()).toEqual('disabled');
      expect(manager.feedURL).toBeUndefined();
      expect(config.onDidChange).not.toHaveBeenCalled();
      expect(setup).not.toHaveBeenCalled();
      expect(() => manager.check()).not.toThrow();
      expect(() => manager.install()).not.toThrow();
    } finally {
      if (previousMode === undefined) delete process.env.MUSE_WORKBENCH;
      else process.env.MUSE_WORKBENCH = previousMode;
    }
  });
});
