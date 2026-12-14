export * from "../../../contracts/shared/roster.ts";
import { ROSTER } from "../../../contracts/shared/roster.ts";
export const ARCH_ICON = ["icon_tank", "icon_swarm", "icon_ranged", "icon_splash", "icon_support", "icon_spell"] as const;
export const artOf = (id: number) => `/art/card_${ROSTER[id].ticker.toLowerCase()}.webp`;
export const RARITY_TIER = ["silver", "golden", "magic", "legendary"] as const;
