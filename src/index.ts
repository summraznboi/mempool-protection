import { Buffer } from "node:buffer";
import { Psbt, Transaction, payments, script } from "bitcoinjs-lib";
import {
  DEFAULT_LOCKING_TX_FEE_SATS,
  MARKETPLACE_LOCK_SIGHASH_TYPE,
  MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
  RBF_SEQUENCE,
  SELLER_LISTING_SIGHASH_TYPE,
  TAPROOT_DUST_LIMIT_SATS,
} from "./constants.js";
import { MempoolProtectionError } from "./errors.js";
import type {
  CreateProtectedListingFlowParams,
  CreateProtectedListingFlowSigners,
  MultisigDescriptor,
  ProtectedListingFlow,
  SpendableInput,
} from "./types.js";

const DEFAULT_MIN_RELAY_FEE_RATE_SAT_PER_VB = 0.1;
const LOCKING_TX_OUTPUT_VBYTES = 43; // p2wsh
const LOCKING_TX_OVERHEAD_VBYTES = 10.5; // version/locktime/marker/flag/counts

type SupportedLockingInputType = "p2sh-p2wpkh" | "p2wpkh" | "p2tr";

const LOCKING_INPUT_VBYTES: Record<SupportedLockingInputType, number> = {
  "p2sh-p2wpkh": 91,
  p2wpkh: 67.75,
  p2tr: 57.5,
};

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new MempoolProtectionError(
      "INVALID_UTXO_VALUE",
      `${label} must be a non-negative integer; got ${value}`,
    );
  }
}

function assertCompressedPubKey(pubkey: Buffer, label: string): void {
  if (pubkey.length !== 33) {
    throw new MempoolProtectionError(
      "INVALID_PUBKEY",
      `${label} must be a 33-byte compressed public key; got ${pubkey.length} bytes.`,
    );
  }
}

function isP2wpkhScript(outputScript: Buffer): boolean {
  const chunks = script.decompile(outputScript);
  return (
    chunks?.length === 2 &&
    chunks[0] === script.OPS.OP_0 &&
    Buffer.isBuffer(chunks[1]) &&
    chunks[1].length === 20
  );
}

function isP2trScript(outputScript: Buffer): boolean {
  const chunks = script.decompile(outputScript);
  return (
    chunks?.length === 2 &&
    chunks[0] === script.OPS.OP_1 &&
    Buffer.isBuffer(chunks[1]) &&
    chunks[1].length === 32
  );
}

function isP2shScript(outputScript: Buffer): boolean {
  const chunks = script.decompile(outputScript);
  return (
    chunks?.length === 3 &&
    chunks[0] === script.OPS.OP_HASH160 &&
    Buffer.isBuffer(chunks[1]) &&
    chunks[1].length === 20 &&
    chunks[2] === script.OPS.OP_EQUAL
  );
}

function detectSupportedLockingInputType(
  input: SpendableInput,
  label: string,
): SupportedLockingInputType {
  const outputScript = input.witnessUtxo.script;
  if (isP2wpkhScript(outputScript)) {
    return "p2wpkh";
  }
  if (isP2trScript(outputScript)) {
    return "p2tr";
  }
  if (isP2shScript(outputScript)) {
    if (!input.redeemScript || !isP2wpkhScript(input.redeemScript)) {
      throw new MempoolProtectionError(
        "INVALID_UTXO_VALUE",
        `${label} wrapped segwit input must provide a p2wpkh redeemScript.`,
      );
    }
    return "p2sh-p2wpkh";
  }

  throw new MempoolProtectionError(
    "INVALID_UTXO_VALUE",
    `${label} must be wrapped segwit (p2sh-p2wpkh), native segwit (p2wpkh), or taproot (p2tr).`,
  );
}

function estimateLockingTxVbytes(inputTypes: readonly SupportedLockingInputType[]): number {
  const inputsVbytes = inputTypes.reduce(
    (total, inputType) => total + LOCKING_INPUT_VBYTES[inputType],
    0,
  );
  return Math.ceil(
    LOCKING_TX_OVERHEAD_VBYTES + LOCKING_TX_OUTPUT_VBYTES + inputsVbytes,
  );
}

function addSpendableInput(psbt: Psbt, input: SpendableInput, sequence?: number): void {
  const psbtInput: Parameters<Psbt["addInput"]>[0] = {
    hash: input.txid,
    index: input.vout,
    witnessUtxo: input.witnessUtxo,
    sequence: sequence ?? input.sequence,
  };

  if (input.nonWitnessUtxo) {
    psbtInput.nonWitnessUtxo = input.nonWitnessUtxo;
  }
  if (input.redeemScript) {
    psbtInput.redeemScript = input.redeemScript;
  }
  if (input.witnessScript) {
    psbtInput.witnessScript = input.witnessScript;
  }

  psbt.addInput(psbtInput);
}

