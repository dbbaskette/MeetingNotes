import fs from 'node:fs';
import path from 'node:path';
import { deriveStemPaths } from '../lib/stem-paths.js';
import { meetingFolderPath } from './meeting-folder.js';
import type { MeetingsRepo } from './meetings-repo.js';

type Part = 'audio' | 'voice' | 'system' | 'folder';
interface TrashRequest {
  libraryRoot: string;
  meetingId: string;
  audioPath: string;
  slug: string;
  splitInto?: string[];
}

export interface TrashManifest {
  meetingId: string;
  originalAudioPath: string;
  originalStems: { voice?: string; system?: string };
  originalMeetingFolder: string;
  trashedAt: string;
  splitInto?: string[];
  /** Older releases wrote the manifest after moving files and omitted this list. */
  parts?: Part[];
  restoring?: boolean;
}

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function trashDirForMeeting(libraryRoot: string, meetingId: string): string {
  if (!meetingId || path.basename(meetingId) !== meetingId || meetingId === '.' || meetingId === '..') {
    throw new Error('Invalid meeting ID.');
  }
  return path.join(libraryRoot, '.trash', meetingId);
}

function stat(file: string) {
  // A dangling symlink also occupies a restore destination.
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function paths(dir: string, manifest: TrashManifest) {
  const originals = {
    audio: manifest.originalAudioPath,
    ...deriveStemPaths(manifest.originalAudioPath),
    folder: manifest.originalMeetingFolder,
  };
  return (Object.keys(originals) as Part[]).map(part => ({
    part, original: originals[part],
    trashed: path.join(dir, part === 'folder' ? 'meeting-folder' : path.basename(originals[part])),
  }));
}

function requireFree(file: string): void {
  if (stat(file)) throw new Error(`“${file}” already exists. Move or rename it and try again.`);
}

function move(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  requireFree(to);
  if (fs.lstatSync(from).isDirectory()) {
    // Both folders are under the library. Never merge two directory trees.
    fs.renameSync(from, to);
    return;
  }
  // link + unlink, unlike rename, cannot replace a file created after preflight.
  try { fs.linkSync(from, to); }
  catch (error) {
    if (!['EXDEV', 'ENOTSUP', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    if (fs.lstatSync(from).isSymbolicLink()) throw error;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
  try { fs.unlinkSync(from); }
  catch (error) { fs.unlinkSync(to); throw error; }
}

function writeManifest(dir: string, manifest: TrashManifest): void {
  const temp = path.join(dir, 'manifest.tmp');
  try {
    fs.writeFileSync(temp, JSON.stringify(manifest), { flag: 'wx', flush: true });
    fs.renameSync(temp, path.join(dir, 'manifest.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function readTrashManifest(libraryRoot: string, meetingId: string): TrashManifest | null {
  const file = path.join(trashDirForMeeting(libraryRoot, meetingId), 'manifest.json');
  if (!stat(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as TrashManifest;
}

function finish(dir: string): void {
  // Only remove the journal and an empty directory. Unexpected files stay put.
  try {
    fs.unlinkSync(path.join(dir, 'manifest.json'));
    fs.rmdirSync(dir);
  } catch { /* the database has already committed */ }
}

type Transfer = { original: string; trashed: string };

/** Keep the journal when a rollback itself fails. Startup can reconcile the
 *  remaining paths against SQLite without guessing which operation committed. */
function transfer(files: Transfer[], restoring: boolean, commit: () => void, rolledBack: () => void): void {
  const moved: Transfer[] = [];
  const send = (file: Transfer, back: boolean) => back
    ? move(file.trashed, file.original) : move(file.original, file.trashed);
  try {
    for (const file of files) {
      send(file, restoring);
      moved.push(file);
    }
    commit();
  } catch (error) {
    try {
      for (const file of moved.reverse()) send(file, !restoring);
      rolledBack();
    } catch (rollbackError) {
      throw new Error(`Could not finish recovering the meeting. Restart MeetingNotes to retry. ${String(error)}`, { cause: rollbackError });
    }
    throw error;
  }
}

/** Persist the complete plan before the first move. SQLite commits last. */
export function moveToTrash(params: TrashRequest, meetings?: Pick<MeetingsRepo, 'softDelete'>): TrashManifest {
  const { libraryRoot, meetingId, audioPath, slug, splitInto } = params;
  const dir = trashDirForMeeting(libraryRoot, meetingId);
  const manifest: TrashManifest = {
    meetingId, originalAudioPath: audioPath, originalStems: {},
    originalMeetingFolder: meetingFolderPath(libraryRoot, slug),
    trashedAt: new Date().toISOString(), ...(splitInto ? { splitInto } : {}),
  };
  const files = paths(dir, manifest).filter(file => stat(file.original));
  manifest.parts = files.map(file => file.part);
  for (const file of files) {
    if (file.part === 'voice' || file.part === 'system') manifest.originalStems[file.part] = file.original;
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (stat(dir)) throw new Error('This meeting has an unfinished deletion. Restart MeetingNotes to retry recovery.');
  fs.mkdirSync(dir);
  try { writeManifest(dir, manifest); }
  catch (error) {
    fs.rmdirSync(dir);
    throw error;
  }
  transfer(files, false, () => meetings?.softDelete(meetingId), () => finish(dir));
  return manifest;
}

export function trashMeeting(params: TrashRequest, meetings: Pick<MeetingsRepo, 'softDelete'>): TrashManifest {
  return moveToTrash(params, meetings);
}

type RestoreRepo = Pick<MeetingsRepo, 'findById' | 'restore'>;

/** For an interrupted delete the row is still live. For an interrupted
 *  restore the durable restoring flag instructs us to finish the restore. */
export function restoreFromTrash(libraryRoot: string, meetingId: string, meetings?: RestoreRepo): boolean {
  const dir = trashDirForMeeting(libraryRoot, meetingId);
  const manifest = readTrashManifest(libraryRoot, meetingId);
  if (!manifest) return false;
  const row = meetings?.findById(meetingId);
  if (manifest.meetingId !== meetingId || (meetings && (!row || row.audioPath !== manifest.originalAudioPath
    || meetingFolderPath(libraryRoot, row.slug) !== manifest.originalMeetingFolder))) {
    throw new Error('The saved paths do not match this meeting. Its files were left in Recently deleted.');
  }
  const resuming = !!manifest.restoring || !!(row && !row.deletedAt);
  const entries = paths(dir, manifest);
  const files = entries.filter(file => manifest.parts?.includes(file.part) ?? !!stat(file.trashed));
  if (manifest.parts && files.length !== manifest.parts.length) throw new Error('The saved list of meeting files is invalid.');
  // A missing recording at deletion time must never silently adopt a new recording at the same path.
  if (!resuming && manifest.parts) {
    for (const file of entries) if (!manifest.parts.includes(file.part)) requireFree(file.original);
  }
  const remaining: Transfer[] = [];
  // Check every destination before moving anything, including the last folder.
  for (const file of files) {
    const source = stat(file.trashed);
    const destination = stat(file.original);
    if (resuming && destination) {
      if (!source) continue;
      if (source.dev === destination.dev && source.ino === destination.ino) {
        // The process stopped between link and unlink.
        fs.unlinkSync(file.trashed);
        continue;
      }
    }
    requireFree(file.original);
    if (!source) throw new Error(`“${file.trashed}” is missing. Check Recently deleted and try again.`);
    remaining.push(file);
  }
  if (!resuming) writeManifest(dir, { ...manifest, parts: files.map(file => file.part), restoring: true });
  transfer(remaining, true, () => {
    if (row?.deletedAt) meetings?.restore(meetingId);
  }, () => {
    if (!resuming) writeManifest(dir, manifest);
  });
  finish(dir);
  return true;
}

export function recoverInterruptedTrash(libraryRoot: string, meetings: RestoreRepo,
  logger: { warn(message: string, data: Record<string, unknown>): void }): void {
  const root = path.join(libraryRoot, '.trash');
  if (!stat(root)) return;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    try {
      const row = meetings.findById(id);
      if (!row) continue;
      const dir = trashDirForMeeting(libraryRoot, id);
      const manifest = readTrashManifest(libraryRoot, id);
      // A crash during journal replacement leaves the previous complete plan
      // authoritative. No data moves until manifest.json is published.
      if (manifest || (!row.deletedAt && fs.readdirSync(dir).every(name => name === 'manifest.tmp'))) {
        fs.rmSync(path.join(dir, 'manifest.tmp'), { force: true });
        if (!manifest) fs.rmdirSync(dir);
      }
      if (!manifest?.parts || (row.deletedAt && !manifest.restoring)) continue;
      restoreFromTrash(libraryRoot, id, meetings);
    } catch (error) {
      logger.warn('trash:recovery-failed', { meetingId: id, error: String(error) });
    }
  }
}

/** Leave incomplete restores and failed purges recoverable. */
export function purgeTrashDir(libraryRoot: string, meetingId: string): boolean {
  try {
    const dir = trashDirForMeeting(libraryRoot, meetingId);
    const manifest = readTrashManifest(libraryRoot, meetingId);
    if (manifest?.restoring || (manifest && manifest.meetingId !== meetingId)) return false;
    if (!manifest && stat(dir) && fs.readdirSync(dir).length > 0) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch { return false; }
}
