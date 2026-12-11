export const CFG = {
  worldSize: 6000,
  tileSize: 50,
  tickRate: 30,
  snapshotEvery: 2,        // ticks between snapshots -> 15 Hz
  interestRadius: 1100,    // spatial interest management radius (world units)
  maxNameLen: 16,
  accel: 7,                // velocity smoothing (1/s)
  turnRate: 9,             // rad/s
  sprintMul: 1.8,
  meterDrainPerSec: 8,     // % per second when the meter's hazard applies
  meterRefillPerSec: 25,
  hazardDmgPerSec: 0.12,   // fraction of maxHp per second when a meter is empty
  lavaDmgPerSec: 0.18,
  duelCountdown: 3,
  maxEntities: 4096,
} as const;
