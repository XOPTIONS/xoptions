// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Test pieces only. None of this is deployed on X Layer.

/// A six-decimal dollar with a block list, like the dollar tokens found on real chains.
contract TestDollar {
    string public name;
    string public symbol;
    uint8 public constant decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blocked;
    uint256 public feeBps; // a fee on transfer, to prove the contract refuses such a token

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory n, string memory s) {
        name = n;
        symbol = s;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
        emit Transfer(address(0), to, amount);
    }

    function setBlocked(address who, bool yes) external {
        blocked[who] = yes;
    }

    function setFee(uint256 bps) external {
        feeBps = bps;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        require(a >= amount, "allowance");
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        require(!blocked[from] && !blocked[to], "blocked");
        require(balanceOf[from] >= amount, "balance");
        uint256 fee = (amount * feeBps) / 10_000;
        balanceOf[from] -= amount;
        balanceOf[to] += amount - fee;
        totalSupply -= fee;
        emit Transfer(from, to, amount - fee);
    }
}

/// A dollar whose transfer functions return nothing, like the oldest dollar token.
contract SilentDollar {
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        require(allowance[from][msg.sender] >= amount, "allowance");
        require(balanceOf[from] >= amount, "balance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

interface ILayer {
    function writeCall(address quote, uint256 strike, uint256 expiry, uint256 premium, bool okb) external payable returns (uint256);
    function writePut(address quote, uint256 size, uint256 strike, uint256 expiry, uint256 premium, bool okb) external returns (uint256);
    function buy(uint256 id) external payable;
    function exercise(uint256 id) external payable;
    function cancel(uint256 id) external;
    function reclaim(uint256 id) external;
    function withdraw(address asset) external;
}

interface IApprove {
    function approve(address spender, uint256 amount) external;
}

/// A writer or holder that is a contract. It can refuse OKB, or try to come back in while it is being paid.
contract Actor {
    ILayer public immutable layer;
    bool public refuse;
    uint256 public reenter; // 0 none, 1 cancel, 2 exercise, 3 withdraw, 4 reclaim
    uint256 public target;
    bool public reentryFailed;

    constructor(address l) {
        layer = ILayer(l);
    }

    function set(bool r, uint256 mode, uint256 id) external {
        refuse = r;
        reenter = mode;
        target = id;
    }

    function approve(address token, uint256 amount) external {
        IApprove(token).approve(address(layer), amount);
    }

    function writeCall(address quote, uint256 strike, uint256 expiry, uint256 premium, bool okb) external payable returns (uint256) {
        return layer.writeCall{value: msg.value}(quote, strike, expiry, premium, okb);
    }

    function writePut(address quote, uint256 size, uint256 strike, uint256 expiry, uint256 premium, bool okb) external returns (uint256) {
        return layer.writePut(quote, size, strike, expiry, premium, okb);
    }

    function buy(uint256 id) external payable {
        layer.buy{value: msg.value}(id);
    }

    function exercise(uint256 id) external payable {
        layer.exercise{value: msg.value}(id);
    }

    function cancel(uint256 id) external {
        layer.cancel(id);
    }

    function reclaim(uint256 id) external {
        layer.reclaim(id);
    }

    function withdraw(address asset) external {
        layer.withdraw(asset);
    }

    receive() external payable {
        require(!refuse, "no thanks");
        if (reenter == 0) return;
        uint256 mode = reenter;
        reenter = 0;
        if (mode == 1) try layer.cancel(target) {} catch { reentryFailed = true; }
        if (mode == 2) try layer.exercise(target) {} catch { reentryFailed = true; }
        if (mode == 3) try layer.withdraw(address(0)) {} catch { reentryFailed = true; }
        if (mode == 4) try layer.reclaim(target) {} catch { reentryFailed = true; }
    }
}
