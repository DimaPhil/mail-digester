import { apiOperation } from "@/lib/api/operation";
import {
  setVisualization,
  StorageCapacityError,
  VisualizationRequestClosed,
} from "@/lib/visualization";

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
      if (error instanceof VisualizationRequestClosed)
        return Response.json(
          { error: error.message, code: "VISUALIZATION_REQUEST_CLOSED" },
          { status: 409 },
        );
      if (error instanceof StorageCapacityError)
        return Response.json({ error: error.message }, { status: 507 });
      return Response.json(
        { error: "Could not save visualization" },
        { status: 500 },
      );
    }
  },
);
