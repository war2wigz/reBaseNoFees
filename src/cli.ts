#!/usr/bin/env node
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { Connection, PublicKey, type Keypair } from "@solana/web3.js";
import {
  checkPlan,
  NothingToDo,
  preparePlan,
  sendPlan,
  type Action,
  type CheckedPlan,
  type Settings,
} from "./actions.js";
import { DEFAULT_RPC_URL, loadKeypair, loadSettings } from "./config.js";
import { dailyEmission } from "./rewards.js";
import { fetchSnapshot } from "./snapshot.js";
import { SimulationError } from "./transaction.js";
import { formatRebase, formatSol, parseRebase, parseSol } from "./units.js";
import { verifyDeployment, verifyRouterBytecode } from "./verify.js";

const USAGE = `rebase-nofees: talk to the reBase SOL farm directly, at a 0% deposit fee.

Usage
  rebase-nofees <command> [options]

Commands
  status               Show staked SOL, accrued rewards and wallet balances
  deposit <SOL|max>    Stake SOL with a 0% deposit fee
  harvest              Collect reBase rewards and keep all SOL staked
  compound             Collect rewards, sell them for SOL and stake the proceeds
  withdraw             Unstake everything and collect rewards
  auto                 Repeat harvest or compound on a timer
  verify               Check the on-chain program against the published release

Options
  --send                 Broadcast. Without it every command is a dry run
  --rpc <url>            RPC endpoint (or RPC_URL)
  --keypair <file>       Solana keypair file (or KEYPAIR_PATH / PRIVATE_KEY)
  --wallet <address>     Inspect or dry-run for any wallet, no key needed
  --slippage-bps <n>     Slippage limit for compound swaps (default 100)
  --mode <name>          auto: "compound" (default) or "harvest"
  --interval <seconds>   auto: time between runs (default 3600)
  --min-rewards <reBase> auto: skip a run below this many accrued reBase (default 1)
  --once                 auto: run a single cycle and exit
  -h, --help             Show this text

Settings are read from the environment or a .env file. See .env.example.`;

interface Context {
  connection: Connection;
  settings: Settings;
  wallet: PublicKey;
  signer: Keypair | null;
  send: boolean;
}

function log(message = ""): void {
  process.stdout.write(`${message}\n`);
}

function table(rows: [string, string][]): void {
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) {
    log(`  ${label.padEnd(width)}  ${value}`);
  }
}

async function showStatus(context: Context): Promise<void> {
  const snapshot = await fetchSnapshot(context.connection, context.wallet);
  const value = (units: bigint) => formatSol((units * snapshot.spotLamportsPerRebase) / 1_000_000n);
  const share =
    snapshot.farm.total > 0n ? Number((snapshot.staked * 1_000_000n) / snapshot.farm.total) / 10_000 : 0;
  log(`Wallet ${context.wallet.toBase58()} at slot ${snapshot.slot}`);
  table([
    ["Staked", `${formatSol(snapshot.staked)} SOL (${share}% of ${formatSol(snapshot.farm.total)} SOL)`],
    ["Accrued rewards", `${formatRebase(snapshot.pending)} reBase (about ${value(snapshot.pending)} SOL)`],
    ["Earning per day", `${formatRebase(snapshot.dailyRewards)} reBase (about ${value(snapshot.dailyRewards)} SOL)`],
    ["Farm emission", `${formatRebase(dailyEmission(snapshot.farm))} reBase per day`],
    ["reBase price", `${formatSol(snapshot.spotLamportsPerRebase)} SOL (pool spot)`],
    ["Wallet SOL", `${formatSol(snapshot.walletLamports)} SOL`],
    ["Wallet reBase", `${formatRebase(snapshot.rebaseBalance)} reBase`],
  ]);
}

async function runAction(context: Context, action: Action, depositAmount?: bigint | "max"): Promise<void> {
  const plan = await preparePlan(context.connection, context.wallet, action, context.settings, depositAmount);
  log(`${action} for ${context.wallet.toBase58()} at slot ${plan.snapshot.slot}`);
  table(plan.summary);

  const checked: CheckedPlan = await checkPlan(context.connection, plan);
  log(`  Simulation passed (${checked.unitsConsumed} compute units)`);

  if (!context.send) {
    log("Dry run only. Add --send to broadcast.");
    return;
  }
  if (!context.signer) {
    throw new Error("Sending needs a keypair. Set KEYPAIR_PATH or pass --keypair");
  }
  const signature = await sendPlan(context.connection, context.signer, checked, context.settings, (sent) =>
    log(`  Sent ${sent}, waiting for confirmation`),
  );
  log(`Confirmed: https://solscan.io/tx/${signature}`);
}

