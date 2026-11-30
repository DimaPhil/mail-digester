import { apiOperation } from "@/lib/api/operation";
import { setVisualization, StorageCapacityError } from "@/lib/visualization";

export const PUT = apiOperation(
  "item-visualization",
  async (_request, context) => {
    const id = Number((await context.params).id);
    try {
      const item = setVisualization(
        id,
        (context.body as { html: string }).html,
      );
      return item
        ? Response.json({ item })
        : Response.json({ error: "Item not found" }, { status: 404 });
    } catch (error) {
      if (error instanceof StorageCapacityError)
        return Response.json({ error: error.message }, { status: 507 });
      return Response.json(
        { error: "Could not save visualization" },
        { status: 500 },
      );
    }
  },
);
