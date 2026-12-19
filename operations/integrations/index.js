import { gatewayViews } from "./gateway.js";
import { providerViews } from "./providers.js";
import { email } from "./email.js";
import { apiAccess } from "./access.js";
import { webhooks } from "./webhooks.js";

export function views(ctx) {
  return [
    ...gatewayViews(ctx),
    ...providerViews(ctx),
    webhooks(ctx),
    apiAccess(ctx),
    email(ctx),
  ];
}
