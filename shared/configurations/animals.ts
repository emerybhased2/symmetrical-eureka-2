import type { AnimalDB, AnimalDef } from "../types";

/** Indexes the JSON database and derives boolean flags. Pass the parsed animals.json. */
export function loadAnimalDB(raw: AnimalDB) {
  const byId: (AnimalDef | undefined)[] = [];
  for (const a of raw.animals) {
    a.flies = a.flags.includes("flies");
    a.aquatic = a.flags.includes("aquatic");
    a.fireproof = a.flags.includes("fireproof");
    a.coldResistant = a.flags.includes("coldResistant");
    a.desertAdapted = a.flags.includes("desertAdapted");
    byId[a.id] = a;
  }
  return {
    raw, byId,
    animals: raw.animals,
    foods: raw.foods,
    get(id: number): AnimalDef { const a = byId[id]; if (!a) throw new Error("bad animal id " + id); return a; },
    startAnimals: raw.animals.filter(a => a.tier === 1),
  };
}
export type AnimalDBIndex = ReturnType<typeof loadAnimalDB>;