function createMarketplaceMultisig(
  network: CreateProtectedListingFlowParams["network"],
  sellerPubKey: Buffer,
  marketplacePubKey: Buffer,
): MultisigDescriptor {
  assertCompressedPubKey(sellerPubKey, "sellerPubKey");
  assertCompressedPubKey(marketplacePubKey, "marketplacePubKey");

  const pubkeys = [sellerPubKey, marketplacePubKey].sort(Buffer.compare);

  const p2ms = payments.p2ms({
    m: 2,
    pubkeys: pubkeys as [Buffer, Buffer],
    network,
  });
  const p2wsh = payments.p2wsh({
    redeem: p2ms,
    network,
  });

  if (!p2wsh.address || !p2wsh.output || !p2ms.output) {
    throw new Error("Unable to derive 2-of-2 multisig payment details.");
  }

  return {
    address: p2wsh.address,
    outputScript: p2wsh.output,
    witnessScript: p2ms.output,
    pubkeys: [pubkeys[0], pubkeys[1]],
  };
}

function deriveLockedUtxoFromUnsignedPsbt(psbt: Psbt): {
  txid: string;
  vout: number;
  value: number;
} {
  const tx = Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  const output = tx.outs[0];
  if (!output) {
    throw new MempoolProtectionError(
      "MISSING_PSBT_OUTPUT",
      "No output found at index 0 in unsigned locking transaction.",
    );
  }

  return {
    txid: tx.getId(),
    vout: 0,
    value: output.value,
  };
}

function buildPartialSignature(
  psbt: Psbt,
  inputIndex: number,
  sighashType: number,
  signer: CreateProtectedListingFlowSigners["seller"],
): { pubkey: Buffer; signature: Buffer } {
  const input = psbt.data.inputs[inputIndex];
  const witnessUtxo = input.witnessUtxo;
  const witnessScript = input.witnessScript;

  if (!witnessUtxo || !witnessScript) {
    throw new Error(
      `Input ${inputIndex} must include witnessUtxo and witnessScript for multisig signing.`,
    );
  }

  const unsignedTx = Transaction.fromBuffer(
    psbt.data.globalMap.unsignedTx.toBuffer(),
  );
  const sigHash = unsignedTx.hashForWitnessV0(
    inputIndex,
    witnessScript,
    witnessUtxo.value,
    sighashType,
  );
  const rawSig = signer.sign(sigHash);

  return {
    pubkey: signer.publicKey,
    signature: script.signature.encode(rawSig, sighashType),
  };
}

