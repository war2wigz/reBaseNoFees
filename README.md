<h1 align="center">reBaseNoFees</h1>

<p align="center">
  <b>Farm on reBase without the 5% deposit fee.</b><br>
  A small, self-hosted client that talks to the reBase SOL farm directly.
</p>

<p align="center">
  <a href="https://github.com/war2wigz/reBaseNoFees/actions/workflows/ci.yml"><img src="https://github.com/war2wigz/reBaseNoFees/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933.svg" alt="Node.js 22 or newer">
  <img src="https://img.shields.io/badge/runtime%20dependencies-1-brightgreen.svg" alt="One runtime dependency">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#auto-compound">Auto-compound</a> ·
  <a href="#how-it-keeps-you-safe">Safety</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#support-this-project">Support</a>
</p>

<p align="center">
  <img src="docs/demo.svg" alt="Terminal showing harvest and compound dry runs, each with a 0 SOL deposit fee" width="860">
</p>

With this client you can:

- **Deposit at a 0% fee** instead of the 5% the website charges.
- **Harvest**: collect your reBase rewards while every lamport stays staked.
- **Compound**: collect rewards, sell them for SOL and stake the proceeds, in one transaction.
- **Automate** either one on a timer from your own machine.

Your keys never leave your machine. There is no backend, no custody and no contract of ours in the path. This project is unofficial and not affiliated with [reBase](https://github.com/rebasedag/rebase-protocol).

> **Using the website anyway?** Open it through our referral link, [rebase.ag/r/y1r196](https://rebase.ag/r/y1r196). It costs you nothing extra and supports this project. [Details](#support-this-project).

## Website vs this client

| | rebase.ag website | This client |
| --- | --- | --- |
| Deposit fee | 5% | **0%** |
| Collect rewards and stay staked | Withdraw everything, then deposit again at 5% | One `harvest` transaction at 0% |
| Compound rewards into your stake | Withdraw, swap, then deposit again at 5% | One `compound` transaction. Only the pool's swap fee, on the rewards sold |
| What signs | Your browser wallet | A key file on your own machine |
| What you need | A browser | Node.js 22 and a terminal |

On a 100 SOL deposit the website keeps 5 SOL and stakes 95. This client stakes all 100.

The website is easier, and it works with browser and hardware wallets. This client is for people who are comfortable in a terminal and would rather keep the 5%.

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

## Commands

| Command | What it does |
| --- | --- |
| `status` | Show staked SOL, accrued rewards and wallet balances |
| `deposit <SOL\|max>` | Stake SOL with a 0% deposit fee |
| `harvest` | Collect reBase rewards and keep all SOL staked |
| `compound` | Collect rewards, sell them for SOL and stake the proceeds |
| `withdraw` | Unstake everything and collect rewards |
| `auto` | Repeat `harvest` or `compound` on a timer |
| `verify` | Check the on-chain program against the published release |

| Option | Meaning |
| --- | --- |
| `--send` | Broadcast. Without it every command is a dry run |
| `--rpc <url>` | RPC endpoint (or `RPC_URL`) |
| `--keypair <file>` | Solana keypair file (or `KEYPAIR_PATH` / `PRIVATE_KEY`) |
| `--wallet <address>` | Inspect or dry-run for any wallet, no key needed |
| `--slippage-bps <n>` | Slippage limit for compound swaps (default 100) |
| `--mode <name>` | `auto`: `compound` (default) or `harvest` |
| `--interval <seconds>` | `auto`: time between runs (default 3600) |
| `--min-rewards <reBase>` | `auto`: skip a run below this many accrued reBase (default 1) |
| `--once` | `auto`: run a single cycle and exit |

The remaining settings (swap cost limit, priority fee, SOL kept in reserve) are read from the environment or a `.env` file. See [`.env.example`](.env.example).

## Auto-compound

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

## FAQ

**Is this an exploit?**
No. The fee is a parameter of the deposit instruction that the depositor sets, from 0 to 5%, and the reBase docs describe it that way. The website sets it to 5%. This client sets it to 0.

**Can reBase switch this off?**
Not for the existing farm. The router program has no upgrade authority, so its rules are fixed. A future farm could work differently, and this client would refuse to run against anything but the pinned deployment.

**Do I stop earning while I harvest or compound?**
No. The exit and the re-stake happen in the same transaction, so your SOL is never out of the farm between blocks.

**What does it cost?**
`deposit`, `harvest` and `withdraw` cost the Solana network fee, plus a small one-time rent deposit for the accounts that hold your stake and your reBase. `compound` also pays the pool's swap fee on the rewards it sells, which every dry run shows as "below spot" before you send anything. This project takes nothing.

**Does anyone else get access to my wallet?**
No. The key is read from a file on your machine and is only used to sign locally. The only network traffic is to the RPC endpoint you configure.

**Can I use a Ledger or a browser wallet?**
Not with the CLI, which signs with a key file. The [library](#use-it-as-a-library) returns plain instructions that you can sign with any wallet.

**What happens if a transaction fails halfway?**
It cannot. Solana transactions are all or nothing, so a failed harvest or compound leaves your stake exactly as it was.

**Which RPC should I use?**
Any mainnet endpoint. The public one is rate limited, so a free endpoint from an RPC provider is more reliable for `auto`.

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

Issues and pull requests are welcome. For anything that could put funds at risk, please include a dry-run output or a failing test.

## Support this project

This client is free and takes no fee. If it saved you money, there are two ways to say thanks:

- **Use our referral link when you visit the website: [rebase.ag/r/y1r196](https://rebase.ag/r/y1r196).** This is a referral link. reBase pays referrers a share of the 5% fee its website already charges, so it costs you nothing extra. It has no effect on deposits made with this client, which pay no fee and so carry no referral.
- Star the repository so other farmers can find it.

## License

[MIT](LICENSE). Provided as is, with no warranty. Nothing here is financial advice.
