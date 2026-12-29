# reBaseNoFees

A self-hosted client for the [reBase](https://github.com/rebasedag/rebase-protocol) SOL farm. It talks to the on-chain program directly, so you can:

- **Deposit at a 0% fee** instead of the 5% the website charges.
- **Harvest**: collect your reBase rewards while every lamport stays staked.
- **Compound**: collect rewards, sell them for SOL and stake the proceeds, in one transaction.
- **Automate** either one on a timer from your own machine.

Your keys never leave your machine. There is no backend, no custody and no contract of ours in the path. This project is unofficial and not affiliated with reBase.

## Why a 0% deposit is possible

The deposit fee is not enforced by the protocol. The farm's deposit instruction takes the fee as a parameter that the depositor picks, and the reBase docs say so:

> Depositors choose a fee from 0 to 500 basis points, payable only to the fixed fee recipient. The web integration uses 5%.
> ([docs/protocol.md](https://github.com/rebasedag/rebase-protocol/blob/main/docs/protocol.md), [programs/farm/README.md](https://github.com/rebasedag/rebase-protocol/blob/main/programs/farm/README.md))

The router program is immutable (its upgrade authority was removed), so this cannot change for the existing farm. Plenty of wallets already deposit this way. This client just makes it easy and careful.

Be aware of what the website's 5% pays for: it is split between the referrer, if any, and the pool that pays SOL to reBase stakers. Depositing at 0% opts out of funding both.

### There is no "claim" instruction

The farm only has two wallet instructions: deposit, and a full withdrawal that also mints your rewards. Through the website, collecting rewards therefore means unstaking everything and paying 5% again to get back in.

Harvest and compound do the same exit and re-entry, but inside a single atomic transaction with the re-deposit at 0%:

| Command | One transaction containing |
| --- | --- |
| `harvest` | withdraw everything, re-stake the identical principal at 0% |
| `compound` | withdraw everything, sell the minted rewards in the reBase / SOL pool, re-stake principal plus proceeds at 0% |

If any step fails, the whole transaction reverts and your stake is untouched.

Compound stakes the amount the swap is guaranteed to return. If the swap does better than that minimum, the difference stays in your wallet as SOL, and the few seconds of rewards that accrue between the quote and execution stay as reBase. Neither is lost. `deposit max` sweeps spare SOL into the stake whenever you like.

## Quick start

Requires Node.js 22 or newer.

```sh
git clone https://github.com/war2wigz/reBaseNoFees.git
cd reBaseNoFees
npm ci
npm run build
cp .env.example .env    # then set RPC_URL and KEYPAIR_PATH
```

Look before you touch anything. This needs no key:

```sh
node dist/cli.js status --wallet <your wallet address>
node dist/cli.js verify
```

Every command is a **dry run** unless you add `--send`. A dry run builds the real transaction, executes it in simulation against live chain state and prints exactly what would happen:

```text
$ node dist/cli.js compound
compound for <your wallet> at slot 487188550
  Rewards sold        0.242046 reBase
  Pool quote          0.00706858 SOL (2.01% below spot, pool fee included)
  Minimum accepted    0.006997895 SOL (1% slippage limit)
  reBase deposit fee  0 SOL
  Service fee         none
  Added to stake      0.006997895 SOL
  Staked after        63.235902701 SOL
  Simulation passed (69037 compute units)
Dry run only. Add --send to broadcast.
```

When the numbers look right:

```sh
node dist/cli.js deposit 1.5 --send      # stake 1.5 SOL at 0%
node dist/cli.js deposit max --send      # stake everything except the exit reserve
node dist/cli.js harvest --send          # mode A: collect reBase, keep SOL staked
node dist/cli.js compound --send         # mode B: collect, sell, re-stake
node dist/cli.js withdraw --send         # unstake everything
```

Start with a small amount and confirm the result on an explorer before trusting it with more.

### Auto-compound

```sh
node dist/cli.js auto --mode compound --interval 3600 --min-rewards 1 --send
```

This checks once an hour and compounds when at least 1 reBase has accrued. Use `--mode harvest` to collect without selling. Without `--send` it only simulates each cycle, which is a good way to watch it for a day first.

It is a plain long-running process. Run it under `systemd`, `pm2`, Docker or a cron job with `--once`. It needs a signing key on that machine, so:

- Use a **dedicated wallet** that holds only this position, never your main wallet.
- Lock down the key file (`chmod 600`) and the host. On AWS, keep the key in Secrets Manager or SSM Parameter Store and inject it as `PRIVATE_KEY`, not on disk or in the image.

Each compound sells rewards through the pool, which charges its swap fee (about 1 to 2%) on the rewards sold. Your principal is never swapped. Compounding more often than the rewards justify just pays more network fees.

## How it keeps you safe

- **Pinned, verified deployment.** Before building anything, the client checks it is on mainnet, that the router program is the pinned address and still has no upgrade authority, and that the farm, mint, fee wallet and pool match the published release. `verify` additionally hashes the full on-chain bytecode against reBase's release record. Any mismatch stops the run.
- **Simulate, then check the outcome.** Every transaction is executed in simulation first, and the result is compared with the plan: the stake balance must match to the lamport, and the wallet may not end with less reBase or SOL than promised. A plan that fails is never signed.
- **Atomic.** Exit, swap and re-stake are one transaction. There is no window in which your SOL sits unstaked.
- **Bounded swap.** The compound swap is quoted by simulating the real trade, then sent with an on-chain minimum output. It refuses to trade when pool fee plus price impact exceeds `MAX_SWAP_COST_BPS`.
- **No double spends.** A retry re-broadcasts the same signed bytes, so it cannot execute twice.
- **Small surface.** One runtime dependency (`@solana/web3.js`), pinned exactly. The few token and pool instructions are written out by hand and tested against real mainnet transactions.

## Risks you still carry

- This is unaudited software handling real funds. Read it, dry-run it, start small.
- reBase is a volatile token. Harvested rewards can lose value, and a compound sells at whatever the pool pays at that moment.
- The reBase router is immutable, but the Meteora DAMM v2 program that holds the pool is upgradeable by Meteora. A change there can break compounding. It cannot touch your stake, and `harvest` and `withdraw` do not use it.
- A swap can be sandwiched. Your loss is capped by the slippage limit and only applies to the rewards being sold.
- A key on a server can be stolen. That is why `auto` belongs on a dedicated wallet.
- The protocol's own risks (emission schedule, token price, program bugs) are unchanged by how you deposit.

## Operating a build for others

If you host this for other people, you can take an optional service fee. It is off by default, capped in code at 1%, applies only to new deposits and compounded proceeds (never to re-staked principal), and appears as its own line in every plan so it cannot be hidden:

```sh
SERVICE_FEE_BPS=100
SERVICE_FEE_WALLET=<your wallet>
```

Tell your users about it. A deployment that charges a fee should say so wherever it says "no fees".

## Use it as a library

Everything the CLI does is exported, so you can build your own bot or UI on top:

```ts
import { Connection, Keypair } from "@solana/web3.js";
import { checkPlan, preparePlan, sendPlan, verifyDeployment } from "rebase-nofees";

const connection = new Connection(process.env.RPC_URL!, "confirmed");
await verifyDeployment(connection);

const plan = await preparePlan(connection, wallet.publicKey, "compound", settings);
const checked = await checkPlan(connection, plan);   // simulate and verify balances
const signature = await sendPlan(connection, wallet, checked, settings);
```

`depositInstruction`, `withdrawInstruction` and `sellRebaseInstruction` return plain `TransactionInstruction`s if you want to assemble transactions yourself, for example to sign with a browser wallet.

## Development

```sh
npm test                 # unit tests, no network
npm run typecheck
npm run test:mainnet     # read-only: simulates every action for a live staker on mainnet
```

`npm run test:local` signs and lands real transactions against the actual mainnet router and pool bytecode on a local validator, with throwaway keys and no real funds. It needs the [Solana CLI](https://docs.anza.xyz/cli/install):

```sh
./scripts/local-validator.sh     # in one terminal
npm run test:local               # in another
```

## License

[MIT](LICENSE). Provided as is, with no warranty. Nothing here is financial advice.
