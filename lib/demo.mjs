import {
  DEFAULT_MINT_PRICE_WEI,
  DEFAULT_TREASURY,
  ENDPOINT_V2,
  ZINS,
  applyTransaction,
  createState,
  deployOp,
  encodeInscription,
  inscriptionCalldata,
  lzsendOp,
  mintOp,
  projectState,
  transferOp,
} from "./protocol.mjs";

export const DEMO_TREASURY = DEFAULT_TREASURY;
export const DEMO_MINT_PRICE_WEI = DEFAULT_MINT_PRICE_WEI;

function addr(label) {
  let hex = "";
  let h = 2166136261;
  const seed = `lz20:${label}`;
  for (let round = 0; hex.length < 40; round++) {
    let x = h ^ (round + 1);
    for (let i = 0; i < seed.length; i++) {
      x ^= seed.charCodeAt(i);
      x = Math.imul(x, 16777619);
    }
    h = x >>> 0;
    hex += h.toString(16).padStart(8, "0");
  }
  return "0x" + hex.slice(0, 40);
}

export const actors = {
  deployer: addr("deployer"),
  whale: addr("whale"),
  alice: addr("alice"),
  bob: addr("bob"),
  carol: addr("carol"),
  dave: addr("dave"),
  eve: addr("eve"),
  frank: addr("frank"),
  remote: addr("remote"),
  inbound: addr("inbound"),
  ghost: addr("ghost"),
};

const crowd = [40, 25, 18, 12, 9, 7, 6, 5, 4, 4, 3, 3, 2, 2, 2, 1, 1, 1].map((mints, index) => ({
  address: addr(`crowd-${index}`),
  mints,
}));

export function demoContext() {
  return { treasury: DEMO_TREASURY, mintPriceWei: DEMO_MINT_PRICE_WEI };
}

export function demoTransactions() {
  const txs = [];
  let n = 0;
  const push = (partial) => {
    const index = n++;
    txs.push({
      hash: "0x" + (index + 1).toString(16).padStart(64, "0"),
      blockNumber: index + 1,
      transactionIndex: 0,
      status: "0x1",
      value: "0x0",
      input: "0x",
      ...partial,
    });
  };
  const mint = (from, { value = DEMO_MINT_PRICE_WEI, to = DEMO_TREASURY, amt = "1000", status = "0x1" } = {}) => {
    push({
      from,
      to,
      value,
      status,
      input: inscriptionCalldata(mintOp(ZINS.tick, amt)),
    });
  };

  push({
    from: actors.deployer,
    to: actors.deployer,
    value: "0x0",
    input: inscriptionCalldata(deployOp({ tick: ZINS.tick, max: ZINS.max, lim: ZINS.lim, dec: ZINS.dec })),
  });

  for (let i = 0; i < 2000; i++) mint(actors.whale);
  for (const holder of crowd) {
    for (let i = 0; i < holder.mints; i++) mint(holder.address);
  }

  mint(actors.alice);
  mint(actors.alice);
  mint(actors.bob);
  mint(actors.carol);

  push({
    from: actors.alice,
    to: actors.alice,
    input: inscriptionCalldata(transferOp({ tick: ZINS.tick, amt: "250", to: actors.bob })),
  });
  push({
    from: actors.carol,
    to: actors.carol,
    input: inscriptionCalldata(transferOp({ tick: ZINS.tick, amt: "100", to: actors.alice })),
  });
  push({
    from: actors.bob,
    to: actors.bob,
    input: inscriptionCalldata(transferOp({ tick: ZINS.tick, amt: "5000", to: actors.carol })),
  });

  mint(actors.dave, { value: "0x0" });
  mint(actors.eve, { to: actors.eve });
  mint(actors.frank, { amt: "1001" });
  push({
    from: actors.bob,
    to: actors.bob,
    value: DEMO_MINT_PRICE_WEI,
    input: inscriptionCalldata(transferOp({ tick: ZINS.tick, amt: "1", to: actors.alice })),
  });
  push({
    from: actors.ghost,
    to: DEMO_TREASURY,
    value: DEMO_MINT_PRICE_WEI,
    status: "0x0",
    input: inscriptionCalldata(mintOp(ZINS.tick, "1000")),
  });

  push({
    from: actors.alice,
    to: ENDPOINT_V2,
    lz: {
      dstEid: 30101,
      messageText: encodeInscription(lzsendOp({ tick: ZINS.tick, amt: "500", to: actors.remote })),
    },
  });
  push({
    from: actors.remote,
    to: ENDPOINT_V2,
    inbound: {
      srcEid: 30101,
      verified: true,
      messageText: encodeInscription(lzsendOp({ tick: ZINS.tick, amt: "2000", to: actors.inbound })),
    },
  });

  return txs;
}

let demoCache = null;

export function buildDemo() {
  if (demoCache) return demoCache;
  const state = createState();
  const ctx = demoContext();
  for (const tx of demoTransactions()) applyTransaction(state, tx, ctx);
  demoCache = { state, view: projectState(state), actors, treasury: DEMO_TREASURY };
  return demoCache;
}
