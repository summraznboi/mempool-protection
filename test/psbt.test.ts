import * as ecc from "tiny-secp256k1";
import * as bitcoin from "bitcoinjs-lib";
import { ECPairFactory } from "ecpair";
import { describe, expect, it } from "vitest";
import {
  createProtectedListingFlow,
  MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
} from "../src/index.js";

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

type FundingInputType = "p2sh-p2wpkh" | "p2wpkh" | "p2tr";

const GAS_FEE_FLOOR_CASES: readonly {
  inscriptionType: FundingInputType;
  gasType: FundingInputType;
  expectedMinGasFundingSats: number;
}[] = [
  {
    inscriptionType: "p2sh-p2wpkh",
    gasType: "p2sh-p2wpkh",
    expectedMinGasFundingSats: 24,
  },
  {
    inscriptionType: "p2sh-p2wpkh",
    gasType: "p2wpkh",
    expectedMinGasFundingSats: 22,
  },
  {
    inscriptionType: "p2sh-p2wpkh",
    gasType: "p2tr",
    expectedMinGasFundingSats: 21,
  },
  {
    inscriptionType: "p2wpkh",
    gasType: "p2sh-p2wpkh",
    expectedMinGasFundingSats: 22,
  },
  {
    inscriptionType: "p2wpkh",
    gasType: "p2wpkh",
    expectedMinGasFundingSats: 19,
  },
  {
    inscriptionType: "p2wpkh",
    gasType: "p2tr",
    expectedMinGasFundingSats: 18,
  },
  {
    inscriptionType: "p2tr",
    gasType: "p2sh-p2wpkh",
    expectedMinGasFundingSats: 21,
  },
  {
    inscriptionType: "p2tr",
    gasType: "p2wpkh",
    expectedMinGasFundingSats: 18,
  },
  {
    inscriptionType: "p2tr",
    gasType: "p2tr",
    expectedMinGasFundingSats: 17,
  },
];

function buildFundingInput(params: {
  type: FundingInputType;
  network: bitcoin.Network;
  pubkey: Buffer;
  txid: string;
  vout: number;
  value: number;
  tapInternalKey?: Buffer;
}) {
  const { type, network, pubkey, txid, vout, value, tapInternalKey } = params;

  if (type === "p2wpkh") {
    const payment = bitcoin.payments.p2wpkh({ pubkey, network });
    if (!payment.output) {
      throw new Error("Failed to build p2wpkh input template.");
    }
    return {
      txid,
      vout,
      value,
      witnessUtxo: {
        script: payment.output,
        value,
      },
    };
  }

  if (type === "p2tr") {
    const payment = bitcoin.payments.p2tr({
      internalPubkey: pubkey.subarray(1, 33),
      network,
    });
    if (!payment.output) {
      throw new Error("Failed to build p2tr input template.");
    }
    return {
      txid,
      vout,
      value,
      witnessUtxo: {
        script: payment.output,
        value,
      },
      tapInternalKey,
    };
  }

  const redeem = bitcoin.payments.p2wpkh({ pubkey, network });
  const wrapped = bitcoin.payments.p2sh({ redeem, network });
  if (!redeem.output || !wrapped.output) {
    throw new Error("Failed to build p2sh-p2wpkh input template.");
  }
  return {
    txid,
    vout,
    value,
    witnessUtxo: {
      script: wrapped.output,
      value,
    },
    redeemScript: redeem.output,
  };
}

