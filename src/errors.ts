export type ProtectionErrorCode =
  | "INVALID_UTXO_VALUE"
  | "INSUFFICIENT_UTXO_VALUE"
  | "MISSING_PSBT_OUTPUT"
  | "MISSING_GAS_FUNDING_INPUT"
  | "INVALID_MARKET_FEE_BPS"
  | "INVALID_RELAY_FEE_RATE"
  | "MISSING_REQUIRED_ADDRESS"
  | "INVALID_PUBKEY";

export class MempoolProtectionError extends Error {
  public readonly code: ProtectionErrorCode;

  public constructor(code: ProtectionErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "MempoolProtectionError";
  }
}
