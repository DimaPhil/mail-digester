import { apiOperation } from "@/lib/api/operation";
import { setVisualization } from "@/lib/visualization";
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
