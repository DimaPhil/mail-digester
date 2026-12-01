import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-visualizations-"));
  dbPath = path.join(dir, "synthetic.sqlite");
  vi.stubEnv("MAIL_DIGESTER_DB_PATH", dbPath);
  vi.resetModules();
});
afterEach(() => {
  globalThis.__mailDigesterDb?.sqlite.close();
  delete globalThis.__mailDigesterDb;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

const firstPage = "<!doctype html><html><body>First edition</body></html>";
const secondPage = "<!doctype html><html><body>Second edition</body></html>";
const story = {
  id: "one",
  title: "A story",
  visualization: { html: firstPage },
};
const issue = {
  source: { id: "tldr", label: "TLDR" },
  message: {
    id: "edition",
    subject: "Edition",
    receivedAt: "2026-11-30T08:00:00Z",
  },
  items: [story],
};
const files = () =>
  fs.existsSync(dbPath + ".visualizations")
    ? fs.readdirSync(dbPath + ".visualizations").sort()
    : [];

it("preserves the replacement and reader request across ingest replays and restarts", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { setVisualization, setVisualizationRequested } =
    await import("@/lib/visualization");
  const payload = ingestSchema.parse(issue);
  const created = ingest(payload).items[0];
  const id = created.internalId;
  const url = "/visualizations/" + id;
  expect(created.visualizationUrl).toBe(url);
  expect(files()).toHaveLength(1);
  setVisualizationRequested(id, true);
  expect(setVisualization(id, secondPage)).toMatchObject({
    visualizationRequested: false,
    visualizationUrl: url,
  });
  const afterPut = files();
  expect(afterPut).toHaveLength(1);
  setVisualizationRequested(id, true);
  expect(ingest(payload).items[0]).toEqual({ ...created, created: false });
  expect(files()).toEqual(afterPut);
  expect(
    fs.readFileSync(path.join(dbPath + ".visualizations", afterPut[0]), "utf8"),
  ).toBe(secondPage);
  globalThis.__mailDigesterDb?.sqlite.close();
  delete globalThis.__mailDigesterDb;
  const { getInboxPayload } = await import("@/lib/inbox/service");
  expect((await getInboxPayload()).emails[0].items[0]).toMatchObject({
    id,
    visualizationRequested: true,
    visualizationUrl: url,
  });
});

it("rolls back files and rows when a later article in the same submission conflicts", async () => {
  const { ingest, ingestSchema, IngestConflict } =
    await import("@/lib/api/ingest");
  ingest(ingestSchema.parse(issue));
  const before = files();
  expect(() =>
    ingest(
      ingestSchema.parse({
        ...issue,
        items: [
          { ...story, id: "two", visualization: { html: secondPage } },
          { ...story, title: "Changed title" },
        ],
      }),
    ),
  ).toThrow(IngestConflict);
  expect(files()).toEqual(before);
  const { getInboxPayload } = await import("@/lib/inbox/service");
  expect((await getInboxPayload()).emails[0].items).toHaveLength(1);
});

it("keeps the prior page and request when SQLite rejects a replacement", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { getSqlite } = await import("@/lib/db");
  const { setVisualization, setVisualizationRequested } =
    await import("@/lib/visualization");
  const id = ingest(ingestSchema.parse(issue)).items[0].internalId;
  setVisualizationRequested(id, true);
  const before = files();
  getSqlite().exec(
    "CREATE TRIGGER synthetic_failure BEFORE UPDATE OF visualization_file ON items BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  expect(() => setVisualization(id, secondPage)).toThrow();
  expect(files()).toEqual(before);
  expect(
    fs.readFileSync(path.join(dbPath + ".visualizations", before[0]), "utf8"),
  ).toBe(firstPage);
  expect(
    getSqlite()
      .prepare("SELECT visualization_requested FROM items WHERE id = ?")
      .pluck()
      .get(id),
  ).toBe(1);
});

it("backs up referenced pages with the database, verifies bytes and rejects incomplete backups", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { getSqlite } = await import("@/lib/db");
  const { backupDatabase, verifyPreserved } =
    await import("../scripts/db-maintenance.mjs");
  const { default: Database } = await import("better-sqlite3");
  ingest(ingestSchema.parse(issue));
  const [name] = files();
  const copy = path.join(dir, "copy.sqlite");
  await backupDatabase(dbPath, copy);
  const candidate = new Database(copy, { readonly: true });
  const target = path.join(copy + ".visualizations", name);
  try {
    expect(fs.readFileSync(target, "utf8")).toBe(firstPage);
    fs.writeFileSync(target, "incomplete");
    expect(() => verifyPreserved(getSqlite(), candidate)).toThrow(
      /bytes differ/,
    );
  } finally {
    candidate.close();
  }
  fs.unlinkSync(path.join(dbPath + ".visualizations", name));
  const incomplete = path.join(dir, "incomplete.sqlite");
  await expect(backupDatabase(dbPath, incomplete)).rejects.toThrow();
  expect(fs.existsSync(incomplete)).toBe(false);
  expect(fs.existsSync(incomplete + ".visualizations")).toBe(false);
});

