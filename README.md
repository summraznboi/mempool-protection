# mempool-protection

TypeScript library for building mempool-sniping-protected ordinals listings with one function.

## Install

```bash
npm install mempool-protection
```

## API

The package intentionally exports a single workflow function:

- `createProtectedListingFlow(params)`

It builds:

1. lock transaction PSBT (seller inscription UTXO -> taproot output with 2-of-2 script path)
2. protected sale PSBT (script-path spend of locked UTXO with required sighash model)

## Minimal Example

```ts
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { createProtectedListingFlow } from "mempool-protection";

bitcoin.initEccLib(ecc);

const network = bitcoin.networks.testnet;

const flow = createProtectedListingFlow({
  network,
  inscriptionInput: {
    txid: "00".repeat(32),
    vout: 0,
    value: 343,
    witnessUtxo: {
      script: Buffer.from("0014...hex...", "hex"),
      value: 343,
    },
  },
  sellerPubKey: Buffer.from("02...hex...", "hex"),
  marketplacePubKey: Buffer.from("03...hex...", "hex"),
  committedOutput: {
    address: "tb1q...",
    value: 330,
  },
  marketFeeRateBps: 0,
});

// flow.lockingPsbt
// flow.salePsbt
```

## Params

Required:

- `network`
- `inscriptionInput`
- `sellerPubKey`
- `marketplacePubKey`
- `committedOutput`
- `marketFeeRateBps`

Optional (only when needed):

- `gasFundingInput`: required only if `inscriptionInput.value < 343`; when present, minimum value is `Math.ceil(vbytes(tx1) * minRelayFeeRateSatPerVb)` and tx1 inputs are limited to wrapped segwit, native segwit, or taproot
  - for taproot funding inputs, you can include `tapInternalKey` on the input object (32-byte x-only or 33-byte compressed key)
- `minRelayFeeRateSatPerVb`: optional relay floor used for gas-funding minimum calculation; defaults to `0.1`
- `marketFeeAddress`: required only if `marketFeeRateBps > 0`
- `marketFeeBasisSats`: if fee basis differs from `committedOutput.value`
- `multisigTaprootInternalPubKey`: optional key-spend pubkey for the lock output taproot input (32-byte x-only or 33-byte compressed key)
  - default order when omitted: `inscriptionInput.tapInternalKey` (if inscription input is taproot), then `gasFundingInput.tapInternalKey` (if gas input is taproot), then `sellerPubKey`
- `prefundingReclaimAddress`: include only if prefunding should be reclaimed in sale tx
- `saleAdditionalInputs`: include only if sale tx needs additional inputs
- `saleAdditionalOutputs`: include only if sale tx needs additional outputs
- `signers`: include only if the function should also sign (and optionally finalize) seller multisig input
  - signers must support `signSchnorr` for taproot script-path signing

## Return value

`createProtectedListingFlow` returns:

- `lockingPsbt`
- `salePsbt`
- `multisig`
- `plannedLockedUtxo`
- `lockedValueSats`
- `marketFeeSats`
- `prefundingReclaimSats`

## Notes

- Default locking fee used by the function is `13 sats`.
- Sighash behavior for protected sale input is fixed:
  - seller: `SIGHASH_SINGLE | SIGHASH_ANYONECANPAY`
  - marketplace: `SIGHASH_ALL`
- Seller unilateral cancellation remains intact in both stages:
  - tx1 perspective: cancellation is trivial because seller controls the funding input(s) and can simply replace/cancel before confirmation.
  - tx2 perspective: the locked output is taproot and includes a key-spend path on the seller key (or configured `multisigTaprootInternalPubKey`), so seller can spend unilaterally without marketplace script-path cooperation.
- The library builds/signs PSBTs but does not broadcast transactions.
