// Deploys OptionsLayer on X Layer, from your own wallet. Run it yourself, from the chain folder:
//
//   node scripts/deploy-xlayer.mjs          asks for the key (typed hidden), shows the cost, waits for "yes"
//   node scripts/deploy-xlayer.mjs --dry    sends nothing: asks X Layer to run the deployment and prints the cost
//   node scripts/deploy-xlayer.mjs --no-keeper   the options contract alone
//
// Unless told otherwise it deploys two contracts with the one key: the options layer, then the
// post-quantum keeper that guards options of that layer.
//
// The key is read from the keyboard, kept in memory for this one transaction and never written anywhere.
// Use a wallet made for this project alone, holding a little OKB on X Layer for gas.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { XLAYER, DOLLARS } from "../../core/network.mjs";
import { CREATION } from "../../core/bytecode.mjs";
import { RUNTIME_BYTES } from "../../core/abi.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { ethers } = createRequire(import.meta.url)("ethers");
const args = process.argv.slice(2);
const dry = args.includes("--dry");
const rpcUrl = (args.find((a) => a.startsWith("--rpc=")) || "").slice(6) || XLAYER.rpc[0];
const custom = (args.find((a) => a.startsWith("--dollars=")) || "").slice(10);
const [quoteA, quoteB] = custom ? custom.split(",") : DOLLARS.map((d) => d.address);

const provider = new ethers.JsonRpcProvider(rpcUrl);
const data = CREATION + ethers.AbiCoder.defaultAbiCoder().encode(["address", "address"], [quoteA, quoteB]).slice(2);
const okb = (wei) => ethers.formatEther(wei);

let pendingText = "", ended = false;
function ask(question, hidden) {
  return new Promise((resolve) => {
    const input = process.stdin;
    process.stdout.write(question);
    if (!input.isTTY || !hidden) {
      // line by line; what a pipe delivered beyond the first line is kept for the next question
      const take = () => { const i = pendingText.indexOf("\n"); if (i < 0) return false; const line = pendingText.slice(0, i).trim(); pendingText = pendingText.slice(i + 1); input.off("data", onData); input.off("end", onEnd); input.pause(); resolve(line); return true; };
      const onData = (d) => { pendingText += d; take(); };
      const onEnd = () => { ended = true; if (!take()) { console.log("\nNo answer. Nothing was sent."); process.exit(1); } };
      if (take()) return;
      if (ended) { console.log("\nNo answer. Nothing was sent."); process.exit(1); }
      input.setEncoding("utf8"); input.on("data", onData); input.on("end", onEnd); input.resume();
      return;
    }
    let value = "";
    input.setRawMode(true); input.resume(); input.setEncoding("utf8");
    const onKey = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") { input.setRawMode(false); input.pause(); input.off("data", onKey); process.stdout.write("\n"); return resolve(value.trim()); }
        if (ch === "\u0003") { input.setRawMode(false); process.stdout.write("\nStopped. Nothing was sent.\n"); process.exit(1); }
        if (ch === "\u007f" || ch === "\b") { if (value.length) { value = value.slice(0, -1); process.stdout.write("\b \b"); } continue; }
        if (ch >= " ") { value += ch; process.stdout.write("*"); }
      }
    };
    input.on("data", onKey);
  });
}

const net = await provider.getNetwork();
const chainId = Number(net.chainId);
console.log(`\nXOPTIONS · deployment on ${chainId === XLAYER.id ? "X Layer" : "chain " + chainId}  (${rpcUrl})`);
console.log(`Dollars the contract will accept: ${quoteA} and ${quoteB}\n`);

const fee = await provider.getFeeData();
const gasPrice = fee.gasPrice ?? 0n;

if (dry) {
  const built = await provider.call({ data });
  const gas = await provider.estimateGas({ data });
  const bytes = (built.length - 2) / 2;
  console.log(`The chain ran the constructor and returned ${bytes} bytes of code (the source compiles to ${RUNTIME_BYTES}).`);
  console.log(`Gas: ${gas}  ·  gas price: ${ethers.formatUnits(gasPrice, "gwei")} gwei  ·  cost: about ${okb(gas * gasPrice)} OKB`);
  console.log("Nothing was sent.\n");
  process.exit(bytes === RUNTIME_BYTES ? 0 : 1);
}

