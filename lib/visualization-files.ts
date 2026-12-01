import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";

export class StorageCapacityError extends Error {}

const reserveBytes = 64 * 1024 * 1024;
const filePattern = /^[a-f0-9-]{36}\.html$/;
const directory = (db: Database.Database) => db.name + ".visualizations";

function flushDirectory(dir: string) {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// The database write lock guards both publishing and reclaiming files. Recovery
// also handles a process exit between writing a file and committing its pointer.
function removeUnused(db: Database.Database, names: Iterable<string>) {
  const referenced = db.prepare(
    "SELECT 1 FROM items WHERE visualization_file = ?",
  );
  for (const name of names) {
    if (!filePattern.test(name) || referenced.get(name)) continue;
    try {
      fs.rmSync(path.join(directory(db), name), { force: true });
    } catch {
      console.warn("Could not remove unused visualization", name);
    }
  }
}

export function recoverVisualizationFiles(db: Database.Database) {
  try {
    db.transaction(() => {
      const dir = directory(db);
      if (fs.existsSync(dir)) removeUnused(db, fs.readdirSync(dir));
    }).immediate();
  } catch {
    console.warn("Could not reclaim unused visualizations on startup");
  }
}

export function withVisualizationWrites<T>(
  db: Database.Database,
  operation: (
    save: (id: number, html: string) => boolean,
    reclaimAfterWrite: (name: string) => void,
  ) => T,
): T {
  const candidates = new Set<string>();
  function save(id: number, html: string) {
    const row = db
      .prepare("SELECT visualization_file FROM items WHERE id = ?")
      .get(id) as { visualization_file: string | null } | undefined;
    if (!row) return false;
    const dir = directory(db);
    if (fs.mkdirSync(dir, { recursive: true, mode: 0o700 }))
      flushDirectory(path.dirname(dir));
    const { bavail, bsize } = fs.statfsSync(dir);
    if (bavail * bsize < reserveBytes + Buffer.byteLength(html))
      throw new StorageCapacityError("Insufficient space for visualization");
    const name = randomUUID() + ".html";
    candidates.add(name);
    fs.writeFileSync(path.join(dir, name), html, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    flushDirectory(dir);
    db.prepare(
      "UPDATE items SET visualization_file = ?, visualization_requested = 0 WHERE id = ?",
    ).run(name, id);
    if (row.visualization_file) candidates.add(row.visualization_file);
    return true;
  }
  try {
    return db
      .transaction(() => operation(save, (name) => candidates.add(name)))
      .immediate();
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOSPC", "EDQUOT", "SQLITE_FULL"].includes(String(error.code))
    )
      throw new StorageCapacityError("Insufficient space for visualization");
    throw error;
  } finally {
    if (candidates.size) {
      try {
        db.transaction(() => removeUnused(db, candidates)).immediate();
      } catch {
        // The write outcome is final. Startup retries reclamation under the same lock.
        console.warn("Visualization file cleanup deferred until restart");
      }
    }
  }
}

export function readVisualizationFile(db: Database.Database, id: number) {
  // Hold the same lock as cleanup until the selected bytes have been read.
  return db
    .transaction(() => {
      const row = db
        .prepare("SELECT visualization_file FROM items WHERE id = ?")
        .get(id) as { visualization_file: string | null } | undefined;
      if (!row?.visualization_file) return null;
      if (!filePattern.test(row.visualization_file))
        throw new Error("Invalid stored visualization name");
      return fs.readFileSync(
        path.join(directory(db), row.visualization_file),
        "utf8",
      );
    })
    .immediate();
}
