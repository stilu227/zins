export interface ZinsConfig {
  rpcUrl: string;
  startBlock: number;
  explorerBaseUrl: string;
  treasury: string;
  treasuryConfigured: boolean;
  mintPriceWei: string;
  batch: number;
  cancelDelay: number;
  minLot: string;
  redisUrl: string;
  redisToken: string;
  chainId: number;
  endpoint: string;
}

export function loadConfig(env?: NodeJS.ProcessEnv): ZinsConfig;