export function createProtectedListingFlow(
  params: CreateProtectedListingFlowParams,
): ProtectedListingFlow {
  const {
    network,
    inscriptionInput,
    gasFundingInput,
    minRelayFeeRateSatPerVb = DEFAULT_MIN_RELAY_FEE_RATE_SAT_PER_VB,
    sellerPubKey,
    marketplacePubKey,
    committedOutput,
    marketFeeRateBps,
    marketFeeAddress,
    marketFeeBasisSats = committedOutput.value,
    prefundingReclaimAddress,
    saleAdditionalInputs = [],
    saleAdditionalOutputs = [],
    signers,
  } = params;

  if (
    !Number.isInteger(marketFeeRateBps) ||
    marketFeeRateBps < 0 ||
    marketFeeRateBps > 10000
  ) {
    throw new MempoolProtectionError(
      "INVALID_MARKET_FEE_BPS",
      `marketFeeRateBps must be an integer in [0, 10000]; got ${marketFeeRateBps}`,
    );
  }
  if (marketFeeRateBps > 0 && !marketFeeAddress) {
    throw new MempoolProtectionError(
      "MISSING_REQUIRED_ADDRESS",
      "marketFeeAddress is required when marketFeeRateBps is greater than zero.",
    );
  }
  if (
    typeof minRelayFeeRateSatPerVb !== "number" ||
    !Number.isFinite(minRelayFeeRateSatPerVb) ||
    minRelayFeeRateSatPerVb < 0
  ) {
    throw new MempoolProtectionError(
      "INVALID_RELAY_FEE_RATE",
      `minRelayFeeRateSatPerVb must be a finite number greater than or equal to zero; got ${minRelayFeeRateSatPerVb}.`,
    );
  }

  assertNonNegativeInteger(inscriptionInput.value, "inscriptionInput.value");
  assertNonNegativeInteger(committedOutput.value, "committedOutput.value");
  assertNonNegativeInteger(marketFeeBasisSats, "marketFeeBasisSats");

  const requiresGasFundingInput =
    inscriptionInput.value < MIN_SELF_FUNDED_LOCKING_INPUT_SATS;
  if (requiresGasFundingInput && !gasFundingInput) {
    throw new MempoolProtectionError(
      "MISSING_GAS_FUNDING_INPUT",
      `Inscription input ${inscriptionInput.value} sats is below ${MIN_SELF_FUNDED_LOCKING_INPUT_SATS} sats and requires gasFundingInput.`,
    );
  }
  if (gasFundingInput) {
    assertNonNegativeInteger(gasFundingInput.value, "gasFundingInput.value");
    const lockingInputTypes = [
      detectSupportedLockingInputType(inscriptionInput, "inscriptionInput"),
      detectSupportedLockingInputType(gasFundingInput, "gasFundingInput"),
    ];
    const lockingTxVbytes = estimateLockingTxVbytes(lockingInputTypes);
    const minimumGasFundingSats = Math.ceil(
      lockingTxVbytes * minRelayFeeRateSatPerVb,
    );

    if (gasFundingInput.value < minimumGasFundingSats) {
      throw new MempoolProtectionError(
        "INSUFFICIENT_UTXO_VALUE",
        `gasFundingInput requires at least ${minimumGasFundingSats} sats (Math.ceil(${lockingTxVbytes} * ${minRelayFeeRateSatPerVb})).`,
      );
    }
  }
  for (const input of saleAdditionalInputs) {
    assertNonNegativeInteger(input.value, "saleAdditionalInputs[].value");
  }
  for (const output of saleAdditionalOutputs) {
    assertNonNegativeInteger(output.value, "saleAdditionalOutputs[].value");
  }

  const multisig = createMarketplaceMultisig(
    network,
    sellerPubKey,
    marketplacePubKey,
  );
  const lockedValueSats =
    inscriptionInput.value +
    (gasFundingInput?.value ?? 0) -
    DEFAULT_LOCKING_TX_FEE_SATS;
  if (lockedValueSats < TAPROOT_DUST_LIMIT_SATS) {
    throw new MempoolProtectionError(
      "INSUFFICIENT_UTXO_VALUE",
      `Locking output would be ${lockedValueSats} sats, below dust limit ${TAPROOT_DUST_LIMIT_SATS} sats.`,
    );
  }

  const lockingPsbt = new Psbt({ network });
  addSpendableInput(lockingPsbt, inscriptionInput, RBF_SEQUENCE);
  if (gasFundingInput) {
    addSpendableInput(lockingPsbt, gasFundingInput, RBF_SEQUENCE);
  }
  lockingPsbt.addOutput({
    address: multisig.address,
    value: lockedValueSats,
  });

  const plannedLockedUtxo = deriveLockedUtxoFromUnsignedPsbt(lockingPsbt);

  const salePsbt = new Psbt({ network });
  addSpendableInput(
    salePsbt,
    {
      txid: plannedLockedUtxo.txid,
      vout: plannedLockedUtxo.vout,
      value: plannedLockedUtxo.value,
      witnessUtxo: {
        script: multisig.outputScript,
        value: plannedLockedUtxo.value,
      },
      witnessScript: multisig.witnessScript,
    },
    RBF_SEQUENCE,
  );
  for (const input of saleAdditionalInputs) {
    addSpendableInput(salePsbt, input);
  }

  salePsbt.addOutput(committedOutput);
  for (const output of saleAdditionalOutputs) {
    salePsbt.addOutput(output);
  }

  const marketFeeSats = Math.floor((marketFeeBasisSats * marketFeeRateBps) / 10000);
  if (marketFeeSats > 0) {
    salePsbt.addOutput({
      address: marketFeeAddress as string,
      value: marketFeeSats,
    });
  }

  const prefundingValueSats = Math.max(0, lockedValueSats - inscriptionInput.value);
  const prefundingReclaimSats = prefundingReclaimAddress ? prefundingValueSats : 0;
  if (prefundingReclaimSats > 0) {
    salePsbt.addOutput({
      address: prefundingReclaimAddress as string,
      value: prefundingReclaimSats,
    });
  }

  if (signers) {
    const sellerPartialSig = buildPartialSignature(
      salePsbt,
      0,
      SELLER_LISTING_SIGHASH_TYPE,
      signers.seller,
    );
    const marketplacePartialSig = buildPartialSignature(
      salePsbt,
      0,
      MARKETPLACE_LOCK_SIGHASH_TYPE,
      signers.marketplace,
    );

    const existingPartialSig = salePsbt.data.inputs[0].partialSig ?? [];
    salePsbt.updateInput(0, {
      partialSig: [
        ...existingPartialSig,
        sellerPartialSig,
        marketplacePartialSig,
      ],
    });

    if (signers.finalizeSellerInput !== false) {
      salePsbt.finalizeInput(0);
    }
  }

  return {
    lockingPsbt,
    salePsbt,
    multisig,
    plannedLockedUtxo,
    lockedValueSats,
    marketFeeSats,
    prefundingReclaimSats,
  };
}

export {
  DEFAULT_LOCKING_TX_FEE_SATS,
  MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
  TAPROOT_DUST_LIMIT_SATS,
} from "./constants.js";
export { MempoolProtectionError } from "./errors.js";
export type {
  CreateProtectedListingFlowParams,
  CreateProtectedListingFlowSigners,
  LockedUtxoReference,
  MultisigDescriptor,
  ProtectedListingFlow,
  SpendableInput,
  TxOutput,
} from "./types.js";
