import { authenticateApiKey } from "@/lib/api/keys";
import { getSqlite } from "@/lib/db";
import { readVisualizationFile } from "@/lib/visualization-files";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (request.headers.has("authorization")) {
    const auth = authenticateApiKey(request, "inbox");
    if ("denied" in auth) return auth.denied;
  }
  const { id } = await context.params;
  let page: string | null;
  try {
    page =
      /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
        ? readVisualizationFile(getSqlite(), Number(id))
        : null;
  } catch {
    console.warn("Cannot read visualization for item", id);
    return new Response(
      "This saved visualization is unavailable. Restore its file from backup or upload a replacement.",
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (page === null)
    return new Response("Visualization not found", { status: 404 });
  return new Response(page, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}
