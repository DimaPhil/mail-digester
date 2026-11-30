import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { packVisualization } from "../cli/visualization.mjs";
import { readBoundedJson, RequestSizeError } from "../lib/api/security";

it("embeds responsive images and CSS figures and refuses files outside assets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-page-cli-"));
  const page = path.join(dir, "index.html");
  const assets = path.join(dir, "assets");
  try {
    fs.mkdirSync(assets);
    fs.writeFileSync(path.join(assets, "one.svg"), "<svg/>");
    fs.writeFileSync(path.join(assets, "two.svg"), "<svg><g/></svg>");
    fs.writeFileSync(
      page,
      '<style>figure { background-image: url("./assets/one.svg"); }</style><img srcset="assets/one.svg 1x, assets/two.svg 2x">',
    );
    const { html } = packVisualization(page, 1000);
    expect(html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(3);
    expect(html).not.toContain("assets/");
    expect(html).toContain(" 2x");
    expect(() => packVisualization(page, 100)).toThrow(/size limit/);
    const outside = path.join(dir, "outside.svg");
    fs.writeFileSync(outside, "synthetic file");
    fs.symlinkSync(outside, path.join(assets, "link.svg"));
    for (const reference of [
      "assets/link.svg",
      "assets/%2e%2e/outside.svg",
      "../outside.svg",
      "https://example.com/image.svg",
    ]) {
      fs.writeFileSync(page, '<img src="' + reference + '">');
      expect(() => packVisualization(page, 1000)).toThrow(/assets\//);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("reports viewer limitations once per page and embeds a local favicon", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-viewer-limits-"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets/icon.ico"), "synthetic icon");
    const page = path.join(dir, "index.html");
    fs.writeFileSync(
      page,
      `<!doctype html>
      <link rel="shortcut icon" href="assets/icon.ico">
      <link rel="stylesheet" href="https://fonts.example/style.css">
      <style>@import url("theme.css"); @font-face { font-family: Test; src: url("https://fonts.example/test.woff2") }</style>
      <script>/* optional navigation */</script>
      <details onclick="void 0"><summary>Key finding</summary>Visible text</details>
      <iframe src="local.html"></iframe><object data="table.pdf"></object>
      <svg><use href="assets/symbols.svg#result"></use></svg>
      <a href="assets/method.pdf">Methods</a>`,
    );
    const { html } = packVisualization(page, 8192);
    expect(html).toContain("data:image/x-icon;base64,");
    expect(html).toContain("Visible text");
    expect(warn).toHaveBeenCalledTimes(1);
    const [message] = warn.mock.calls[0];
    for (const finding of [
      "Scripts",
      "stylesheets",
      "CSS imports",
      "fonts",
      "Embedded documents",
      "SVG symbols",
      "local files",
    ])
      expect(message).toContain(finding);
    warn.mockClear();
    fs.writeFileSync(
      page,
      '<svg><use href="#inline"></use></svg><a href="#inline">Figure</a><a href="https://example.com">Source</a>',
    );
    packVisualization(page, 1024);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("checks wire and article budgets for visualization uploads", async () => {
  const body = (value) =>
    new Request("http://localhost/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  const large = "x".repeat(512_001);
  const valid = {
    items: [{ title: "synthetic", visualization: { html: large } }],
  };
  await expect(
    readBoundedJson(body(valid), 1_100_000, false, true),
  ).resolves.toEqual(valid);
  await expect(
    readBoundedJson(body(valid), 90, false, true),
  ).rejects.toBeInstanceOf(RequestSizeError);
  await expect(
    readBoundedJson(
      body({ items: [{ title: large }] }),
      1_100_000,
      false,
      true,
    ),
  ).rejects.toBeInstanceOf(RequestSizeError);
  await expect(
    readBoundedJson(
      body({ items: [{ title: large, visualization: { html: large } }] }),
      1_100_000,
      false,
      true,
    ),
  ).rejects.toBeInstanceOf(RequestSizeError);
});
