import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const checkpoint = require("./checkpoint.json");

export function loadCheckpoint() {
  return checkpoint;
}

export function checkpointApplies(startBlock) {
  return startBlock > 0 && startBlock <= checkpoint.scannedThrough;
}

export function checkpointFloor(startBlock) {
  if (!checkpointApplies(startBlock)) return startBlock;
  return checkpoint.scannedThrough + 1;
}
