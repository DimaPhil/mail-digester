import fs from "node:fs";
import path from "node:path";
import { parse, serialize } from "parse5";
import cssValue from "postcss-value-parser";
import { parseSrcset, stringifySrcset } from "srcset";

const mediaTypes = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function readRegularFile(file, maxBytes) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error("Expected a regular visualization file");
  if (stat.size > maxBytes)
    throw new Error("Visualization exceeds the page size limit");
  return fs.readFileSync(file);
}

export function packVisualization(page, maxBytes) {
  const file = fs.realpathSync(page);
  const dir = path.dirname(file);
  const assets = path.join(dir, "assets") + path.sep;
  const source = readRegularFile(file, maxBytes);
  if (!source.toString("utf8").trim())
    throw new Error("Visualization page is empty");
  let bytes = source.byteLength;
  const document = parse(source.toString("utf8"));

  function embed(reference) {
    const value = reference.trim();
    if (/^(?:data:|#)/i.test(value)) return value;
    if (!/^(?:\.\/)?assets\//.test(value))
      throw new Error(
        "Visualization figures and fonts must use data URLs or local assets/ paths",
      );
    const [location, fragment] = value.split("#", 2);
    const target = path.resolve(
      dir,
      decodeURIComponent(location.split("?")[0]),
    );
    if (!target.startsWith(assets))
      throw new Error("Visualization asset escapes assets/");
    const resolved = fs.realpathSync(target);
    if (!resolved.startsWith(assets))
      throw new Error("Visualization asset escapes assets/");
    const mime = mediaTypes[path.extname(resolved).toLowerCase()];
    if (!mime) throw new Error("Unsupported visualization asset type");
    const asset = readRegularFile(
      resolved,
      Math.floor(((maxBytes - bytes + Buffer.byteLength(value)) * 3) / 4),
    );
    const url =
      "data:" +
      mime +
      ";base64," +
      asset.toString("base64") +
      (fragment ? "#" + fragment : "");
    bytes += Buffer.byteLength(url) - Buffer.byteLength(value);
    if (bytes > maxBytes)
      throw new Error("Visualization exceeds the page size limit");
    return url;
  }

  function embedStyle(style) {
    const css = cssValue(style);
    css.walk((node) => {
      if (node.type !== "function" || node.value.toLowerCase() !== "url")
        return;
      const reference = node.nodes[0];
      if (reference && ["word", "string"].includes(reference.type))
        reference.value = embed(reference.value);
      return false;
    });
    return css.toString();
  }

  function visit(node) {
    for (const attr of node.attrs ?? []) {
      if (node.tagName === "base" && attr.name === "href")
        throw new Error(
          "Use visualization URLs relative to index.html, without a base element",
        );
      if (
        node.tagName === "link" &&
        attr.name === "href" &&
        !/^(?:https?:|data:|\/\/)/i.test(attr.value)
      )
        throw new Error("Inline local stylesheets in the visualization HTML");
      if (
        (attr.name === "src" && ["img", "source"].includes(node.tagName)) ||
        (attr.name === "href" && ["image", "use"].includes(node.tagName)) ||
        (attr.name === "href" &&
          node.tagName === "a" &&
          /^(?:\.\/)?assets\//.test(attr.value))
      )
        attr.value = embed(attr.value);
      if (attr.name === "srcset" && ["img", "source"].includes(node.tagName))
        attr.value = stringifySrcset(
          parseSrcset(attr.value, { strict: true }).map((candidate) => ({
            ...candidate,
            url: embed(candidate.url),
          })),
        );
      if (attr.name === "style") attr.value = embedStyle(attr.value);
    }
    for (const child of node.childNodes ?? []) {
      if (node.tagName === "style" && child.nodeName === "#text")
        child.value = embedStyle(child.value);
      else visit(child);
    }
    if (node.content) visit(node.content);
  }
  visit(document);
  const html = serialize(document);
  if (Buffer.byteLength(html) > maxBytes)
    throw new Error("Visualization exceeds the page size limit");
  return { html };
}
