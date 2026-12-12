import fs from 'node:fs';
import path from 'node:path';

/** The formats the library watcher catalogs. Importing anything else would
 *  report success for a file that never becomes a meeting. */
export const IMPORTABLE_AUDIO_EXTENSIONS = ['.m4a', '.mp3'] as const;

export interface ImportResult { imported: number; skipped: { path: string; reason: string }[] }

/** Copy dropped audio files into `destDir` (a folder the watcher catalogs).
 *  Copies run off the main thread's event loop so a large file cannot freeze
 *  the window. An existing name is never overwritten. */
export async function importAudioFiles(paths: readonly string[], destDir: string, now: () => Date = () => new Date()): Promise<ImportResult> {
  await fs.promises.mkdir(destDir, { recursive: true });
  const result: ImportResult = { imported: 0, skipped: [] };
  for (const src of paths) {
    try {
      const ext = path.extname(src).toLowerCase();
      if (!(IMPORTABLE_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
        result.skipped.push({ path: src, reason: `unsupported format ${ext || '(none)'}` });
        continue;
      }
      const stat = await fs.promises.stat(src).catch(() => null);
      if (!stat?.isFile()) { result.skipped.push({ path: src, reason: 'not a file' }); continue; }
      const base = path.basename(src);
      const stamp = now().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const stem = path.parse(base).name;
      let name = base;
      for (let attempt = 1; ; attempt++) {
        try {
          await fs.promises.copyFile(src, path.join(destDir, name), fs.constants.COPYFILE_EXCL);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const suffix = attempt === 1 ? '' : '-' + attempt;
          name = stem + '-' + stamp + suffix + ext;
        }
      }
      result.imported += 1;
    } catch (error) {
      result.skipped.push({ path: src, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
