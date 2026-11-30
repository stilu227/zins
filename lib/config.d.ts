export interface ZinsConfig {
  rpcUrl: string;
  startBlock: number;
  explorerBaseUrl: string;
  treasury: string;
  treasuryConfigured: boolean;
  mintPriceWei: string;
  batch: number;
  redisUrl: string;
  redisToken: string;
  demo: boolean;
  chainId: number;
  endpoint: string;
}

export function loadConfig(env?: NodeJS.ProcessEnv): ZinsConfig;
