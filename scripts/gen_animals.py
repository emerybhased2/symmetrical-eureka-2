#!/usr/bin/env python3
"""Generates shared/configurations/animals.json (data-driven animal + evolution database)."""
import json
from pathlib import Path

XP = {1: 0, 2: 120, 3: 400, 4: 1000, 5: 2500, 6: 6000, 7: 14000, 8: 30000, 9: 60000}
# key, name, tier, line, flags, ability(kind,cooldown,duration), diet, evolvesTo(keys)
A = [
 ("mouse","Mouse",1,"land",[],None,"herbivore",["rabbit"]),
 ("rabbit","Rabbit",2,"land",[],("sprint",6,1.5),"herbivore",["deer","fox","turtle"]),
 ("deer","Deer",3,"land",[],("sprint",6,1.8),"herbivore",["boar","camel"]),
 ("fox","Fox",3,"land",[],("sprint",7,1.5),"omnivore",["wolf","penguin"]),
 ("boar","Boar",4,"land",[],("harden",9,2.5),"omnivore",["bear","salamander","moose"]),
 ("wolf","Wolf",4,"land",[],("roar",10,0.4),"carnivore",["lion","eagle"]),
 ("bear","Bear",5,"land",[],("roar",10,0.4),"omnivore",["rhino"]),
 ("eagle","Eagle",5,"land",["flies"],("sprint",7,1.5),"carnivore",["dragon"]),
 ("moose","Moose",5,"land",[],("sprint",8,1.5),"herbivore",["rhino"]),
 ("lion","Lion",6,"land",[],("sprint",8,1.6),"carnivore",["elephant"]),
 ("rhino","Rhino",7,"land",[],("harden",10,3),"herbivore",["elephant"]),
 ("elephant","Elephant",8,"land",[],("roar",12,0.5),"herbivore",["dragon"]),
 ("dragon","Dragon",9,"land",["flies","fireproof"],("roar",12,0.6),"carnivore",[]),
 # ocean
 ("turtle","Turtle",3,"ocean",["aquatic"],("harden",9,2.5),"herbivore",["pufferfish"]),
 ("pufferfish","Pufferfish",4,"ocean",["aquatic"],("harden",9,2.5),"omnivore",["octopus"]),
 ("octopus","Octopus",5,"ocean",["aquatic"],("dive",10,3),"carnivore",["shark"]),
 ("shark","Shark",6,"ocean",["aquatic"],("sprint",8,1.6),"carnivore",["orca"]),
 ("orca","Orca",7,"ocean",["aquatic"],("dive",10,3),"carnivore",["whale"]),
 ("whale","Whale",8,"ocean",["aquatic"],("roar",12,0.5),"omnivore",["kraken"]),
 ("kraken","Kraken",9,"ocean",["aquatic"],("dive",10,4),"carnivore",[]),
 # arctic
 ("penguin","Penguin",4,"arctic",["coldResistant"],("sprint",7,1.5),"omnivore",["seal"]),
 ("seal","Seal",5,"arctic",["coldResistant","aquatic"],("dive",10,3),"carnivore",["polar_bear"]),
 ("polar_bear","Polar Bear",6,"arctic",["coldResistant"],("roar",10,0.4),"carnivore",["walrus"]),
 ("walrus","Walrus",7,"arctic",["coldResistant"],("harden",10,3),"omnivore",["mammoth"]),
 ("mammoth","Mammoth",8,"arctic",["coldResistant"],("roar",12,0.5),"herbivore",["yeti"]),
 ("yeti","Yeti",9,"arctic",["coldResistant"],("roar",12,0.6),"carnivore",[]),
 # desert
 ("camel","Camel",4,"desert",["desertAdapted"],("sprint",8,1.5),"herbivore",["scorpion"]),
 ("scorpion","Scorpion",5,"desert",["desertAdapted"],("harden",9,2.5),"carnivore",["cobra"]),
 ("cobra","Cobra",6,"desert",["desertAdapted"],("sprint",7,1.5),"carnivore",["vulture"]),
 ("vulture","Vulture",7,"desert",["desertAdapted","flies"],("sprint",8,1.6),"carnivore",["sandwyrm"]),
 ("sandwyrm","Sandwyrm",9,"desert",["desertAdapted"],("dive",10,3),"carnivore",[]),
 # volcano
 ("salamander","Salamander",5,"volcano",["fireproof"],("sprint",7,1.5),"carnivore",["hellhound"]),
 ("hellhound","Hellhound",6,"volcano",["fireproof"],("roar",10,0.4),"carnivore",["phoenix"]),
 ("phoenix","Phoenix",7,"volcano",["fireproof","flies"],("sprint",8,1.6),"carnivore",["magma_golem"]),
 ("magma_golem","Magma Golem",8,"volcano",["fireproof"],("harden",10,3),"omnivore",["inferno_drake"]),
 ("inferno_drake","Inferno Drake",9,"volcano",["fireproof","flies"],("roar",12,0.6),"carnivore",[]),
]
ids = {a[0]: i + 1 for i, a in enumerate(A)}
out = []
for key, name, t, line, flags, ab, diet, evo in A:
    out.append({
        "id": ids[key], "key": key, "name": name, "tier": t, "line": line, "diet": diet,
        "xpRequired": XP[t],
        "radius": round(16 * 1.22 ** (t - 1), 1),
        "speed": round(215 - 9 * t, 1),
        "maxHp": round(40 * 1.35 ** (t - 1)),
        "bite": round(8 * 1.4 ** (t - 1), 1),
        "flags": flags,
        "ability": None if not ab else {"kind": ab[0], "cooldown": ab[1], "duration": ab[2]},
        "evolvesTo": [ids[k] for k in evo],
    })
for a in out:
    for e in a["evolvesTo"]:
        assert out[e - 1]["tier"] > a["tier"]
doc = {"version": 1, "xpByTier": XP,
       "biomes": ["ocean", "land", "arctic", "desert", "volcano"],
       "foods": [
         {"id": 0, "key": "berry", "biome": "land", "xp": 4, "plant": True},
         {"id": 1, "key": "algae", "biome": "ocean", "xp": 4, "plant": True},
         {"id": 2, "key": "frostfruit", "biome": "arctic", "xp": 5, "plant": True},
         {"id": 3, "key": "cactus_fruit", "biome": "desert", "xp": 5, "plant": True},
         {"id": 4, "key": "ember_fruit", "biome": "volcano", "xp": 6, "plant": True},
         {"id": 5, "key": "meat", "biome": None, "xp": 8, "plant": False}],
       "animals": out}
p = Path(__file__).resolve().parent.parent / "shared/configurations/animals.json"
p.write_text(json.dumps(doc, indent=1))
print(len(out), "animals ->", p)
