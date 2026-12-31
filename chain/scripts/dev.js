// A local test chain for trying the site: two test dollars, the contract, a few options on offer.
// Nothing here touches X Layer.
//
//   npx hardhat node --port 8547
//   npx hardhat run scripts/dev.js --network localhost
const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("hardhat");

async function main() {
  const [deployer, alice, bob, carol] = await ethers.getSigners();
  const Dollar = await ethers.getContractFactory("TestDollar");
  const a = await Dollar.deploy("Test dollar", "USD₮0");
  const b = await Dollar.deploy("Test dollar two", "USDT");
  const layer = await (await ethers.getContractFactory("OptionsLayer")).deploy(a.target, b.target);
  await layer.waitForDeployment();
  const keeper = await (await ethers.getContractFactory("QuantumKeeper")).deploy(layer.target);
  await keeper.waitForDeployment();
  for (const who of [deployer, alice, bob, carol]) {
    await (await a.mint(who.address, ethers.parseUnits("50000", 6))).wait();
    await (await b.mint(who.address, ethers.parseUnits("50000", 6))).wait();
  }
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const day = 86400, U = (n) => ethers.parseUnits(String(n), 6), O = (n) => ethers.parseEther(String(n));
  await (await a.connect(alice).approve(layer.target, ethers.MaxUint256)).wait();
  await (await layer.connect(alice).writeCall(a.target, U(100), now + 7 * day, O(0.021), true, { value: O(1) })).wait();
  await (await layer.connect(alice).writeCall(a.target, U(110), now + 14 * day, O(0.034), true, { value: O(2.5) })).wait();
  await (await layer.connect(alice).writePut(a.target, O(1.5), U(85), now + 7 * day, O(0.026), true)).wait();
  await (await layer.connect(alice).writePut(a.target, O(1), U(90), now + 3 * day, U(2.2), false)).wait();
  const block = (await layer.deploymentTransaction().wait()).blockNumber;
  const out = {
    rpc: "http://127.0.0.1:8547", chainId: Number((await ethers.provider.getNetwork()).chainId), address: layer.target, keeper: keeper.target, block, deployer: deployer.address,
    dollars: [{ address: a.target, symbol: "USD₮0", decimals: 6 }, { address: b.target, symbol: "USDT", decimals: 6 }],
    accounts: { writer: alice.address, buyer: bob.address, other: carol.address },
  };
  fs.writeFileSync(path.join(__dirname, "..", "dev.json"), JSON.stringify(out, null, 2) + "\n");
  console.log("local chain ready: contract " + layer.target + ", keeper " + keeper.target + ", 4 options on offer");
}
main().catch((e) => { console.error(e); process.exit(1); });