async function runAuto(
  context: Context,
  options: { mode: Action; intervalSeconds: number; minRewards: bigint; once: boolean },
): Promise<void> {
  let stopping = false;
  let wake: (() => void) | undefined;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      stopping = true;
      wake?.();
    });
  }
  log(
    `Auto ${options.mode} every ${options.intervalSeconds}s once ${formatRebase(options.minRewards)} reBase ` +
      `has accrued${context.send ? "" : " (dry run, add --send to broadcast)"}`,
  );
  while (!stopping) {
    try {
      const snapshot = await fetchSnapshot(context.connection, context.wallet);
      const stamp = new Date().toISOString();
      if (snapshot.staked === 0n) {
        log(`${stamp} nothing staked`);
      } else if (snapshot.pending < options.minRewards) {
        log(`${stamp} ${formatRebase(snapshot.pending)} reBase accrued, waiting`);
      } else {
        log(stamp);
        await runAction(context, options.mode);
      }
    } catch (error) {
      report(error);
    }
    if (options.once || stopping) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, options.intervalSeconds * 1000);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

function report(error: unknown): void {
  if (error instanceof NothingToDo) {
    log(error.message);
    return;
  }
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.stderr.write(`${message}\n`);
  if (error instanceof SimulationError) {
    for (const line of error.logs.slice(-12)) {
      process.stderr.write(`    ${line}\n`);
    }
  }
}

function wholeNumber(text: string | undefined, name: string, fallback: number, min: number): number {
  if (text === undefined) {
    return fallback;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`--${name} must be a whole number of at least ${min}`);
  }
  return value;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      send: { type: "boolean", default: false },
      rpc: { type: "string" },
      keypair: { type: "string" },
      wallet: { type: "string" },
      "slippage-bps": { type: "string" },
      mode: { type: "string" },
      interval: { type: "string" },
      "min-rewards": { type: "string" },
      once: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help || !command) {
    log(USAGE);
    return values.help ? 0 : 1;
  }

  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  const env = process.env;
  const settings = loadSettings({
    ...env,
    ...(values["slippage-bps"] ? { SLIPPAGE_BPS: values["slippage-bps"] } : {}),
  });
  const connection = new Connection(values.rpc || env.RPC_URL?.trim() || DEFAULT_RPC_URL, "confirmed");

  if (command === "verify") {
    await verifyDeployment(connection);
    log("Mainnet, router immutable, farm, mint, fee wallet and pool all match the pinned release.");
    log(`Router bytecode matches the published build: sha256 ${await verifyRouterBytecode(connection)}`);
    return 0;
  }

  const signer = loadKeypair(env, values.keypair);
  const watchOnly = values.wallet ?? env.WALLET?.trim();
  if (watchOnly && values.send) {
    throw new Error("--wallet is for inspection and dry runs. Remove it to send with your keypair");
  }
  const wallet = watchOnly ? new PublicKey(watchOnly) : signer?.publicKey;
  if (!wallet) {
    throw new Error("No wallet. Set KEYPAIR_PATH, or pass --wallet <address> for a dry run");
  }
  const context: Context = { connection, settings, wallet, signer, send: values.send };

  await verifyDeployment(connection);

  switch (command) {
    case "status":
      await showStatus(context);
      return 0;
    case "deposit":
      if (!argument) {
        throw new Error("Usage: rebase-nofees deposit <SOL|max>");
      }
      await runAction(context, "deposit", argument === "max" ? "max" : parseSol(argument));
      return 0;
    case "withdraw":
    case "harvest":
    case "compound":
      await runAction(context, command);
      return 0;
    case "auto": {
      const mode = values.mode ?? "compound";
      if (mode !== "compound" && mode !== "harvest") {
        throw new Error('--mode must be "compound" or "harvest"');
      }
      await runAuto(context, {
        mode,
        intervalSeconds: wholeNumber(values.interval, "interval", 3600, 10),
        minRewards: parseRebase(values["min-rewards"] ?? "1"),
        once: values.once,
      });
      return 0;
    }
    default:
      throw new Error(`Unknown command "${command}". Run with --help`);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    report(error);
    process.exitCode = error instanceof NothingToDo ? 0 : 1;
  },
);