let wallet;
for (;;) {
  const key = await ask("Private key of the deploying wallet (typed hidden, then Enter): ", true);
  if (!key) continue;
  try { wallet = new ethers.Wallet(key.startsWith("0x") ? key : "0x" + key, provider); break; }
  catch { console.log("That is not a private key (64 hex characters). Try again, or Ctrl+C to stop."); }
}
const balance = await provider.getBalance(wallet.address);
const gas = await provider.estimateGas({ from: wallet.address, data }).catch(() => null);
console.log(`\nWallet:   ${wallet.address}`);
console.log(`Balance:  ${okb(balance)} OKB`);
if (!gas) { console.log("\nThe chain refused to estimate the deployment from this wallet (no OKB for gas?). Nothing was sent.\n"); process.exit(1); }
const withKeeper = !args.includes("--no-keeper");
const limit = (gas * 12n) / 10n, cost = (limit + (withKeeper ? 1_100_000n : 0n)) * gasPrice;
console.log(`Cost:     at most ${okb(cost)} OKB  (${gas} gas at ${ethers.formatUnits(gasPrice, "gwei")} gwei${withKeeper ? ", plus the keeper" : ""})`);
if (withKeeper) console.log("Deploys:  the options contract, then its post-quantum keeper.");
if (balance < cost) { console.log(`\nThis wallet needs at least ${okb(cost)} OKB on ${chainId === XLAYER.id ? "X Layer" : "this chain"}. Nothing was sent.\n`); process.exit(1); }
console.log("\nThe contract has no owner: once deployed, nobody can change it or take it down, this wallet included.");
for (;;) {
  const a = (await ask(">>> Type yes to deploy, no to stop: ", false)).toLowerCase();
  if (a === "yes") break;
  if (a === "no" || a === "n") { console.log("Stopped. Nothing was sent.\n"); process.exit(0); }
}

const tx = await wallet.sendTransaction({ data, gasLimit: limit, gasPrice });
console.log(`\nSent: ${tx.hash}\nWaiting for the chain…`);
const receipt = await tx.wait();
if (!receipt || receipt.status !== 1 || !receipt.contractAddress) { console.log("The deployment failed on the chain. Nothing was written here.\n"); process.exit(1); }
const address = receipt.contractAddress;
const code = await provider.getCode(address);
const built = await provider.call({ data }).catch(() => null);
const sameCode = built ? built.toLowerCase() === code.toLowerCase() : (code.length - 2) / 2 === RUNTIME_BYTES;
console.log(`\nDeployed at ${address}, block ${receipt.blockNumber}.`);
console.log(sameCode ? "The code on the chain is byte for byte what the source produces." : "WARNING: the code on the chain is not what the source produces.");

const record = { address, block: receipt.blockNumber, tx: tx.hash, deployer: wallet.address, at: new Date().toISOString().slice(0, 19) + "Z" };
if (chainId === XLAYER.id) {
  fs.writeFileSync(path.join(here, "..", "..", "core", "deployment.mjs"), "// Where the contract is on X Layer. Written by chain/scripts/deploy-xlayer.mjs.\nexport const DEPLOYMENT = " + JSON.stringify(record, null, 2) + ";\n");
  fs.writeFileSync(path.join(here, "..", "deployment.json"), JSON.stringify({ chain: XLAYER.id, ...record, dollars: [quoteA, quoteB] }, null, 2) + "\n");
  console.log("\nWritten to core/deployment.mjs.");
} else {
  console.log("\nThis was not X Layer: nothing was written to core/deployment.mjs.\n" + JSON.stringify(record) + "\n");
}

// ---- the keeper, with the same wallet
if (withKeeper) {
  try {
    const { KCREATION } = await import("../../core/keeper-bytecode.mjs");
    const kdata = KCREATION + ethers.AbiCoder.defaultAbiCoder().encode(["address"], [address]).slice(2);
    console.log("\nNow the post-quantum keeper, for the contract just deployed…");
    const kgas = await provider.estimateGas({ from: wallet.address, data: kdata });
    const ktx = await wallet.sendTransaction({ data: kdata, gasLimit: (kgas * 12n) / 10n, gasPrice, nonce: tx.nonce + 1 });
    console.log(`Sent: ${ktx.hash}\nWaiting for the chain…`);
    const kr = await ktx.wait();
    if (!kr || kr.status !== 1 || !kr.contractAddress) throw new Error("the chain reverted it");
    const kcode = await provider.getCode(kr.contractAddress);
    const kbuilt = await provider.call({ data: kdata }).catch(() => null);
    console.log(`Keeper deployed at ${kr.contractAddress}, block ${kr.blockNumber}.`);
    console.log(kbuilt && kbuilt.toLowerCase() === kcode.toLowerCase() ? "Its code on the chain is byte for byte what the source produces." : "WARNING: the keeper's code on the chain could not be matched with the source.");
    const krecord = { address: kr.contractAddress, block: kr.blockNumber, tx: ktx.hash, deployer: wallet.address, at: new Date().toISOString().slice(0, 19) + "Z" };
    if (chainId === XLAYER.id) {
      fs.writeFileSync(path.join(here, "..", "..", "core", "keeper-deployment.mjs"), "// Where the keeper is on X Layer. Written by chain/scripts/deploy-xlayer.mjs.\nexport const KEEPER = " + JSON.stringify(krecord, null, 2) + ";\n");
      fs.writeFileSync(path.join(here, "..", "keeper-deployment.json"), JSON.stringify({ chain: XLAYER.id, ...krecord, layer: address }, null, 2) + "\n");
      console.log("Written to core/keeper-deployment.mjs.");
    }
  } catch (e) {
    console.log("\nThe keeper was not deployed: " + ((e && e.shortMessage) || (e && e.message) || "no reason given") + ".\nThe options contract is deployed and unaffected. The keeper can be deployed later with: node scripts/deploy-keeper.mjs");
  }
}
console.log("\nDone. Next: publish the site again so it shows the contract.\n");
process.exit(0);
