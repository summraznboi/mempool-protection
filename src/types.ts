import type { Buffer } from "node:buffer";
import type { Network, Psbt, Signer } from "bitcoinjs-lib";

export interface SpendableInput {
  txid: string;
  vout: number;
  value: number;
  witnessUtxo: {
    script: Buffer;
    value: number;
  };
  nonWitnessUtxo?: Buffer;
  redeemScript?: Buffer;
  witnessScript?: Buffer;
  sequence?: number;
}

export interface TxOutput {
  address: string;
  value: number;
}

export interface MultisigDescriptor {
  address: string;
  outputScript: Buffer;
  witnessScript: Buffer;
  pubkeys: [Buffer, Buffer];
}

export interface LockedUtxoReference {
  txid: string;
  vout: number;
  value: number;
}

export interface CreateProtectedListingFlowSigners {
  seller: Signer;
  marketplace: Signer;
  finalizeSellerInput?: boolean;
}

export interface CreateProtectedListingFlowParams {
  network: Network;
  inscriptionInput: SpendableInput;
  gasFundingInput?: SpendableInput;
  minRelayFeeRateSatPerVb?: number;
  sellerPubKey: Buffer;
  marketplacePubKey: Buffer;
  committedOutput: TxOutput;
  marketFeeRateBps: number;
  marketFeeAddress?: string;
  marketFeeBasisSats?: number;
  prefundingReclaimAddress?: string;
  saleAdditionalInputs?: readonly SpendableInput[];
  saleAdditionalOutputs?: readonly TxOutput[];
  signers?: CreateProtectedListingFlowSigners;
}

export interface ProtectedListingFlow {
  lockingPsbt: Psbt;
  salePsbt: Psbt;
  multisig: MultisigDescriptor;
  plannedLockedUtxo: LockedUtxoReference;
  lockedValueSats: number;
  marketFeeSats: number;
  prefundingReclaimSats: number;
}
