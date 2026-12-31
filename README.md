# XOPTIONS

The first options layer on X Layer: calls and puts on OKB, fully collateralized in one contract, settled by delivery.

Site: https://www.xoptions-xeno.com · Docs: https://www.xoptions-xeno.com/docs.html

## The contract

`chain/contracts/OptionsLayer.sol`, on X Layer (chain 196) at `0x820246095cbE54571758270513059AD5ca409D36`
(block 79969131). The address is also in `core/deployment.mjs` and at `/api/v1/contract`.

- A writer locks the whole collateral: OKB for a call, dollars (USD₮0 or USDT) for a put.
- A buyer pays the premium, which goes to the writer in the same transaction. The writer names it in OKB
  or in dollars; a premium in OKB travels with the buying call, so the buyer needs no dollar and no approval.
- Until expiry the holder may exercise: a call pays the strike in dollars and takes the OKB, a put delivers OKB and takes the dollars.
- After expiry, the writer takes back what nobody claimed.

Settlement is by delivery at the strike, so the contract reads no price feed. It has no owner, no fee, no pause and no upgrade. It has not been audited.

Anyone can check that the code at the address is what this source produces: the page and `GET /api/v1/contract` ask X Layer to run the published creation code in a call that sends nothing, and compare the result byte for byte with the code at the address.

### A wallet that only holds OKB

A call needs OKB and nothing else. A put locks dollars and a call is exercised with dollars, and the contract cannot take OKB in their place without a price feed. When the wallet is short of USD₮0, the page first swaps OKB for exactly the missing amount on the Uniswap v3 pool for WOKB and USD₮0 on X Layer (`core/swap.mjs`). The wallet signs that swap; the pool is a third party and no part of the contract.

## The post-quantum keeper

`chain/contracts/QuantumKeeper.sol`, on X Layer at `0x34AadFF85cfD5120C5A615Fa99fCB2141fec8A7f`, holds options behind a hash-based key instead of a wallet's key.

- The holder of an option names a keeper account, then hands the option to the keeper.
- Taking it out needs a Winternitz one-time signature over SHA-256 (67 values of 32 bytes), checked by the keeper itself, on the chain. Any wallet may carry the request; the signature fixes the receiver.
- Each release spends one key and names the next. One recovery code, made and kept in the browser, gives all the keys of an account.

It covers who may take a guarded option out. It does not change X Layer: the chain, the wallet that pays the gas, the writer's side of an option and the collateral keep the chain's usual signatures. No owner, no fee, no upgrade, no audit.

`core/wots.mjs` and `core/sha256.mjs` are the same signature in JavaScript, used by the page to sign and by the tests to check that both sides agree.

## What is here

| Folder | What it holds |
| --- | --- |
| `chain/` | The two contracts, their tests (Hardhat) and the deployment scripts |
| `core/` | Code shared by the page and the server: ABI codec, Black-Scholes, one-time signatures, network, deployment |
| `api/` | A read-only API without dependencies: prices, quotes, the book read from the chain |
| `site/` | The page: markets, the write desk, positions, live checks |
| `scripts/` | Publishing and the checks run against the published site |
| `test/` | Tests of the pricing and of the API |

The server holds no key and sends no transaction. Every transaction is signed by the user's own wallet.

## Run it

```
node --test test/                 # pricing and API
cd chain && npm install && npx hardhat test   # the contract
node api/serve.mjs                # the site and the API on http://localhost:8819
node scripts/check-live.mjs       # checks against the published site
```

## API

`GET /api/v1/health`, `/market`, `/quote?type=call&strike=100&days=7`, `/options`, `/options/{id}`, `/cover`, `/wallet?address=`, `/contract`, `/keeper`, `/keeper/account?id=`. No key. 240 requests a minute per address.

The model premium (Black-Scholes on the OKX spot price and 30 daily closes) is a reference: a writer may ask any premium, and the contract never reads the model.

## Limits

No audit. Prices come from one main public source, and the chain is read through public endpoints. Nothing here is financial advice.

## License

MIT
