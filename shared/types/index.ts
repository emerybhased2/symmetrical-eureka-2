export const enum Biome { Ocean = 0, Land = 1, Arctic = 2, Desert = 3, Volcano = 4 }
export const BIOME_NAMES = ["ocean", "land", "arctic", "desert", "volcano"] as const;

export interface AbilityDef { kind: "sprint" | "harden" | "roar" | "dive"; cooldown: number; duration: number }
export interface AnimalDef {
  id: number; key: string; name: string; tier: number; line: string;
  diet: "herbivore" | "carnivore" | "omnivore";
  xpRequired: number; radius: number; speed: number; maxHp: number; bite: number;
  flags: string[]; ability: AbilityDef | null; evolvesTo: number[];
  // derived at load
  flies?: boolean; aquatic?: boolean; fireproof?: boolean; coldResistant?: boolean; desertAdapted?: boolean;
}
export interface FoodDef { id: number; key: string; biome: string | null; xp: number; plant: boolean }
export interface AnimalDB { version: number; xpByTier: Record<string, number>; biomes: string[]; foods: FoodDef[]; animals: AnimalDef[] }

export const enum EntityKind { Animal = 0, Food = 1 }
export const enum EntityFlag { Boosting = 1, Diving = 2, Hardened = 4, Flying = 8, Dueling = 16, Bot = 32 }
