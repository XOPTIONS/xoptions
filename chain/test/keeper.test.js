const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const OKB = (n) => ethers.parseEther(String(n));
const USD = (n) => ethers.parseUnits(String(n), 6);
const DAY = 86400;

describe("QuantumKeeper", function () {
  let wots, layer, keeper, usd, writer, buyer, other, relay, seed, chainId;

  before(async function () {
    wots = await import(pathToFileURL(path.join(__dirname, "..", "..", "core", "wots.mjs")).href);
    chainId = (await ethers.provider.getNetwork()).chainId;
  });

  beforeEach(async function () {
    [writer, buyer, other, relay] = await ethers.getSigners();
    const Dollar = await ethers.getContractFactory("TestDollar");
    usd = await Dollar.deploy("Dollar A", "USDA");
    layer = await (await ethers.getContractFactory("OptionsLayer")).deploy(usd.target, ethers.ZeroAddress);
    keeper = await (await ethers.getContractFactory("QuantumKeeper")).deploy(layer.target);
    for (const who of [writer, buyer, other]) { await usd.mint(who.address, USD(100000)); await usd.connect(who).approve(layer.target, ethers.MaxUint256); }
    seed = wots.newSeed();
  });

  // a call, written by `writer` and bought by `buyer`: option number `id`
  async function held(by = buyer) {
    const id = await layer.count();
    await layer.connect(writer).writeCall(usd.target, USD(100), (await time.latest()) + 7 * DAY, USD(2), false, { value: OKB(1) });
    await layer.connect(by).buy(id);
    return id;
  }
  async function account(s = seed) {
    const id = await keeper.count();
    await keeper.open(wots.publicKey(s, 0));
    return id;
  }
  const digest = async (acc, uses, option, to, next) => wots.releaseDigest({ domain: await keeper.DOMAIN(), chainId, keeper: keeper.target, account: acc, uses, option, to, next });
  async function guardIt(id, acc, by = buyer) { await keeper.connect(by).expect(id, acc); await layer.connect(by).hand(id, keeper.target); }

  it("computes the same digest and checks the same signature as the page does", async function () {
    const next = wots.publicKey(seed, 1);
    const mine = await digest(3n, 7n, 42n, other.address, next);
    expect(await keeper.digest(3, 7, 42, other.address, next)).to.equal(mine);
    const key = wots.publicKey(seed, 0), sig = wots.sign(seed, 0, mine);
    expect(await keeper.verify(key, mine, sig)).to.equal(true);
    expect(wots.verify(key, mine, sig)).to.equal(true);
    // every digit value is covered by signing many messages
    for (let n = 0; n < 12; n++) {
      const m = ethers.sha256(ethers.toUtf8Bytes("message " + n));
      expect(await keeper.verify(wots.publicKey(seed, 10 + n), m, wots.sign(seed, 10 + n, m))).to.equal(true);
    }
  });

  it("refuses a signature that is changed, of another message, or of another key", async function () {
    const m = ethers.sha256("0x01"), key = wots.publicKey(seed, 0), sig = wots.sign(seed, 0, m);
    for (const i of [0, 1, 33, 63, 64, 65, 66]) {
      const bad = sig.slice(); bad[i] = ethers.sha256(bad[i]);
      expect(await keeper.verify(key, m, bad)).to.equal(false);
    }
    expect(await keeper.verify(key, ethers.sha256("0x02"), sig)).to.equal(false);
    expect(await keeper.verify(wots.publicKey(seed, 1), m, sig)).to.equal(false);
    expect(await keeper.verify(wots.publicKey(wots.newSeed(), 0), m, sig)).to.equal(false);
  });

  it("cannot be forged by walking a signature forward: the checksum catches it", async function () {
    const m = ethers.sha256("0x05"), key = wots.publicKey(seed, 0), sig = wots.sign(seed, 0, m);
    // an attacker who knows a signature can compute later links of each chain, which sign bigger digits
    const d = wots.digits(m);
    const i = d.findIndex((x, at) => at < 64 && x < 15);
    const forged = sig.slice();
    forged[i] = ethers.sha256(ethers.concat([ethers.toBeHex(i, 1), ethers.toBeHex(d[i], 1), sig[i]]));
    const bytes = ethers.getBytes(m);
    if (i & 1) bytes[i >> 1] += 1; else bytes[i >> 1] += 16; // the same message with that digit one higher
    expect(await keeper.verify(key, ethers.hexlify(bytes), forged)).to.equal(false);
  });

  it("opens accounts and refuses an empty key", async function () {
    await expect(keeper.open(ethers.ZeroHash)).to.be.revertedWithCustomError(keeper, "EmptyKey");
    const a = await account();
    expect(a).to.equal(0n);
    const [key, uses] = await keeper.account(0);
    expect(key).to.equal(wots.publicKey(seed, 0));
    expect(uses).to.equal(0n);
    await expect(keeper.account(1)).to.be.revertedWithCustomError(keeper, "NoSuchAccount");
  });

  it("only lets the holder of a held option say who will guard it", async function () {
    const acc = await account(), id = await held();
    await expect(keeper.connect(other).expect(id, acc)).to.be.revertedWithCustomError(keeper, "NotTheHolder");
    await expect(keeper.connect(writer).expect(id, acc)).to.be.revertedWithCustomError(keeper, "NotTheHolder");
    await expect(keeper.connect(buyer).expect(id, 9)).to.be.revertedWithCustomError(keeper, "NoSuchAccount");
    const open = await layer.count();
    await layer.connect(writer).writeCall(usd.target, USD(100), (await time.latest()) + 7 * DAY, USD(2), false, { value: OKB(1) });
    await expect(keeper.connect(writer).expect(open, acc)).to.be.revertedWithCustomError(keeper, "NotHeld");
    await expect(keeper.connect(buyer).expect(id, acc)).to.emit(keeper, "Expected").withArgs(id, acc, buyer.address);
    expect((await keeper.guard(id))[0]).to.equal(false); // expected, not handed yet
  });

  it("guards an option and releases it only on the account's signature, sent by anybody", async function () {
    const acc = await account(), id = await held();
    await guardIt(id, acc);
    expect(await keeper.guard(id)).to.deep.equal([true, acc]);
    expect((await layer.get(id)).holder).to.equal(keeper.target);
    // the wallet that handed it in can no longer do anything with it
    await expect(layer.connect(buyer).hand(id, buyer.address)).to.be.revertedWithCustomError(layer, "NotYours");
    await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "NotYours");

    const next = wots.publicKey(seed, 1);
    const sig = wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next));
    await expect(keeper.connect(relay).release(id, other.address, next, sig)).to.emit(keeper, "Released").withArgs(id, acc, other.address);
    expect((await layer.get(id)).holder).to.equal(other.address);
    expect(await keeper.guard(id)).to.deep.equal([false, 0n]);
    const [key, uses] = await keeper.account(acc);
    expect(key).to.equal(next);
    expect(uses).to.equal(1n);
    // the receiver exercises as usual
    await expect(layer.connect(other).exercise(id)).to.changeEtherBalance(other, OKB(1));
  });

  it("refuses a release signed for another receiver, option, key number, next key or keeper", async function () {
    const acc = await account(), id = await held(), id2 = await held();
    await guardIt(id, acc); await guardIt(id2, acc);
    const next = wots.publicKey(seed, 1);
    const sig = wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next));
    const bad = (p) => expect(p).to.be.revertedWithCustomError(keeper, "BadSignature");
    await bad(keeper.release(id, relay.address, next, sig)); // a thief changes the receiver
    await bad(keeper.release(id2, other.address, next, sig)); // or the option
    await bad(keeper.release(id, other.address, wots.publicKey(wots.newSeed(), 0), sig)); // or the key that follows
    await expect(keeper.release(id, other.address, ethers.ZeroHash, sig)).to.be.revertedWithCustomError(keeper, "EmptyKey");
    // a signature made for another keeper is worth nothing here
    const twin = await (await ethers.getContractFactory("QuantumKeeper")).deploy(layer.target);
    const foreign = wots.sign(seed, 0, wots.releaseDigest({ domain: await keeper.DOMAIN(), chainId, keeper: twin.target, account: acc, uses: 0n, option: id, to: other.address, next }));
    await bad(keeper.release(id, other.address, next, foreign));
    await keeper.release(id, other.address, next, sig);
    // the spent signature cannot move the second option, nor the first again
    await bad(keeper.release(id2, other.address, next, sig));
    await expect(keeper.release(id, other.address, next, sig)).to.be.revertedWithCustomError(keeper, "NotGuarded");
    // the next key does
    const after = wots.publicKey(seed, 2);
    await keeper.release(id2, buyer.address, after, wots.sign(seed, 1, await digest(acc, 1n, id2, buyer.address, after)));
    expect((await layer.get(id2)).holder).to.equal(buyer.address);
  });

  it("keeps two accounts apart", async function () {
    const mine = await account(), theirSeed = wots.newSeed(), theirs = await account(theirSeed);
    const id = await held(), id2 = await held(other);
    await guardIt(id, mine); await guardIt(id2, theirs, other);
    const next = wots.publicKey(theirSeed, 1);
    // their key cannot take my option
    await expect(keeper.release(id, other.address, next, wots.sign(theirSeed, 0, await digest(theirs, 0n, id, other.address, next)))).to.be.revertedWithCustomError(keeper, "BadSignature");
    await expect(keeper.release(id, other.address, next, wots.sign(theirSeed, 0, await digest(mine, 0n, id, other.address, next)))).to.be.revertedWithCustomError(keeper, "BadSignature");
    await keeper.release(id2, other.address, next, wots.sign(theirSeed, 0, await digest(theirs, 0n, id2, other.address, next)));
    expect((await layer.get(id2)).holder).to.equal(other.address);
    expect((await keeper.guard(id))[0]).to.equal(true);
  });

  it("does not release an option it was never handed, and reverts whole when the layer refuses the receiver", async function () {
    const acc = await account(), id = await held();
    const next = wots.publicKey(seed, 1);
    await expect(keeper.release(id, other.address, next, wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next)))).to.be.revertedWithCustomError(keeper, "NotGuarded");
    await keeper.connect(buyer).expect(id, acc); // expected, but still in the buyer's wallet
    await expect(keeper.release(id, other.address, next, wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next)))).to.be.revertedWithCustomError(layer, "NotYours");
    await layer.connect(buyer).hand(id, keeper.target);
    // the writer cannot hold their own option: the layer refuses, and the key is not spent
    const toWriter = wots.sign(seed, 0, await digest(acc, 0n, id, writer.address, next));
    await expect(keeper.release(id, writer.address, next, toWriter)).to.be.revertedWithCustomError(layer, "OwnOption");
    expect((await keeper.account(acc))[1]).to.equal(0n);
    expect((await keeper.guard(id))[0]).to.equal(true);
  });

  it("lets a new holder guard an option again after a release", async function () {
    const acc = await account(), id = await held();
    await guardIt(id, acc);
    const next = wots.publicKey(seed, 1);
    await keeper.release(id, other.address, next, wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next)));
    const otherSeed = wots.newSeed(), acc2 = await account(otherSeed);
    await guardIt(id, acc2, other);
    expect(await keeper.guard(id)).to.deep.equal([true, acc2]);
  });

  it("stays within a sensible amount of gas", async function () {
    const acc = await account(), id = await held();
    await guardIt(id, acc);
    const next = wots.publicKey(seed, 1);
    const tx = await keeper.release(id, other.address, next, wots.sign(seed, 0, await digest(acc, 0n, id, other.address, next)));
    const gas = (await tx.wait()).gasUsed;
    expect(gas).to.be.lessThan(900000n);
    if (network.name === "hardhat") console.log("      release: " + gas + " gas");
  });
});
