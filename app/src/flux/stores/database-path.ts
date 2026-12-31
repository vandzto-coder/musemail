import path from 'path';

/** The sync engine and the UI share edgehill.db in the app's config directory. */
export function databasePath(configDirPath: string, specMode = false) {
  return path.join(configDirPath, specMode ? 'edgehill.test.db' : 'edgehill.db');
}
