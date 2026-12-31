// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface ILayer {
    struct Option {
        address writer;
        address holder;
        address quote;
        bool put;
        bool okb;
        uint8 state;
        uint64 expiry;
        uint128 size;
        uint128 strike;
        uint128 premium;
    }

    function get(uint256 id) external view returns (Option memory);

    function hand(uint256 id, address to) external;
}

/// @title Quantum Keeper
/// @notice Holds options of the options layer behind a hash-based key instead of a wallet's key.
///         An option handed to the keeper leaves it only with a Winternitz one-time signature,
///         checked here, on the chain. The security of such a signature rests on SHA-256 alone,
///         which is why it is called post-quantum. No owner, no fee, no upgrade.
///
///         What this does not change: the chain itself, the wallet that pays the gas and the
///         writer's side of an option still sign with the chain's usual keys.
contract QuantumKeeper {
    /// @dev Winternitz, 16 steps a chain: 64 chains carry the 256 bits of the message, 3 carry its checksum.
    uint256 public constant CHAINS = 67;
    uint256 private constant TOP = 15;
    uint256 private constant SOLD = 2;
    bytes32 public constant DOMAIN = keccak256("xoptions.keeper.v1");

    struct Account {
        bytes32 key; // the one-time public key that may sign next
        uint64 uses; // how many keys this account has used: the index of the current one
    }

    ILayer public immutable layer;

    Account[] private accounts;

    /// @notice Option id -> account that guards it, plus one. Zero: not expected here.
    mapping(uint256 => uint256) private slot;

    event Opened(uint256 indexed account, bytes32 key);
    event Expected(uint256 indexed option, uint256 indexed account, address indexed from);
    event Released(uint256 indexed option, uint256 indexed account, address indexed to);

    error NoSuchAccount();
    error EmptyKey();
    error NotTheHolder();
    error NotHeld();
    error NotGuarded();
    error BadSignature();

    constructor(address layer_) {
        layer = ILayer(layer_);
    }

    // ---------------------------------------------------------------- accounts

    /// @notice Open an account guarded by a one-time public key. Anybody may; it holds nothing yet.
    function open(bytes32 key) external returns (uint256 account) {
        if (key == bytes32(0)) revert EmptyKey();
        account = accounts.length;
        accounts.push(Account(key, 0));
        emit Opened(account, key);
    }

    // ---------------------------------------------------------------- in

    /// @notice Say which account will guard an option, before handing it to the keeper.
    ///         Only the option's present holder may, and only while the option is held.
    ///         The holder then calls hand(option, keeper) on the options layer.
    function expect(uint256 option, uint256 account) external {
        if (account >= accounts.length) revert NoSuchAccount();
        ILayer.Option memory o = layer.get(option);
        if (o.state != SOLD) revert NotHeld();
        if (o.holder != msg.sender) revert NotTheHolder();
        slot[option] = account + 1;
        emit Expected(option, account, msg.sender);
    }

    // ---------------------------------------------------------------- out

    /// @notice Hand a guarded option to `to`. Anybody may send this: what counts is the signature,
    ///         made with the account's current one-time key over this exact request. The key is
    ///         then spent, and `next` takes its place.
    function release(uint256 option, address to, bytes32 next, bytes32[67] calldata signature) external {
        uint256 s = slot[option];
        if (s == 0) revert NotGuarded();
        if (next == bytes32(0)) revert EmptyKey();
        uint256 account = s - 1;
        Account storage a = accounts[account];
        if (!verify(a.key, digest(account, a.uses, option, to, next), signature)) revert BadSignature();
        a.key = next;
        a.uses += 1;
        slot[option] = 0;
        emit Released(option, account, to);
        // reverts if the keeper does not hold the option, if it is no longer held, or if `to` cannot hold it
        layer.hand(option, to);
    }

    // ---------------------------------------------------------------- reading

    function count() external view returns (uint256) {
        return accounts.length;
    }

    function account(uint256 id) external view returns (bytes32 key, uint256 uses) {
        if (id >= accounts.length) revert NoSuchAccount();
        Account storage a = accounts[id];
        return (a.key, a.uses);
    }

    /// @notice Whether the keeper holds this option, and for which account.
    function guard(uint256 option) external view returns (bool held, uint256 account_) {
        uint256 s = slot[option];
        if (s == 0) return (false, 0);
        ILayer.Option memory o = layer.get(option);
        return (o.holder == address(this) && o.state == SOLD, s - 1);
    }

    /// @notice What a release signs: this chain, this keeper, the account, its key number, the option,
    ///         the receiver and the next key. Nothing signed for one of them is valid for another.
    function digest(uint256 account_, uint256 uses, uint256 option, address to, bytes32 next) public view returns (bytes32) {
        return sha256(abi.encode(DOMAIN, block.chainid, address(this), account_, uses, option, to, next));
    }

    /// @notice Check a Winternitz one-time signature of `message` against the public key `key`.
    function verify(bytes32 key, bytes32 message, bytes32[67] calldata signature) public pure returns (bool) {
        bytes memory ends = new bytes(CHAINS * 32);
        uint256 sum = 0;
        for (uint256 i = 0; i < CHAINS; i++) {
            uint256 d;
            if (i < 64) {
                uint8 b = uint8(message[i >> 1]);
                d = (i & 1) == 0 ? b >> 4 : b & 15;
                sum += TOP - d;
            } else {
                d = (sum >> (4 * (66 - i))) & 15;
            }
            bytes32 x = signature[i];
            for (uint256 j = d; j < TOP; j++) {
                x = sha256(abi.encodePacked(uint8(i), uint8(j), x));
            }
            assembly {
                mstore(add(add(ends, 32), mul(i, 32)), x)
            }
        }
        return sha256(ends) == key;
    }
}
