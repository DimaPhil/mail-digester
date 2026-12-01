import { test, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import contract from "../contracts/operations.json";

test("CLI executes every active REST operation, persists login, and records agent actions", async ({
  request,
  baseURL,
}) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mail-cli-e2e-"));
  const seen = new Set<string>();
  let key = "";
  const run = (command: string, args: string[] = [], input?: string) => {
    if (contract.operations.some((op) => op.command === command))
      seen.add(command);
    return JSON.parse(
      execFileSync(
        process.execPath,
        ["cli/mail-digester.mjs", ...command.split(" "), ...args],
        {
          encoding: "utf8",
          input,
          env: {
            ...process.env,
            MAIL_DIGESTER_API_KEY: key,
            MAIL_DIGESTER_URL: baseURL,
            MAIL_DIGESTER_USER_HOME: home,
          },
        },
      ),
    );
  };
  try {
    expect(run("health").status).toBe("ok");
    const bootstrap = await request.post("/api/admin/keys", {
      data: { name: "Synthetic CLI admin", scopes: contract.scopes },
    });
    expect(bootstrap.status()).toBe(201);
    const adminKey = (await bootstrap.json()).key;
    key = adminKey;
    const loggedIn = run("auth login");
    expect(loggedIn.loggedIn).toBe(true);
    expect(JSON.stringify(loggedIn)).not.toContain(key);
    const file = path.join(home, ".lilfeel/mail-digester/config.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    key = "";
    expect(run("auth status").apiKey.name).toBe("Synthetic CLI admin");
    const payload = {
      source: { id: "research", label: "Research Notes" },
      message: {
        id: "synthetic-cli-issue",
        subject: "CLI integration fixture",
        receivedAt: "2026-10-06T08:00:00Z",
      },
      items: [
        {
          id: "cli-story",
          title: "CLI integration story",
          interestStatus: "not_interesting",
          interestReason: "Synthetic uploader decision",
          kind: "sponsor",
          url: "https://example.com/cli",
          collections: [
            {
              categoryId: "ai",
              categoryLabel: "AI",
              tabId: "research",
              tabLabel: "News & Research",
            },
          ],
        },
      ],
    };
    payload.items.push({
      ...payload.items[0],
      id: "cli-second",
      title: "Second CLI article",
    });
    const secondPage = path.join(home, "second.html");
    fs.writeFileSync(
      secondPage,
      "<!doctype html><h1>Second article visualization</h1>",
    );
    const pagePath = path.join(home, "index.html");
    fs.mkdirSync(path.join(home, "assets"));
    fs.writeFileSync(
      path.join(home, "assets/figure.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4"/></svg>',
    );
    fs.writeFileSync(
      pagePath,
      '<!doctype html><h1>Initial figure</h1><img alt="Figure" src="assets/figure.svg">',
    );
    const attach = [
      "--visualization",
      "cli-story=" + pagePath,
      "--visualization",
      "cli-second=" + secondPage,
    ];
    const imported = run(
      "ingest",
      ["--file", "-", ...attach],
      JSON.stringify(payload),
    );
    expect(imported.createdItems).toBe(2);
    expect(
      run("ingest", [
        "--source",
        JSON.stringify(payload.source),
        "--message",
        JSON.stringify(payload.message),
        "--items",
        JSON.stringify(payload.items),
        ...attach,
      ]).createdItems,
    ).toBe(0);
    const id = String(imported.items[0].internalId);
    const secondId = imported.items[1].internalId;
    const secondViewer = "/visualizations/" + secondId;
    expect(await (await request.get(secondViewer)).text()).toContain(
      "Second article visualization",
    );
    const importedItem = run("inbox")
      .emails.flatMap((email: { items: { id: number }[] }) => email.items)
      .find((item: { id: number }) => item.id === Number(id));
    expect(importedItem.visualizationRequested).toBe(false);
    const initial = await request.get(importedItem.visualizationUrl);
    expect(initial.ok()).toBe(true);
    expect(await initial.text()).toContain("data:image/svg+xml;base64,");
    expect(
      run("item visualization-request", ["--id", id, "--requested", "true"])
        .item.visualizationRequested,
    ).toBe(true);
    fs.writeFileSync(pagePath, "<!doctype html><h1>Revised figure</h1>");
    expect(
      run("item visualization", [
        "--id",
        id,
        "--requested",
        "1",
        "--page",
        pagePath,
      ]).item,
    ).toMatchObject({
      id: Number(id),
      visualizationUrl: importedItem.visualizationUrl,
      visualizationRequested: false,
    });
    const revised = await request.get(importedItem.visualizationUrl);
    expect(await revised.text()).toContain("Revised figure");

    const queuedUpload = (html: string) =>
      request.put(`/api/items/${id}/visualization?requested=1`, {
        headers: { authorization: "Bearer " + adminKey },
        data: { html },
      });
    run("item visualization-request", ["--id", id, "--requested", "true"]);
    run("item visualization-request", ["--id", id, "--requested", "false"]);
    const cancelled = await queuedUpload("<h1>Cancelled work</h1>");
    expect(cancelled.status()).toBe(409);
    expect((await cancelled.json()).code).toBe("VISUALIZATION_REQUEST_CLOSED");
    expect(
      await (await request.get(importedItem.visualizationUrl)).text(),
    ).toContain("Revised figure");

    run("item visualization-request", ["--id", id, "--requested", "true"]);
    const pages = ["<h1>First agent</h1>", "<h1>Second agent</h1>"];
    const competing = await Promise.all(pages.map(queuedUpload));
    expect(competing.map((response) => response.status()).sort()).toEqual([
      200, 409,
    ]);
    const winner = pages[competing.findIndex((response) => response.ok())];
    expect(
      await (await request.get(importedItem.visualizationUrl)).text(),
    ).toBe(winner);
    // An explicit manual upload can still replace a page without a request.
    expect(
      run("item visualization", ["--id", id, "--page", pagePath]).item
        .visualizationRequested,
    ).toBe(false);
    expect(
      (
        await request.put(`/api/items/${id}/visualization`, {
          data: { html: "unauthorized" },
        })
      ).status(),
    ).toBe(401);
    expect(
      (
        await request.put(`/api/items/${id}/visualization-request`, {
          headers: { origin: "https://other.example" },
          data: { requested: false },
        })
      ).status(),
    ).toBe(403);
    const bulkPath = "/api/items/visualizations";
    const bulkBody = {
      items: [
        { id: Number(id), html: "<h1>Batch page one</h1>" },
        { id: secondId, html: "<h1>Batch page two</h1>" },
      ],
    };
    const authorized = { authorization: "Bearer " + adminKey };
    const batchPut = (items: typeof bulkBody.items, query = "") =>
      request.put(bulkPath + query, { headers: authorized, data: { items } });
    expect((await request.put(bulkPath, { data: bulkBody })).status()).toBe(
      401,
    );
    expect(
      (await batchPut([bulkBody.items[0], bulkBody.items[0]])).status(),
    ).toBe(400);
    expect(
      (
        await batchPut([
          { id: secondId, html: "x".repeat(8 * 1024 * 1024 + 1) },
        ])
      ).status(),
    ).toBe(400);
    expect(
      (
        await batchPut([
          bulkBody.items[0],
          { id: Number.MAX_SAFE_INTEGER, html: "missing" },
        ])
      ).status(),
    ).toBe(404);
    run("item visualization-request", ["--id", id, "--requested", "true"]);
    const unselected = await batchPut(bulkBody.items, "?requested=1");
    expect(unselected.status()).toBe(409);
    expect(await unselected.json()).toMatchObject({
      code: "VISUALIZATION_REQUEST_CLOSED",
      itemId: secondId,
    });
    expect(
      await (await request.get(importedItem.visualizationUrl)).text(),
    ).toContain("Revised figure");
    expect(await (await request.get(secondViewer)).text()).toContain(
      "Second article visualization",
    );

    fs.writeFileSync(secondPage, "<!doctype html><h1>Packed second page</h1>");
    run("item visualization-request", [
      "--id",
      String(secondId),
      "--requested",
      "true",
    ]);
    const batch = run("items visualizations", [
      "--requested",
      "1",
      "--visualization",
      id + "=" + pagePath,
      "--visualization",
      secondId + "=" + secondPage,
    ]);
    expect(batch.items).toMatchObject([
      { id: Number(id), visualizationRequested: false },
      { id: secondId, visualizationRequested: false },
    ]);
    expect(await (await request.get(secondViewer)).text()).toContain(
      "Packed second page",
    );
    run("items visualizations", ["--file", "-"], JSON.stringify(bulkBody));
    expect(
      await (await request.get(importedItem.visualizationUrl)).text(),
    ).toBe(bulkBody.items[0].html);
    expect(await (await request.get(secondViewer)).text()).toBe(
      bulkBody.items[1].html,
    );

    const removal = "item visualization-remove";
    const deletePath = `/api/items/${secondId}/visualization`;
    expect(() => run(removal, ["--id", String(secondId)])).toThrow(
      /Missing --confirm/,
    );
    expect(
      (
        await request.delete(deletePath, {
          headers: authorized,
          data: { confirm: false },
        })
      ).status(),
    ).toBe(400);
    const readerKey = run("keys create", [
      "--name",
      "Synthetic removal reader",
      "--scopes",
      "items",
    ]).key;
    expect(
      (
        await request.delete(deletePath, {
          headers: { authorization: "Bearer " + readerKey },
          data: { confirm: true },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.delete(deletePath, {
          headers: { origin: "https://other.example" },
          data: { confirm: true },
        })
      ).status(),
    ).toBe(403);
    expect(await (await request.get(secondViewer)).text()).toBe(
      bulkBody.items[1].html,
    );

    run("item visualization-request", [
      "--id",
      String(secondId),
      "--requested",
      "true",
    ]);
    const confirmed = ["--id", String(secondId), "--confirm", "true"];
    expect(run(removal, confirmed).item).toEqual({
      id: secondId,
      visualizationUrl: null,
      visualizationRequested: false,
    });
    expect((await request.get(secondViewer)).status()).toBe(404);
    run("item visualization-request", [
      "--id",
      String(secondId),
      "--requested",
      "true",
    ]);
    expect(run(removal, confirmed).item).toEqual({
      id: secondId,
      visualizationUrl: null,
      visualizationRequested: true,
    });
    run("item visualization-request", [
      "--id",
      String(secondId),
      "--requested",
      "false",
    ]);
    expect(
      await (await request.get(importedItem.visualizationUrl)).text(),
    ).toBe(bulkBody.items[0].html);

    expect(importedItem).toMatchObject({
      interestStatus: "not_interesting",
      interestReason: "Synthetic uploader decision",
      readingState: "archived",
      interestCategory: "not_interesting",
      resolvedAt: null,
    });
    expect(
      run("inbox").emails.some(
        (email: { subject: string }) =>
          email.subject === payload.message.subject,
      ),
    ).toBe(true);
    for (const command of [
      "item open",
      "item description-expand",
      "item link-open",
      "item resolve",
      "item unresolve",
    ])
      run(command, ["--id", id]);
    run("item preference", ["--id", id, "--signal", "interested"]);
    run("item resolve", ["--id", id]);
    const compact = run("item resolve", ["--id", id, "--compact", "1"]);
    expect(compact.emails).toBeUndefined();
    expect(compact.item).toMatchObject({
      id: Number(id),
      readingState: "archived",
      interestCategory: "interesting",
      preference: "interested",
    });
    expect(
      run("item unresolve", ["--id", id, "--compact", "1"]).item,
    ).toMatchObject({
      id: Number(id),
      resolvedAt: null,
      readingState: "archived",
      interestCategory: "not_interesting",
    });
    run("item resolve", ["--id", id, "--compact", "0"]);
    expect(
      (await request.post(`/api/items/${id}/resolve?compact=2`)).status(),
    ).toBe(400);
    const archivedItem = run("inbox")
      .emails.flatMap((email: { items: { id: number }[] }) => email.items)
      .find((item: { id: number }) => item.id === Number(id));
    expect(archivedItem).toMatchObject({
      readingState: "archived",
      interestStatus: "not_interesting",
      interestCategory: "interesting",
      preference: "interested",
    });
    const events = run("engagement", ["--limit", "500"]).events.filter(
      (event: { item_id: number }) => event.item_id === Number(id),
    );
    expect(events).toHaveLength(9);
    expect(
      events.every((event: { actor: string }) => event.actor === "agent"),
    ).toBe(true);
    run("item unresolve", ["--id", id, "--compact", "1"]);
    const combined = run("item resolve", [
      "--id",
      id,
      "--compact",
      "1",
      "--signal",
      "less_like_this",
    ]);
    expect(combined.item).toMatchObject({
      id: Number(id),
      preference: "less_like_this",
      readingState: "archived",
      interestCategory: "not_interesting",
    });
    expect(
      run("item resolve", [
        "--id",
        id,
        "--compact",
        "1",
        "--signal",
        "less_like_this",
      ]),
    ).toEqual(combined);
    const combinedEvents = run("engagement", ["--limit", "500"]).events.filter(
      (event: { item_id: number }) => event.item_id === Number(id),
    );
    expect(combinedEvents).toHaveLength(12);
    expect(combinedEvents.slice(-2)).toMatchObject([
      { action: "preference", actor: "agent" },
      { action: "resolve", actor: "agent" },
    ]);
    const created = run("keys create", ["--name", "Synthetic child"]);
    expect(created.apiKey.scopes).toEqual(contract.defaultScopes);
    key = created.key;
    expect(run("auth status").apiKey.id).toBe(created.apiKey.id);
    key = "";
    expect(
      run("keys list").keys.some(
        (k: { id: number; lastUsedAt: number | null }) => k.lastUsedAt !== null,
      ),
    ).toBe(true);
    const rotated = run("keys rotate", ["--id", String(created.apiKey.id)]);
    expect(rotated.apiKey.rotatedFrom).toBe(created.apiKey.id);
    run("keys revoke", ["--id", String(rotated.apiKey.id)]);
    const revoked = await request.get("/api/v1/auth", {
      headers: { authorization: "Bearer " + rotated.key },
    });
    expect(revoked.status()).toBe(401);
    expect([...seen].sort()).toEqual(
      contract.operations.map((op) => op.command).sort(),
    );
    expect(run("auth logout")).toEqual({
      loggedOut: true,
      remoteKeyRevoked: false,
    });
    expect(fs.existsSync(file)).toBe(false);
    key = (
      await (
        await request.post("/api/admin/keys", {
          data: { name: "Synthetic stdin login" },
        })
      ).json()
    ).key;
    const stdinKey = key;
    key = "";
    expect(run("auth login", ["--key-stdin"], stdinKey + "\n").loggedIn).toBe(
      true,
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Admin creates, shows once, tracks usage, rotates and revokes keys on desktop/mobile", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: /Admin settings/ }).click();
  await expect(
    page.getByRole("heading", { name: "API keys", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "admin", exact: true }),
  ).not.toBeChecked();
  await page.getByLabel("Key name").fill("Synthetic reading agent");
  await page.getByRole("button", { name: "Create key", exact: true }).click();
  const secret = page.getByLabel("API key secret");
  await expect(secret).toHaveValue(/^mdk_/);
  const oldKey = await secret.inputValue();
  const active = page.getByRole("region", {
    name: "Key Synthetic reading agent",
  });
  await expect(active).toContainText("Never");
  const used = await request.get("/api/v1/auth", {
    headers: { authorization: "Bearer " + oldKey },
  });
  expect(used.status()).toBe(200);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.reload();
  await expect(secret).toHaveCount(0);
  await expect(active).not.toContainText("Never");
  await page.screenshot({ path: "qa/admin-desktop.png", fullPage: true });
  await active.getByRole("button", { name: "Rotate", exact: true }).click();
  await expect(secret).toHaveValue(/^mdk_/);
  const newKey = await secret.inputValue();
  expect(newKey).not.toBe(oldKey);
  expect(
    (
      await request.get("/api/v1/auth", {
        headers: { authorization: "Bearer " + oldKey },
      })
    ).status(),
  ).toBe(401);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const replacement = active.filter({
    has: page.getByRole("button", { name: "Revoke", exact: true }),
  });
  await replacement
    .getByRole("button", { name: "Revoke", exact: true })
    .click();
  await expect(
    active.getByRole("button", { name: "Revoke", exact: true }),
  ).toHaveCount(0);
  expect(
    (
      await request.get("/api/v1/auth", {
        headers: { authorization: "Bearer " + newKey },
      })
    ).status(),
  ).toBe(401);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "qa/admin-mobile.png", fullPage: true });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    (
      await request.post("/api/admin/keys", {
        headers: { origin: "https://attacker.example" },
        data: { name: "CSRF" },
      })
    ).status(),
  ).toBe(403);
});