it("reclaims interrupted writes on restart and leaves queued work intact when storage is full", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { getSqlite } = await import("@/lib/db");
  const { setVisualization, setVisualizationRequested, StorageCapacityError } =
    await import("@/lib/visualization");
  const id = ingest(ingestSchema.parse(issue)).items[0].internalId;
  const before = files();
  setVisualizationRequested(id, true);
  fs.writeFileSync(
    path.join(
      dbPath + ".visualizations",
      "11111111-1111-4111-8111-111111111111.html",
    ),
    secondPage,
  );
  getSqlite().close();
  delete globalThis.__mailDigesterDb;
  getSqlite();
  expect(files()).toEqual(before);
  const full = vi.spyOn(fs, "statfsSync").mockImplementation(() => {
    throw Object.assign(new Error("quota exhausted"), { code: "EDQUOT" });
  });
  try {
    expect(() => setVisualization(id, secondPage)).toThrow(
      StorageCapacityError,
    );
  } finally {
    full.mockRestore();
  }
  expect(files()).toEqual(before);
  expect(
    getSqlite()
      .prepare("SELECT visualization_requested FROM items WHERE id = ?")
      .pluck()
      .get(id),
  ).toBe(1);
});

it("serves only the stored item in a sandbox and enforces explicit credentials", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const id = ingest(ingestSchema.parse(issue)).items[0].internalId;
  const { GET } = await import("@/app/visualizations/[id]/route");
  const read = (value: string, headers?: HeadersInit) =>
    GET(new Request("http://localhost/visualizations/" + value, { headers }), {
      params: Promise.resolve({ id: value }),
    });
  const page = await read(String(id));
  expect(await page.text()).toBe(firstPage);
  expect(page.headers.get("Content-Type")).toContain("text/html");
  const sandbox = page.headers.get("Content-Security-Policy")?.split(";")[0];
  expect(sandbox).toBe("sandbox allow-popups allow-popups-to-escape-sandbox");
  expect(page.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  expect(page.headers.get("Cache-Control")).toContain("no-store");
  expect((await read("99999")).status).toBe(404);
  expect((await read("1.5")).status).toBe(404);
  expect(
    (await read(String(id), { authorization: "Bearer unknown" })).status,
  ).toBe(401);
  fs.unlinkSync(path.join(dbPath + ".visualizations", files()[0]));
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const unavailable = await read(String(id));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).toContain("upload a replacement");
  } finally {
    warning.mockRestore();
  }
});

it("reports a committed replacement when reclamation must retry on restart", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { getSqlite } = await import("@/lib/db");
  const { setVisualization } = await import("@/lib/visualization");
  const id = ingest(ingestSchema.parse(issue)).items[0].internalId;
  const unlink = vi.spyOn(fs, "rmSync").mockImplementation(() => {
    throw new Error("temporary filesystem error");
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(setVisualization(id, secondPage)?.visualizationRequested).toBe(
      false,
    );
    expect(warn).toHaveBeenCalledOnce();
    getSqlite().close();
    delete globalThis.__mailDigesterDb;
    const { getInboxPayload } = await import("@/lib/inbox/service");
    expect((await getInboxPayload()).emails[0].items[0].visualizationUrl).toBe(
      "/visualizations/" + id,
    );
    const { readVisualizationFile } = await import("@/lib/visualization-files");
    expect(readVisualizationFile(getSqlite(), id)).toBe(secondPage);
  } finally {
    unlink.mockRestore();
    warn.mockRestore();
  }
  expect(files()).toHaveLength(2);
  getSqlite().close();
  delete globalThis.__mailDigesterDb;
  getSqlite();
  expect(files()).toHaveLength(1);
  expect(
    fs.readFileSync(path.join(dbPath + ".visualizations", files()[0]), "utf8"),
  ).toBe(secondPage);
});

