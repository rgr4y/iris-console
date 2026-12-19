import { preferenceViews } from "./preferences.js";
import { trafficViews } from "./traffic.js";
import { issueView } from "./issues.js";
import { healthViews } from "./health.js";
import { routingViews } from "./routing.js";

export function views(ctx) {
  return [
    ...trafficViews(ctx),
    ...healthViews(ctx),
    ...routingViews(ctx),
    ...preferenceViews(ctx),
    issueView(ctx),
  ];
}
