# mempool-sniping-protection

TypeScript library for building mempool-sniping-protected ordinals listings with one function.

## Install

```bash
npm install mempool-sniping-protection
```

## API

The package intentionally exports a single workflow function:

- `createProtectedListingFlow(params)`

It builds:

1. lock transaction PSBT (seller inscription UTXO -> 2-of-2 multisig)
2. protected sale PSBT (spend locked UTXO with required sighash model)

## Minimal Example

```ts
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { createProtectedListingFlow } from "mempool-sniping-protection";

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
- `minRelayFeeRateSatPerVb`: optional relay floor used for gas-funding minimum calculation; defaults to `0.1`
- `marketFeeAddress`: required only if `marketFeeRateBps > 0`
- `marketFeeBasisSats`: if fee basis differs from `committedOutput.value`
- `prefundingReclaimAddress`: include only if prefunding should be reclaimed in sale tx
- `saleAdditionalInputs`: include only if sale tx needs additional inputs
- `saleAdditionalOutputs`: include only if sale tx needs additional outputs
- `signers`: include only if the function should also sign (and optionally finalize) seller multisig input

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
- The library builds/signs PSBTs but does not broadcast transactions.
