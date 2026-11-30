import type { BulkVisualizationInput } from "@/lib/api/contracts";
import { apiOperation } from "@/lib/api/operation";
import { visualizationFailure } from "@/lib/api/visualization-response";
import { setVisualizations } from "@/lib/visualization";

export const PUT = apiOperation("items-visualizations", (_request, context) => {
  const { items } = context.body as BulkVisualizationInput;
  try {
    return Response.json({
      items: setVisualizations(items, context.query.requested === 1),
    });
  } catch (error) {
    return visualizationFailure(error);
  }
});
