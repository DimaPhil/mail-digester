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

export class VisualizationNotFound extends Error {}

export class VisualizationItemError extends Error {
  constructor(
    readonly itemId: number,
    cause: unknown,
  ) {
    super(`Could not save visualization for item ${itemId}`, { cause });
  }
}

export function setVisualizations(
  items: ReadonlyArray<{ id: number; html: string }>,
  requireRequest = false,
) {
  const db = getSqlite();
  let currentId: number | undefined;
  try {
    return withVisualizationWrites(db, (save) => {
      const results = items.map(({ id, html }) => {
        currentId = id;
        if (requireRequest) {
          const row = db
            .prepare("SELECT visualization_requested FROM items WHERE id = ?")
            .get(id) as { visualization_requested: number } | undefined;
          if (!row) throw new VisualizationNotFound("Item not found");
          if (!row.visualization_requested)
            throw new VisualizationRequestClosed(
              "Visualization request was cancelled or already fulfilled",
            );
        }
        if (!save(id, html)) throw new VisualizationNotFound("Item not found");
        return {
          id,
          visualizationUrl: `/visualizations/${id}`,
          visualizationRequested: false,
        };
      });
      currentId = undefined;
      return results;
    });
  } catch (error) {
    if (currentId !== undefined)
      throw new VisualizationItemError(currentId, error);
    throw error;
  }
}

export function setVisualization(
  id: number,
  html: string,
  requireRequest = false,
) {
  try {
    return setVisualizations([{ id, html }], requireRequest)[0];
  } catch (error) {
    if (!(error instanceof VisualizationItemError)) throw error;
    if (error.cause instanceof VisualizationNotFound) return null;
    throw error.cause;
  }
}

export function removeVisualization(id: number) {
  const db = getSqlite();
  return withVisualizationWrites(db, (_save, reclaimAfterWrite) => {
    const row = db
      .prepare(
        "SELECT visualization_file, visualization_requested FROM items WHERE id = ?",
      )
      .get(id) as
      | { visualization_file: string | null; visualization_requested: number }
      | undefined;
    if (!row) return null;
    if (!row.visualization_file)
      return visualizationState(id, null, Boolean(row.visualization_requested));
    db.prepare(
      "UPDATE items SET visualization_file = NULL, visualization_requested = 0 WHERE id = ?",
    ).run(id);
    reclaimAfterWrite(row.visualization_file);
    return visualizationState(id, null, false);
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
