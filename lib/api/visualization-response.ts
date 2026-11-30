import {
  StorageCapacityError,
  VisualizationItemError,
  VisualizationNotFound,
  VisualizationRequestClosed,
} from "@/lib/visualization";

export function visualizationFailure(error: unknown) {
  const item =
    error instanceof VisualizationItemError ? { itemId: error.itemId } : {};
  const cause = error instanceof VisualizationItemError ? error.cause : error;
  if (cause instanceof VisualizationRequestClosed)
    return Response.json(
      { error: cause.message, code: "VISUALIZATION_REQUEST_CLOSED", ...item },
      { status: 409 },
    );
  if (cause instanceof VisualizationNotFound)
    return Response.json({ error: cause.message, ...item }, { status: 404 });
  if (cause instanceof StorageCapacityError)
    return Response.json({ error: cause.message, ...item }, { status: 507 });
  return Response.json(
    { error: "Could not save visualization", ...item },
    { status: 500 },
  );
}
