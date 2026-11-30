import { apiOperation } from "@/lib/api/operation";
import { setVisualizationRequested } from "@/lib/visualization";

export const PUT = apiOperation(
  "item-visualization-request",
  async (_request, context) => {
    const id = Number((await context.params).id);
    const item = setVisualizationRequested(
      id,
      (context.body as { requested: boolean }).requested,
    );
    return item
      ? Response.json({ item })
      : Response.json({ error: "Item not found" }, { status: 404 });
  },
);
