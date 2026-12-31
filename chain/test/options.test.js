const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const OKB = (n) => ethers.parseEther(String(n));
const USD = (n) => ethers.parseUnits(String(n), 6);
const ZERO = ethers.ZeroAddress;
const DAY = 86400;
const S = { None: 0n, Open: 1n, Sold: 2n, Exercised: 3n, Cancelled: 4n, Expired: 5n };

describe("OptionsLayer", function () {
  let layer, usd, usdt, writer, buyer, other, at;

  beforeEach(async function () {
    [writer, buyer, other] = await ethers.getSigners();
    const Dollar = await ethers.getContractFactory("TestDollar");
    usd = await Dollar.deploy("Dollar A", "USDA");
    usdt = await Dollar.deploy("Dollar B", "USDB");
    layer = await (await ethers.getContractFactory("OptionsLayer")).deploy(usd.target, usdt.target);
    at = layer.target;
    for (const who of [writer, buyer, other]) {
      await usd.mint(who.address, USD(100000));
      await usdt.mint(who.address, USD(100000));
      await usd.connect(who).approve(at, ethers.MaxUint256);
      await usdt.connect(who).approve(at, ethers.MaxUint256);
    }
  });

  const soon = async (days = 7) => (await time.latest()) + days * DAY;
  const call = async (o = {}) => {
    const expiry = o.expiry ?? (await soon());
    await layer.connect(o.from ?? writer).writeCall(o.quote ?? usd.target, o.strike ?? USD(100), expiry, o.premium ?? USD(2), false, { value: o.size ?? OKB(1) });
    return (await layer.count()) - 1n;
  };
  const put = async (o = {}) => {
    const expiry = o.expiry ?? (await soon());
    await layer.connect(o.from ?? writer).writePut(o.quote ?? usd.target, o.size ?? OKB(1), o.strike ?? USD(85), expiry, o.premium ?? USD(1.5), false);
    return (await layer.count()) - 1n;
  };
  const covered = async () => {
    for (const asset of [ZERO, usd.target, usdt.target]) {
      const [held, needed] = await layer.cover(asset);
      expect(held).to.equal(needed);
    }
  };

  describe("deployment", function () {
    it("keeps its two dollars and has nothing else to set", async function () {
      expect(await layer.quoteA()).to.equal(usd.target);
      expect(await layer.quoteB()).to.equal(usdt.target);
      expect(await layer.count()).to.equal(0n);
      const names = layer.interface.fragments.filter((f) => f.type === "function").map((f) => f.name);
      for (const n of names) expect(n).to.not.match(/owner|pause|upgrade|fee|admin|set/i);
    });

    it("refuses a dollar that is not a contract", async function () {
      const F = await ethers.getContractFactory("OptionsLayer");
      await expect(F.deploy(ZERO, usdt.target)).to.be.revertedWithCustomError(layer, "NotAQuote");
      await expect(F.deploy(usd.target, usd.target)).to.be.revertedWithCustomError(layer, "NotAQuote");
      await expect(F.deploy(other.address, ZERO)).to.be.revertedWithCustomError(layer, "NotAQuote");
      await expect(F.deploy(usd.target, other.address)).to.be.revertedWithCustomError(layer, "NotAQuote");
      const solo = await F.deploy(usd.target, ZERO);
      expect(await solo.quoteB()).to.equal(ZERO);
      await expect(solo.writeCall(ZERO, USD(100), await soon(), USD(1), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "NotAQuote");
    });
  });

  describe("writing a call", function () {
    it("locks the OKB that came with it", async function () {
      const expiry = await soon();
      await expect(layer.writeCall(usd.target, USD(100), expiry, USD(2.14), false, { value: OKB(1.5) }))
        .to.emit(layer, "Written").withArgs(0n, writer.address, false, usd.target, OKB(1.5), USD(100), USD(2.14), false, expiry);
      const o = await layer.get(0);
      expect([o.writer, o.holder, o.quote, o.put, o.state, o.expiry, o.size, o.strike, o.premium])
        .to.deep.equal([writer.address, ZERO, usd.target, false, S.Open, BigInt(expiry), OKB(1.5), USD(100), USD(2.14)]);
      expect(await ethers.provider.getBalance(at)).to.equal(OKB(1.5));
      await covered();
    });

    it("refuses what makes no sense", async function () {
      const e = await soon();
      const now = await time.latest();
      await expect(layer.writeCall(usd.target, USD(100), e, USD(2), false)).to.be.revertedWithCustomError(layer, "NothingLocked");
      await expect(layer.writeCall(other.address, USD(100), e, USD(2), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "NotAQuote");
      await expect(layer.writeCall(usd.target, 0, e, USD(2), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadStrike");
      await expect(layer.writeCall(usd.target, USD(100), e, 0, false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadPremium");
      await expect(layer.writeCall(usd.target, USD(100), now - 5, USD(2), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadExpiry");
      await expect(layer.writeCall(usd.target, USD(100), now + 366 * DAY, USD(2), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadExpiry");
      // a size so small that the strike rounds to nothing
      await expect(layer.writeCall(usd.target, USD(100), e, USD(2), false, { value: 1000n })).to.be.revertedWithCustomError(layer, "BadStrike");
      await expect(layer.writeCall(usd.target, 2n ** 128n, e, USD(2), false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadStrike");
      await expect(layer.writeCall(usd.target, USD(100), e, 2n ** 128n, false, { value: OKB(1) })).to.be.revertedWithCustomError(layer, "BadPremium");
    });
  });

  describe("writing a put", function () {
    it("pulls size times strike in dollars and locks it", async function () {
      const before = await usd.balanceOf(writer.address);
      const id = await put({ size: OKB(2.5), strike: USD(85) });
      expect(before - (await usd.balanceOf(writer.address))).to.equal(USD(212.5));
      expect(await usd.balanceOf(at)).to.equal(USD(212.5));
      expect((await layer.get(id)).put).to.equal(true);
      expect(await layer.cost(OKB(2.5), USD(85))).to.equal(USD(212.5));
      await covered();
    });

    it("needs the dollars to be there and approved", async function () {
      const e = await soon();
      await usd.connect(writer).approve(at, 0);
      await expect(layer.writePut(usd.target, OKB(1), USD(85), e, USD(1), false)).to.be.revertedWithCustomError(layer, "TransferFailed");
      const poor = (await ethers.getSigners())[5];
      await usd.connect(poor).approve(at, ethers.MaxUint256);
      await expect(layer.connect(poor).writePut(usd.target, OKB(1), USD(85), e, USD(1), false)).to.be.revertedWithCustomError(layer, "TransferFailed");
      await expect(layer.writePut(usd.target, 0, USD(85), e, USD(1), false)).to.be.revertedWithCustomError(layer, "NothingLocked");
      expect(await layer.count()).to.equal(0n);
    });

    it("refuses a dollar that takes a cut on the way in", async function () {
      await usd.setFee(100);
      await expect(layer.writePut(usd.target, OKB(1), USD(85), await soon(), USD(1), false)).to.be.revertedWithCustomError(layer, "ShortTransfer");
    });

    it("works with a dollar whose transfers return nothing", async function () {
      const silent = await (await ethers.getContractFactory("SilentDollar")).deploy();
      const l2 = await (await ethers.getContractFactory("OptionsLayer")).deploy(silent.target, ZERO);
      for (const who of [writer, buyer]) {
        await silent.mint(who.address, USD(1000));
        await silent.connect(who).approve(l2.target, USD(1000));
      }
      const e = await soon();
      await l2.writePut(silent.target, OKB(1), USD(85), e, USD(1.5), false);
      await l2.connect(buyer).buy(0);
      expect(await silent.balanceOf(writer.address)).to.equal(USD(1000) - USD(85) + USD(1.5));
      await l2.connect(buyer).exercise(0, { value: OKB(1) });
      expect(await silent.balanceOf(buyer.address)).to.equal(USD(1000) - USD(1.5) + USD(85));
      await l2.writeCall(silent.target, USD(100), e, USD(2), false, { value: OKB(1) });
      await l2.connect(buyer).buy(1);
      await l2.connect(buyer).exercise(1);
      const [held, needed] = await l2.cover(silent.target);
      expect([held, needed]).to.deep.equal([0n, 0n]);
    });
  });

  describe("a premium in OKB", function () {
    const okbCall = async (o = {}) => {
      await layer.connect(o.from ?? writer).writeCall(usd.target, USD(100), await soon(), o.premium ?? OKB(0.02), true, { value: o.size ?? OKB(1) });
      return (await layer.count()) - 1n;
    };

    it("records that the premium is in OKB", async function () {
      const expiry = await soon();
      await expect(layer.writeCall(usd.target, USD(100), expiry, OKB(0.02), true, { value: OKB(1) }))
        .to.emit(layer, "Written").withArgs(0n, writer.address, false, usd.target, OKB(1), USD(100), OKB(0.02), true, expiry);
      const o = await layer.get(0);
      expect([o.okb, o.premium, o.put]).to.deep.equal([true, OKB(0.02), false]);
      const d = await layer.get(await call());
      expect(d.okb).to.equal(false);
    });

    it("moves the OKB premium from the buyer to the writer, and no dollar moves", async function () {
      const id = await okbCall();
      const w = await ethers.provider.getBalance(writer.address);
      const usdBefore = [await usd.balanceOf(writer.address), await usd.balanceOf(buyer.address)];
      await expect(layer.connect(buyer).buy(id, { value: OKB(0.02) })).to.emit(layer, "Bought").withArgs(id, buyer.address, writer.address, OKB(0.02));
      expect((await ethers.provider.getBalance(writer.address)) - w).to.equal(OKB(0.02));
      expect([await usd.balanceOf(writer.address), await usd.balanceOf(buyer.address)]).to.deep.equal(usdBefore);
      expect(await ethers.provider.getBalance(at)).to.equal(OKB(1));
      await covered();
    });

    it("needs no dollar and no approval from the buyer", async function () {
      const id = await okbCall();
      const fresh = ethers.Wallet.createRandom().connect(ethers.provider);
      await writer.sendTransaction({ to: fresh.address, value: OKB(1) });
      await layer.connect(fresh).buy(id, { value: OKB(0.02) });
      expect((await layer.get(id)).holder).to.equal(fresh.address);
    });

    it("refuses any other amount of OKB", async function () {
      const id = await okbCall();
      await expect(layer.connect(buyer).buy(id)).to.be.revertedWithCustomError(layer, "WrongValue");
      await expect(layer.connect(buyer).buy(id, { value: OKB(0.019) })).to.be.revertedWithCustomError(layer, "WrongValue");
      await expect(layer.connect(buyer).buy(id, { value: OKB(0.021) })).to.be.revertedWithCustomError(layer, "WrongValue");
      const dollars = await call();
      await expect(layer.connect(buyer).buy(dollars, { value: 1n })).to.be.revertedWithCustomError(layer, "WrongValue");
    });

    it("works for a put: dollars are locked, the premium comes in OKB", async function () {
      await layer.writePut(usd.target, OKB(1), USD(85), await soon(), OKB(0.015), true);
      const id = (await layer.count()) - 1n;
      const w = await ethers.provider.getBalance(writer.address);
      await layer.connect(buyer).buy(id, { value: OKB(0.015) });
      expect((await ethers.provider.getBalance(writer.address)) - w).to.equal(OKB(0.015));
      expect(await usd.balanceOf(at)).to.equal(USD(85));
      await covered();
      // exercising it still delivers OKB against the locked dollars
      const b = await usd.balanceOf(buyer.address);
      await layer.connect(buyer).exercise(id, { value: OKB(1) });
      expect((await usd.balanceOf(buyer.address)) - b).to.equal(USD(85));
      await covered();
    });

    it("keeps the premium for a writer whose address refuses OKB, so the sale still goes through", async function () {
      const actor = await (await ethers.getContractFactory("Actor")).deploy(at);
      await actor.writeCall(usd.target, USD(100), await soon(), OKB(0.02), true, { value: OKB(1) });
      const id = (await layer.count()) - 1n;
      await actor.set(true, 0, 0);
      await expect(layer.connect(buyer).buy(id, { value: OKB(0.02) })).to.emit(layer, "Kept").withArgs(ZERO, actor.target, OKB(0.02));
      expect((await layer.get(id)).holder).to.equal(buyer.address);
      expect(await layer.owed(ZERO, actor.target)).to.equal(OKB(0.02));
      await covered();
      await actor.set(false, 0, 0);
      await actor.withdraw(ZERO);
      expect(await layer.owed(ZERO, actor.target)).to.equal(0n);
      await covered();
    });

    it("exercises like any call: the strike in dollars for the OKB", async function () {
      const id = await okbCall();
      await layer.connect(buyer).buy(id, { value: OKB(0.02) });
      const w = await usd.balanceOf(writer.address);
      await layer.connect(buyer).exercise(id);
      expect((await usd.balanceOf(writer.address)) - w).to.equal(USD(100));
      expect(await ethers.provider.getBalance(at)).to.equal(0n);
      await covered();
    });
  });

  describe("buying", function () {
    it("moves the whole premium from the buyer to the writer", async function () {
      const id = await call({ premium: USD(2.14) });
      const w = await usd.balanceOf(writer.address);
      const b = await usd.balanceOf(buyer.address);
      await expect(layer.connect(buyer).buy(id)).to.emit(layer, "Bought").withArgs(id, buyer.address, writer.address, USD(2.14));
      expect((await usd.balanceOf(writer.address)) - w).to.equal(USD(2.14));
      expect(b - (await usd.balanceOf(buyer.address))).to.equal(USD(2.14));
      expect(await usd.balanceOf(at)).to.equal(0n);
      const o = await layer.get(id);
      expect([o.state, o.holder]).to.deep.equal([S.Sold, buyer.address]);
    });

    it("pays in the dollar the writer named", async function () {
      const id = await call({ quote: usdt.target });
      const w = await usdt.balanceOf(writer.address);
      await layer.connect(buyer).buy(id);
      expect((await usdt.balanceOf(writer.address)) - w).to.equal(USD(2));
    });

    it("cannot be done twice, by the writer, late, or without the money", async function () {
      const id = await call();
      await expect(layer.buy(id)).to.be.revertedWithCustomError(layer, "OwnOption");
      await usd.connect(other).approve(at, 0);
      await expect(layer.connect(other).buy(id)).to.be.revertedWithCustomError(layer, "TransferFailed");
      await layer.connect(buyer).buy(id);
      await expect(layer.connect(other).buy(id)).to.be.revertedWithCustomError(layer, "WrongState");
      await expect(layer.connect(buyer).buy(99)).to.be.revertedWithCustomError(layer, "NoSuchOption");
      const late = await call({ expiry: await soon(1) });
      await time.increase(DAY + 5);
      await expect(layer.connect(buyer).buy(late)).to.be.revertedWithCustomError(layer, "TooLate");
    });
  });

  describe("exercising a call", function () {
    it("the holder pays the strike and takes the OKB", async function () {
      const id = await call({ size: OKB(2), strike: USD(100) });
      await layer.connect(buyer).buy(id);
      const w = await usd.balanceOf(writer.address);
      const tx = layer.connect(buyer).exercise(id);
      await expect(tx).to.emit(layer, "Exercised").withArgs(id, buyer.address, OKB(2), USD(200));
      await expect(tx).to.changeEtherBalances([buyer, layer], [OKB(2), -OKB(2)]);
      expect((await usd.balanceOf(writer.address)) - w).to.equal(USD(200));
      expect((await layer.get(id)).state).to.equal(S.Exercised);
      await covered();
    });

    it("only the holder, only once, only in time, and without OKB attached", async function () {
      const id = await call();
      await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "WrongState");
      await layer.connect(buyer).buy(id);
      await expect(layer.connect(other).exercise(id)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.exercise(id)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.connect(buyer).exercise(id, { value: 1 })).to.be.revertedWithCustomError(layer, "WrongValue");
      await layer.connect(buyer).exercise(id);
      await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "WrongState");
      const late = await call({ expiry: await soon(1) });
      await layer.connect(buyer).buy(late);
      await time.increase(DAY + 5);
      await expect(layer.connect(buyer).exercise(late)).to.be.revertedWithCustomError(layer, "TooLate");
    });

    it("works at the very last second and not one second later", async function () {
      const expiry = await soon(2);
      const a = await call({ expiry });
      const b = await call({ expiry });
      await layer.connect(buyer).buy(a);
      await layer.connect(buyer).buy(b);
      await time.increaseTo(expiry - 3);
      await expect(layer.reclaim(b)).to.be.revertedWithCustomError(layer, "TooEarly");
      await time.setNextBlockTimestamp(expiry);
      await layer.connect(buyer).exercise(a);
      expect((await ethers.provider.getBlock("latest")).timestamp).to.equal(expiry);
      await expect(layer.connect(buyer).exercise(b)).to.be.revertedWithCustomError(layer, "TooLate");
      await layer.reclaim(b);
    });

    it("a writer the dollar refuses cannot block the holder", async function () {
      const id = await call({ size: OKB(1), strike: USD(100) });
      await layer.connect(buyer).buy(id);
      await usd.setBlocked(writer.address, true);
      const tx = layer.connect(buyer).exercise(id);
      await expect(tx).to.emit(layer, "Kept").withArgs(usd.target, writer.address, USD(100));
      await expect(tx).to.changeEtherBalance(buyer, OKB(1));
      expect(await layer.owed(usd.target, writer.address)).to.equal(USD(100));
      await covered();
      await expect(layer.withdraw(usd.target)).to.be.revertedWithCustomError(layer, "TransferFailed");
      await usd.setBlocked(writer.address, false);
      const w = await usd.balanceOf(writer.address);
      await expect(layer.withdraw(usd.target)).to.emit(layer, "Withdrawn").withArgs(usd.target, writer.address, USD(100));
      expect((await usd.balanceOf(writer.address)) - w).to.equal(USD(100));
      await expect(layer.withdraw(usd.target)).to.be.revertedWithCustomError(layer, "NothingLocked");
      await covered();
    });

    it("fails whole when the holder cannot pay the strike", async function () {
      const id = await call();
      await layer.connect(buyer).buy(id);
      await usd.connect(buyer).approve(at, 0);
      await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "TransferFailed");
      expect((await layer.get(id)).state).to.equal(S.Sold);
      await covered();
    });
  });

  describe("exercising a put", function () {
    it("the holder delivers the OKB and takes the dollars", async function () {
      const id = await put({ size: OKB(2), strike: USD(85) });
      await layer.connect(buyer).buy(id);
      const b = await usd.balanceOf(buyer.address);
      const tx = layer.connect(buyer).exercise(id, { value: OKB(2) });
      await expect(tx).to.changeEtherBalances([buyer, writer, layer], [-OKB(2), OKB(2), 0n]);
      expect((await usd.balanceOf(buyer.address)) - b).to.equal(USD(170));
      expect(await usd.balanceOf(at)).to.equal(0n);
      await covered();
    });

    it("needs exactly the size in OKB", async function () {
      const id = await put({ size: OKB(2) });
      await layer.connect(buyer).buy(id);
      await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "WrongValue");
      await expect(layer.connect(buyer).exercise(id, { value: OKB(1.99) })).to.be.revertedWithCustomError(layer, "WrongValue");
      await expect(layer.connect(buyer).exercise(id, { value: OKB(2.01) })).to.be.revertedWithCustomError(layer, "WrongValue");
    });

    it("a writer that refuses OKB cannot block the holder", async function () {
      const actor = await (await ethers.getContractFactory("Actor")).deploy(at);
      await usd.mint(actor.target, USD(1000));
      await actor.approve(usd.target, ethers.MaxUint256);
      await actor.writePut(usd.target, OKB(1), USD(85), await soon(), USD(1), false);
      await actor.set(true, 0, 0);
      await layer.connect(buyer).buy(0);
      const b = await usd.balanceOf(buyer.address);
      await expect(layer.connect(buyer).exercise(0, { value: OKB(1) })).to.emit(layer, "Kept").withArgs(ZERO, actor.target, OKB(1));
      expect((await usd.balanceOf(buyer.address)) - b).to.equal(USD(85));
      expect(await layer.owed(ZERO, actor.target)).to.equal(OKB(1));
      await covered();
      await expect(actor.withdraw(ZERO)).to.be.revertedWithCustomError(layer, "TransferFailed");
      await actor.set(false, 0, 0);
      await expect(actor.withdraw(ZERO)).to.changeEtherBalances([actor, layer], [OKB(1), -OKB(1)]);
      await covered();
    });
  });

  describe("taking the collateral back", function () {
    it("cancel: by the writer, while nobody holds it", async function () {
      const c = await call({ size: OKB(3) });
      const p = await put({ size: OKB(1), strike: USD(85) });
      await expect(layer.connect(other).cancel(c)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.cancel(c)).to.changeEtherBalance(writer, OKB(3));
      const w = await usd.balanceOf(writer.address);
      await expect(layer.cancel(p)).to.emit(layer, "Cancelled").withArgs(p);
      expect((await usd.balanceOf(writer.address)) - w).to.equal(USD(85));
      await expect(layer.cancel(c)).to.be.revertedWithCustomError(layer, "WrongState");
      await expect(layer.connect(buyer).buy(c)).to.be.revertedWithCustomError(layer, "WrongState");
      const sold = await call();
      await layer.connect(buyer).buy(sold);
      await expect(layer.cancel(sold)).to.be.revertedWithCustomError(layer, "WrongState");
      await layer.connect(buyer).exercise(sold);
      await covered();
    });

    it("reclaim: only after expiry, sold or not, never after an exercise", async function () {
      const expiry = await soon(3);
      const sold = await call({ expiry, size: OKB(2) });
      const unsold = await put({ expiry });
      const used = await call({ expiry });
      await layer.connect(buyer).buy(sold);
      await layer.connect(buyer).buy(used);
      await layer.connect(buyer).exercise(used);
      await expect(layer.reclaim(sold)).to.be.revertedWithCustomError(layer, "TooEarly");
      await time.increaseTo(expiry + 1);
      await expect(layer.connect(buyer).reclaim(sold)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.reclaim(sold)).to.changeEtherBalance(writer, OKB(2));
      await expect(layer.reclaim(unsold)).to.emit(layer, "Reclaimed").withArgs(unsold);
      await expect(layer.reclaim(used)).to.be.revertedWithCustomError(layer, "WrongState");
      await expect(layer.reclaim(sold)).to.be.revertedWithCustomError(layer, "WrongState");
      expect((await layer.get(sold)).state).to.equal(S.Expired);
      await covered();
    });
  });

  describe("handing an option on", function () {
    it("the new holder exercises, the old one cannot", async function () {
      const id = await call();
      await layer.connect(buyer).buy(id);
      await expect(layer.connect(other).hand(id, other.address)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.connect(buyer).hand(id, ZERO)).to.be.revertedWithCustomError(layer, "OwnOption");
      await expect(layer.connect(buyer).hand(id, writer.address)).to.be.revertedWithCustomError(layer, "OwnOption");
      await expect(layer.connect(buyer).hand(id, other.address)).to.emit(layer, "Handed").withArgs(id, buyer.address, other.address);
      await expect(layer.connect(buyer).exercise(id)).to.be.revertedWithCustomError(layer, "NotYours");
      await expect(layer.connect(other).exercise(id)).to.changeEtherBalance(other, OKB(1));
    });
  });

  describe("coming back in while being paid", function () {
    it("a holder contract cannot exercise twice", async function () {
      const actor = await (await ethers.getContractFactory("Actor")).deploy(at);
      await usd.mint(actor.target, USD(1000));
      await actor.approve(usd.target, ethers.MaxUint256);
      const a = await call();
      const b = await call();
      await actor.buy(a);
      await actor.buy(b);
      await actor.set(false, 2, b);
      await actor.exercise(a);
      expect(await actor.reentryFailed()).to.equal(true);
      expect((await layer.get(a)).state).to.equal(S.Exercised);
      expect((await layer.get(b)).state).to.equal(S.Sold);
      expect(await ethers.provider.getBalance(actor.target)).to.equal(OKB(1));
      await covered();
    });

    it("a writer contract cannot cancel twice or reclaim inside a cancel", async function () {
      const actor = await (await ethers.getContractFactory("Actor")).deploy(at);
      await actor.writeCall(usd.target, USD(100), await soon(), USD(2), false, { value: OKB(1) });
      await actor.writeCall(usd.target, USD(100), await soon(), USD(2), false, { value: OKB(1) });
      await actor.set(false, 1, 1);
      await actor.cancel(0);
      expect(await actor.reentryFailed()).to.equal(true);
      expect((await layer.get(1)).state).to.equal(S.Open);
      expect(await ethers.provider.getBalance(at)).to.equal(OKB(1));
      await covered();
    });
  });

  describe("reading", function () {
    it("pages through the book", async function () {
      for (let i = 0; i < 5; i++) await call({ strike: USD(100 + i) });
      expect(await layer.count()).to.equal(5n);
      expect((await layer.page(0, 3)).map((o) => o.strike)).to.deep.equal([USD(100), USD(101), USD(102)]);
      expect((await layer.page(3, 50)).map((o) => o.strike)).to.deep.equal([USD(103), USD(104)]);
      expect(await layer.page(5, 10)).to.deep.equal([]);
      expect(await layer.page(0, 0)).to.deep.equal([]);
      await expect(layer.get(5)).to.be.revertedWithCustomError(layer, "NoSuchOption");
    });

    it("what it holds is what it owes, through a long mixed run", async function () {
      const who = [writer, buyer, other];
      let seed = 7;
      const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
      const ids = [];
      for (let step = 0; step < 90; step++) {
        const a = who[rnd(3)];
        const roll = rnd(10);
        if (roll < 3 || ids.length === 0) {
          const quote = rnd(2) ? usd.target : usdt.target;
          const size = OKB(1 + rnd(5)) / 4n;
          const inOkb = rnd(2) === 1, premium = inOkb ? OKB(0.01 * (1 + rnd(4))) : USD(1 + rnd(4));
          if (rnd(2)) await layer.connect(a).writeCall(quote, USD(90 + rnd(30)), await soon(1 + rnd(9)), premium, inOkb, { value: size });
          else await layer.connect(a).writePut(quote, size, USD(70 + rnd(25)), await soon(1 + rnd(9)), premium, inOkb);
          ids.push((await layer.count()) - 1n);
        } else {
          const id = ids[rnd(ids.length)];
          const o = await layer.get(id);
          const now = await time.latest();
          try {
            if (roll < 6) await layer.connect(a).buy(id, { value: o.okb ? o.premium : 0n });
            else if (roll < 8) await layer.connect(a).exercise(id, { value: o.put ? o.size : 0n });
            else if (roll < 9) await layer.connect(a).cancel(id);
            else { if (now <= Number(o.expiry) && rnd(3) === 0) await time.increase(2 * DAY); await layer.connect(a).reclaim(id); }
          } catch (e) { if (!/reverted with custom error/.test(String(e.message))) throw e; }
        }
        await covered();
      }
      // close everything that can still be closed: nothing may stay behind
      await time.increase(400 * DAY);
      for (const id of ids) {
        const o = await layer.get(id);
        if (o.state === S.Open || o.state === S.Sold) await layer.connect(who.find((w) => w.address === o.writer)).reclaim(id);
      }
      expect(await ethers.provider.getBalance(at)).to.equal(0n);
      expect(await usd.balanceOf(at)).to.equal(0n);
      expect(await usdt.balanceOf(at)).to.equal(0n);
      await covered();
    });

    it("stray money sent to it changes nothing for anybody", async function () {
      await expect(writer.sendTransaction({ to: at, value: OKB(1) })).to.be.reverted;
      await usd.mint(at, USD(50));
      const id = await put();
      await layer.connect(buyer).buy(id);
      await layer.connect(buyer).exercise(id, { value: OKB(1) });
      const [held, needed] = await layer.cover(usd.target);
      expect([held, needed]).to.deep.equal([USD(50), 0n]);
    });
  });
});
