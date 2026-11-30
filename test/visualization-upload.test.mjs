import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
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
