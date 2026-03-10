import { Transaction } from "bitcoinjs-lib";

export const TAPROOT_DUST_LIMIT_SATS = 330;
export const DEFAULT_LOCKING_TX_FEE_SATS = 13;
export const RBF_SEQUENCE = 0xfffffffd;
export const MIN_SELF_FUNDED_LOCKING_INPUT_SATS = 343;

export const SELLER_LISTING_SIGHASH_TYPE =
  Transaction.SIGHASH_SINGLE | Transaction.SIGHASH_ANYONECANPAY;
export const MARKETPLACE_LOCK_SIGHASH_TYPE = Transaction.SIGHASH_ALL;
