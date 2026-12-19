import { initial, access } from "./access.js";
import { identity } from "./identity.js";
import { profile } from "./profile.js";
import { security } from "./security.js";
import { billing } from "./billing.js";
export function views(ctx) {
  const g = initial(ctx);
  return [
    ...access(ctx, g),
    ...identity(ctx, g),
    ...profile(ctx),
    ...security(ctx, g),
    ...billing(ctx, g),
  ];
}
