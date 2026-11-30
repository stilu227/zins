import { decodeFunctionData } from "viem";
import { hexToUtf8 } from "./protocol.mjs";

export const endpointSendAbi = [
  {
    type: "function",
    name: "send",
    stateMutability: "payable",
    inputs: [
      {
        name: "_params",
        type: "tuple",
        components: [
          { name: "dstEid", type: "uint32" },
          { name: "receiver", type: "bytes32" },
          { name: "message", type: "bytes" },
          { name: "options", type: "bytes" },
          { name: "payInLzToken", type: "bool" },
        ],
      },
      { name: "_refundAddress", type: "address" },
    ],
    outputs: [
      {
        name: "receipt",
        type: "tuple",
        components: [
          { name: "guid", type: "bytes32" },
          { name: "nonce", type: "uint64" },
          {
            name: "fee",
            type: "tuple",
            components: [
              { name: "nativeFee", type: "uint256" },
              { name: "lzTokenFee", type: "uint256" },
            ],
          },
        ],
      },
    ],
  },
];

function asHex(value) {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) {
    let hex = "0x";
    for (const byte of value) hex += byte.toString(16).padStart(2, "0");
    return hex;
  }
  return null;
}

export function decodeEndpointSend(input) {
  if (typeof input !== "string" || !input.startsWith("0x") || input.length < 10) return null;
  try {
    const decoded = decodeFunctionData({ abi: endpointSendAbi, data: input });
    if (decoded.functionName !== "send") return null;
    const params = decoded.args[0];
    const dstEid = Number(params.dstEid ?? params[0]);
    const messageHex = asHex(params.message ?? params[2]);
    if (!messageHex) return null;
    const messageText = hexToUtf8(messageHex);
    if (messageText == null) return null;
    return { dstEid, messageText };
  } catch {
    return null;
  }
}
