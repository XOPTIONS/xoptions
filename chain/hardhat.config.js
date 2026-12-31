require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");

// Tests run in process on the built-in network. The only network named here is the local test chain.
/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  networks: { localhost: { url: "http://127.0.0.1:8547" } },
  solidity: {
    version: "0.8.26",
    settings: { optimizer: { enabled: true, runs: 800 }, evmVersion: "paris" },
  },
};
