// The chain and the tokens. Addresses were read on X Layer; the contract checks nothing here.
export const XLAYER = {
  id: 196,
  hex: "0xc4",
  name: "X Layer",
  currency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpc: ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"],
  explorer: "https://web3.okx.com/explorer/xlayer",
};

// The two dollars an option can be quoted in, in the order the contract was given them.
export const DOLLARS = [
  { address: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736", symbol: "USD₮0", decimals: 6 },
  { address: "0x1E4a5963aBFD975d8c9021ce480b42188849D41d", symbol: "USDT", decimals: 6 },
];
