export const VISUALIZATION_REQUEST_BYTES = 24 * 1024 * 1024;
export class RequestSizeError extends Error {}

// Retain the ordinary issue budget when pages travel with an issue.
function checkArticleSize(input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !("items" in input) ||
    !Array.isArray(input.items)
  )
    throw new RequestSizeError("Article data exceeds 512,000 bytes");
  let hasPage = false;
  const items = input.items.map((item) => {
    if (!item || typeof item.visualization?.html !== "string") return item;
    hasPage = true;
    const { visualization, ...article } = item;
    return { ...article, visualization: { ...visualization, html: "" } };
  });
  if (
    !hasPage ||
    Buffer.byteLength(JSON.stringify({ ...input, items })) > 512_000
  )
    throw new RequestSizeError("Article data exceeds 512,000 bytes");
}

export async function readBoundedJson(
  request: Request,
  maxBytes = 512_000,
  allowEmpty = false,
  ingest = false,
) {
  const json = request.headers
    .get("content-type")
    ?.startsWith("application/json");
  if (!json && !allowEmpty) throw new Error("Expected application/json");
  if (Number(request.headers.get("content-length")) > maxBytes)
    throw new RequestSizeError("Body too large");
  const reader = request.body?.getReader();
  if (!reader) {
    if (allowEmpty) return undefined;
    throw new Error("Missing body");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RequestSizeError("Body too large");
    }
    chunks.push(value);
  }
  if (!size && allowEmpty) return undefined;
  if (!json) throw new Error("Expected application/json");
  const input: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (ingest && size > 512_000) checkArticleSize(input);
  return input;
}
