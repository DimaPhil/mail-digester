import { apiOperation } from "@/lib/api/operation";
import { removeVisualization, setVisualization } from "@/lib/visualization";
import { visualizationFailure } from "@/lib/api/visualization-response";

export const PUT = apiOperation(
  "item-visualization",
  async (_request, context) => {
    const id = Number((await context.params).id);
    try {
      const item = setVisualization(
        id,
        (context.body as { html: string }).html,
        context.query.requested === 1,
      );
      return item
        ? Response.json({ item })
        : Response.json({ error: "Item not found" }, { status: 404 });
    } catch (error) {
      return visualizationFailure(error);
    }
  },
);

export const DELETE = apiOperation(
  "item-visualization-remove",
  async (_request, context) => {
    const id = Number((await context.params).id);
    try {
      const item = removeVisualization(id);
      return item
        ? Response.json({ item })
        : Response.json({ error: "Item not found" }, { status: 404 });
    } catch {
      return Response.json(
        { error: "Could not remove visualization" },
        { status: 500 },
      );
    }
  },
);
