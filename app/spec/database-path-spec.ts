import path from 'path';
import { databasePath } from '../src/flux/stores/database-path';

describe('databasePath', () => {
  it('uses the same database path as mailsync inside the Muse Workbench profile', () => {
    const configDir = path.join('test-profile', 'Muse Workbench');
    expect(databasePath(configDir)).toEqual(path.join(configDir, 'edgehill.db'));
  });

  it('keeps the spec database in its isolated profile root', () => {
    const configDir = path.join('test-profile', 'Muse Workbench-spec');
    expect(databasePath(configDir, true)).toEqual(path.join(configDir, 'edgehill.test.db'));
  });
});
