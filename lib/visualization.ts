import { z } from "zod";
import { getSqlite } from "@/lib/db";
import { withVisualizationWrites } from "@/lib/visualization-files";

export { StorageCapacityError } from "@/lib/visualization-files";
export const visualizationSchema = z
  .object({
    html: z
      .string()
      .min(1)
      .max(8 * 1024 * 1024)
      .refine((html) => html.trim().length > 0, "Expected HTML content")
      .refine(
        (html) => Buffer.byteLength(html, "utf8") <= 8 * 1024 * 1024,
        "HTML exceeds 8 MiB",
      ),
  })
  .strict();

export function visualizationState(
  id: number,
  file: string | null,
  requested: boolean,
) {
  return {
    id,
    visualizationUrl: file ? `/visualizations/${id}` : null,
    visualizationRequested: requested,
  };
}

export class VisualizationRequestClosed extends Error {}

export function setVisualization(
  id: number,
  html: string,
  requireRequest = false,
) {
  const db = getSqlite();
  return withVisualizationWrites(db, (save) => {
    if (requireRequest) {
      const row = db
        .prepare("SELECT visualization_requested FROM items WHERE id = ?")
        .get(id) as { visualization_requested: number } | undefined;
      if (!row) return null;
      if (!row.visualization_requested)
        throw new VisualizationRequestClosed(
          "Visualization request was cancelled or already fulfilled",
        );
    }
    if (!save(id, html)) return null;
    return {
      id,
      visualizationUrl: `/visualizations/${id}`,
      visualizationRequested: false,
    };
  });
}

export function setVisualizationRequested(id: number, requested: boolean) {
  const row = getSqlite()
    .prepare(
      "UPDATE items SET visualization_requested = ? WHERE id = ? RETURNING visualization_file",
    )
    .get(Number(requested), id) as
    | { visualization_file: string | null }
    | undefined;
  return row ? visualizationState(id, row.visualization_file, requested) : null;
}