describe("createProtectedListingFlow", () => {
  it("uses configured multisigTaprootInternalPubKey for the lock output key spend", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const customInternalKeyOwner = ECPair.fromPrivateKey(Buffer.alloc(32, 11));
    const sellerPubKey = Buffer.from(seller.publicKey);
    const customInternalPubKey = Buffer.from(customInternalKeyOwner.publicKey);

    const sellerFunding = bitcoin.payments.p2wpkh({
      pubkey: sellerPubKey,
      network,
    });
    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: sellerPubKey,
      network,
    });
    if (!sellerFunding.output || !sellerPayout.address) {
      throw new Error("Failed to derive payment templates for test.");
    }

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: {
        txid: "aa".repeat(32),
        vout: 0,
        value: MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
        witnessUtxo: {
          script: sellerFunding.output,
          value: MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
        },
      },
      sellerPubKey,
      marketplacePubKey: Buffer.from(marketplace.publicKey),
      multisigTaprootInternalPubKey: customInternalPubKey,
      committedOutput: {
        address: sellerPayout.address,
        value: 330,
      },
      marketFeeRateBps: 0,
    });

    expect(flow.multisig.internalPubkey).toEqual(customInternalPubKey.subarray(1, 33));
    expect(flow.salePsbt.data.inputs[0].tapInternalKey).toEqual(
      customInternalPubKey.subarray(1, 33),
    );
    expect(flow.multisig.internalPubkey).not.toEqual(sellerPubKey.subarray(1, 33));
  });

  it("defaults multisig key spend pubkey to inscriptionInput.tapInternalKey when inscription input is taproot", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const taprootFundingOwner = ECPair.fromPrivateKey(Buffer.alloc(32, 12));
    const sellerPubKey = Buffer.from(seller.publicKey);
    const taprootInternalKey = Buffer.from(taprootFundingOwner.publicKey).subarray(1, 33);

    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: sellerPubKey,
      network,
    });
    if (!sellerPayout.address) {
      throw new Error("Failed to derive seller payout address.");
    }

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: buildFundingInput({
        type: "p2tr",
        network,
        pubkey: Buffer.from(taprootFundingOwner.publicKey),
        txid: "bb".repeat(32),
        vout: 0,
        value: MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
        tapInternalKey: taprootInternalKey,
      }),
      sellerPubKey,
      marketplacePubKey: Buffer.from(marketplace.publicKey),
      committedOutput: {
        address: sellerPayout.address,
        value: 330,
      },
      marketFeeRateBps: 0,
    });

    expect(flow.multisig.internalPubkey).toEqual(taprootInternalKey);
  });

  it("defaults multisig key spend pubkey to gasFundingInput.tapInternalKey when gas input is taproot", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const taprootGasOwner = ECPair.fromPrivateKey(Buffer.alloc(32, 13));
    const sellerPubKey = Buffer.from(seller.publicKey);
    const taprootInternalKey = Buffer.from(taprootGasOwner.publicKey).subarray(1, 33);

    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: sellerPubKey,
      network,
    });
    if (!sellerPayout.address) {
      throw new Error("Failed to derive seller payout address.");
    }

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: buildFundingInput({
        type: "p2wpkh",
        network,
        pubkey: sellerPubKey,
        txid: "cc".repeat(32),
        vout: 0,
        value: 342,
      }),
      gasFundingInput: buildFundingInput({
        type: "p2tr",
        network,
        pubkey: Buffer.from(taprootGasOwner.publicKey),
        txid: "dd".repeat(32),
        vout: 1,
        value: 50,
        tapInternalKey: taprootInternalKey,
      }),
      sellerPubKey,
      marketplacePubKey: Buffer.from(marketplace.publicKey),
      committedOutput: {
        address: sellerPayout.address,
        value: 330,
      },
      marketFeeRateBps: 0,
    });

    expect(flow.multisig.internalPubkey).toEqual(taprootInternalKey);
  });

  it("builds lock + sale psbts with only required params for self-funded inputs", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const sellerFunding = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(seller.publicKey),
      network,
    });

    if (!sellerFunding.output) {
      throw new Error("Failed to derive seller funding script.");
    }
    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(seller.publicKey),
      network,
    });
    if (!sellerPayout.address) {
      throw new Error("Failed to derive seller payout address.");
    }

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: {
        txid: "00".repeat(32),
        vout: 0,
        value: MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
        witnessUtxo: {
          script: sellerFunding.output,
          value: MIN_SELF_FUNDED_LOCKING_INPUT_SATS,
        },
      },
      sellerPubKey: Buffer.from(seller.publicKey),
      marketplacePubKey: Buffer.from(marketplace.publicKey),
      committedOutput: {
        address: sellerPayout.address,
        value: 330,
      },
      marketFeeRateBps: 0,
    });

    expect(flow.lockingPsbt.txInputs).toHaveLength(1);
    expect(flow.lockingPsbt.txOutputs).toHaveLength(1);
    expect(flow.lockedValueSats).toBe(330);
    expect(flow.salePsbt.txInputs).toHaveLength(1);
    expect(flow.salePsbt.txOutputs).toHaveLength(1);
  });

  it("requires gasFundingInput when inscription input is below 343 sats", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const sellerFunding = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(seller.publicKey),
      network,
    });

    if (!sellerFunding.output) {
      throw new Error("Failed to derive seller funding script.");
    }
    const sellerFundingOutput = sellerFunding.output;

    expect(() =>
      createProtectedListingFlow({
        network,
        inscriptionInput: {
          txid: "00".repeat(32),
          vout: 0,
          value: 342,
          witnessUtxo: {
            script: sellerFundingOutput,
            value: 342,
          },
        },
        sellerPubKey: Buffer.from(seller.publicKey),
        marketplacePubKey: Buffer.from(marketplace.publicKey),
        committedOutput: {
          address: "tb1q2wx4v6l4f8v8hzzg2lravq8xg27r6d9q2jce5a",
          value: 330,
        },
        marketFeeRateBps: 0,
      }),
    ).toThrowError(/requires gasFundingInput/i);
  });

  it.each(GAS_FEE_FLOOR_CASES)(
    "enforces gasFundingInput minimum for inscription=$inscriptionType and gas=$gasType",
    ({ inscriptionType, gasType, expectedMinGasFundingSats }) => {
      const network = bitcoin.networks.testnet;
      const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 9));
      const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 10));
      const sellerPubKey = Buffer.from(seller.publicKey);
      const marketplacePubKey = Buffer.from(marketplace.publicKey);

      const sellerPayout = bitcoin.payments.p2wpkh({
        pubkey: sellerPubKey,
        network,
      });
      if (!sellerPayout.address) {
        throw new Error("Failed to derive seller payout address.");
      }
      const sellerPayoutAddress = sellerPayout.address;

      const minimumGasFundingSats = expectedMinGasFundingSats;

      expect(() =>
        createProtectedListingFlow({
          network,
          inscriptionInput: buildFundingInput({
            type: inscriptionType,
            network,
            pubkey: sellerPubKey,
            txid: "10".repeat(32),
            vout: 0,
            value: 342,
          }),
          gasFundingInput: buildFundingInput({
            type: gasType,
            network,
            pubkey: sellerPubKey,
            txid: "11".repeat(32),
            vout: 1,
            value: minimumGasFundingSats - 1,
          }),
          sellerPubKey,
          marketplacePubKey,
          committedOutput: {
            address: sellerPayoutAddress,
            value: 330,
          },
          marketFeeRateBps: 0,
        }),
      ).toThrowError(new RegExp(`at least ${minimumGasFundingSats} sats`));

      const flow = createProtectedListingFlow({
        network,
        inscriptionInput: buildFundingInput({
          type: inscriptionType,
          network,
          pubkey: sellerPubKey,
          txid: "12".repeat(32),
          vout: 0,
          value: 342,
        }),
        gasFundingInput: buildFundingInput({
          type: gasType,
          network,
          pubkey: sellerPubKey,
          txid: "13".repeat(32),
          vout: 1,
          value: minimumGasFundingSats,
        }),
        sellerPubKey,
        marketplacePubKey,
        committedOutput: {
          address: sellerPayoutAddress,
          value: 330,
        },
        marketFeeRateBps: 0,
      });

      expect(flow.lockingPsbt.txInputs).toHaveLength(2);
      expect(flow.lockedValueSats).toBe(342 + minimumGasFundingSats - 13);
    },
  );

  it("allows overriding minRelayFeeRateSatPerVb for gas funding minimum", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 9));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 10));
    const sellerPubKey = Buffer.from(seller.publicKey);
    const marketplacePubKey = Buffer.from(marketplace.publicKey);

    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: sellerPubKey,
      network,
    });
    if (!sellerPayout.address) {
      throw new Error("Failed to derive seller payout address.");
    }
    const sellerPayoutAddress = sellerPayout.address;

    const customMinRelayFeeRateSatPerVb = 0.2;
    const expectedMinGasFundingSats = 38; // Math.ceil(187.0 vbytes * 0.2)

    expect(() =>
      createProtectedListingFlow({
        network,
        inscriptionInput: buildFundingInput({
          type: "p2wpkh",
          network,
          pubkey: sellerPubKey,
          txid: "14".repeat(32),
          vout: 0,
          value: 342,
        }),
        gasFundingInput: buildFundingInput({
          type: "p2wpkh",
          network,
          pubkey: sellerPubKey,
          txid: "15".repeat(32),
          vout: 1,
          value: expectedMinGasFundingSats - 1,
        }),
        minRelayFeeRateSatPerVb: customMinRelayFeeRateSatPerVb,
        sellerPubKey,
        marketplacePubKey,
        committedOutput: {
          address: sellerPayoutAddress,
          value: 330,
        },
        marketFeeRateBps: 0,
      }),
    ).toThrowError(new RegExp(`at least ${expectedMinGasFundingSats} sats`));

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: buildFundingInput({
        type: "p2wpkh",
        network,
        pubkey: sellerPubKey,
        txid: "16".repeat(32),
        vout: 0,
        value: 342,
      }),
      gasFundingInput: buildFundingInput({
        type: "p2wpkh",
        network,
        pubkey: sellerPubKey,
        txid: "17".repeat(32),
        vout: 1,
        value: expectedMinGasFundingSats,
      }),
      minRelayFeeRateSatPerVb: customMinRelayFeeRateSatPerVb,
      sellerPubKey,
      marketplacePubKey,
      committedOutput: {
        address: sellerPayoutAddress,
        value: 330,
      },
      marketFeeRateBps: 0,
    });

    expect(flow.lockingPsbt.txInputs).toHaveLength(2);
    expect(flow.lockedValueSats).toBe(342 + expectedMinGasFundingSats - 13);
  });

  it("supports optional sale extras and optional in-function signing", () => {
    const network = bitcoin.networks.testnet;
    const seller = ECPair.fromPrivateKey(Buffer.alloc(32, 1));
    const marketplace = ECPair.fromPrivateKey(Buffer.alloc(32, 2));
    const buyer = ECPair.fromPrivateKey(Buffer.alloc(32, 3));

    const sellerFunding = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(seller.publicKey),
      network,
    });
    const buyerFunding = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(buyer.publicKey),
      network,
    });
    const sellerPayout = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(seller.publicKey),
      network,
    });
    const buyerReceive = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(buyer.publicKey),
      network,
    });
    const buyerChange = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(buyer.publicKey),
      network,
    });
    const marketplaceFee = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(marketplace.publicKey),
      network,
    });

    if (
      !sellerFunding.output ||
      !buyerFunding.output ||
      !sellerPayout.address ||
      !buyerReceive.address ||
      !buyerChange.address ||
      !marketplaceFee.address
    ) {
      throw new Error("Failed to derive payment templates for test.");
    }

    const flow = createProtectedListingFlow({
      network,
      inscriptionInput: {
        txid: "00".repeat(32),
        vout: 0,
        value: 342,
        witnessUtxo: {
          script: sellerFunding.output,
          value: 342,
        },
      },
      gasFundingInput: {
        txid: "ff".repeat(32),
        vout: 1,
        value: 50,
        witnessUtxo: {
          script: sellerFunding.output,
          value: 50,
        },
      },
      sellerPubKey: Buffer.from(seller.publicKey),
      marketplacePubKey: Buffer.from(marketplace.publicKey),
      committedOutput: {
        address: sellerPayout.address,
        value: 700,
      },
      marketFeeRateBps: 250,
      marketFeeAddress: marketplaceFee.address,
      prefundingReclaimAddress: sellerPayout.address,
      saleAdditionalInputs: [
        {
          txid: "11".repeat(32),
          vout: 1,
          value: 1000,
          witnessUtxo: {
            script: buyerFunding.output,
            value: 1000,
          },
        },
      ],
      saleAdditionalOutputs: [
        {
          address: buyerReceive.address,
          value: 330,
        },
        {
          address: buyerChange.address,
          value: 250,
        },
      ],
      signers: {
        seller,
        marketplace,
      },
    });

    expect(flow.marketFeeSats).toBe(17);
    expect(flow.prefundingReclaimSats).toBe(37);

    flow.salePsbt.signInput(1, buyer);
    flow.salePsbt.finalizeInput(1);
    const tx = flow.salePsbt.extractTransaction();

    expect(tx.ins).toHaveLength(2);
    expect(tx.outs).toHaveLength(5);
    expect(tx.ins[0].witness.length).toBeGreaterThanOrEqual(4);
  });
});
