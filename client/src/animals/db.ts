import raw from "../../../shared/configurations/animals.json";
import { loadAnimalDB } from "../../../shared/configurations/animals";
export const DB = loadAnimalDB(raw as any);
const LINE_HUE: Record<string, number> = { land: 95, ocean: 205, arctic: 190, desert: 40, volcano: 8 };
const LINE_SAT: Record<string, number> = { land: 45, ocean: 65, arctic: 35, desert: 60, volcano: 80 };
export function animalColor(id: number): [number, number, number] {
  const a = DB.get(id);
  const h = (LINE_HUE[a.line] + ((id * 37) % 30) - 15) / 360, s = LINE_SAT[a.line] / 100, l = 0.42 + (a.tier / 9) * 0.1;
  return hsl(h, s, l);
}
export function hsl(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}
export const FOOD_COLOR: [number, number, number][] = [[0.9, 0.2, 0.35], [0.2, 0.8, 0.5], [0.6, 0.85, 1], [0.95, 0.6, 0.3], [1, 0.45, 0.1], [0.85, 0.3, 0.3]];