it("rejects changing or omitting the original visualization on a POST replay", async () => {
  const token = "synthetic-visualization-ingest";
  vi.stubEnv("MAIL_DIGESTER_INGEST_TOKEN", token);
  const { POST } = await import("@/app/api/v1/ingest/route");
  const post = (item: {
    id: string;
    title: string;
    visualization?: { html: string };
  }) =>
    POST(
      new Request("http://localhost/api/v1/ingest", {
        method: "POST",
        body: JSON.stringify({ ...issue, items: [item] }),
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
      }),
    );
  expect((await post(story)).status).toBe(201);
  expect((await post({ id: story.id, title: story.title })).status).toBe(409);
  expect(
    (await post({ ...story, visualization: { html: secondPage } })).status,
  ).toBe(409);
  const replay = await post(story);
  expect(replay.status).toBe(200);
  expect((await replay.json()).items[0].visualizationUrl).toBe(
    "/visualizations/1",
  );
});

it("restores every file and selection when a later bulk PUT entry runs out of space", async () => {
  vi.stubEnv("MAIL_DIGESTER_INGEST_TOKEN", "synthetic-ingest-test-only");
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { setVisualizationRequested } = await import("@/lib/visualization");
  const { getInboxPayload } = await import("@/lib/inbox/service");
  const { PUT } = await import("@/app/api/items/visualizations/route");
  const stored = ingest(
    ingestSchema.parse({ ...issue, items: [story, { ...story, id: "two" }] }),
  ).items;
  for (const { internalId } of stored)
    setVisualizationRequested(internalId, true);
  const before = files();
  const statfs = fs.statfsSync.bind(fs);
  const capacity = vi
    .spyOn(fs, "statfsSync")
    .mockImplementationOnce(statfs)
    .mockImplementationOnce(() => {
      throw Object.assign(new Error("Synthetic quota"), { code: "EDQUOT" });
    });
  try {
    const response = await PUT(
      new Request("http://localhost/api/items/visualizations?requested=1", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer synthetic-ingest-test-only",
        },
        body: JSON.stringify({
          items: stored.map(({ internalId }) => ({
            id: internalId,
            html: secondPage,
          })),
        }),
      }),
    );
    expect(response.status).toBe(507);
  } finally {
    capacity.mockRestore();
  }
  expect(files()).toEqual(before);
  for (const name of before)
    expect(
      fs.readFileSync(path.join(dbPath + ".visualizations", name), "utf8"),
    ).toBe(firstPage);
  expect(
    (await getInboxPayload()).emails[0].items.map(
      (item) => item.visualizationRequested,
    ),
  ).toEqual([true, true]);
});

it("removes the stored file and update request while preserving later selections on retry and replay", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { removeVisualization, setVisualization, setVisualizationRequested } =
    await import("@/lib/visualization");
  const payload = ingestSchema.parse(issue);
  const id = ingest(payload).items[0].internalId;
  setVisualizationRequested(id, true);
  expect(removeVisualization(id)).toEqual({
    id,
    visualizationUrl: null,
    visualizationRequested: false,
  });
  expect(files()).toEqual([]);
  setVisualizationRequested(id, true);
  expect(removeVisualization(id)?.visualizationRequested).toBe(true);
  expect(ingest(payload).items[0]).toEqual({
    id: story.id,
    internalId: id,
    created: false,
  });
  expect(files()).toEqual([]);
  expect(setVisualization(id, secondPage, true)?.visualizationUrl).toBe(
    "/visualizations/" + id,
  );
  expect(removeVisualization(id + 1)).toBeNull();
});

it("keeps the current page and pending update when deletion rolls back", async () => {
  const { ingest, ingestSchema } = await import("@/lib/api/ingest");
  const { getSqlite } = await import("@/lib/db");
  const { removeVisualization, setVisualizationRequested } =
    await import("@/lib/visualization");
  const { getInboxPayload } = await import("@/lib/inbox/service");
  const id = ingest(ingestSchema.parse(issue)).items[0].internalId;
  const before = files();
  setVisualizationRequested(id, true);
  getSqlite().exec(
    "CREATE TRIGGER reject_delete BEFORE UPDATE OF visualization_file ON items WHEN NEW.visualization_file IS NULL BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  expect(() => removeVisualization(id)).toThrow("synthetic failure");
  expect(files()).toEqual(before);
  expect((await getInboxPayload()).emails[0].items[0]).toMatchObject({
    id,
    visualizationUrl: "/visualizations/" + id,
    visualizationRequested: true,
  });
});
