// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title Options Layer
/// @notice Calls and puts on OKB, settled on X Layer. Every option is backed in full by what its
///         writer locked here: OKB for a call, dollars for a put. There is no owner, no fee, no pause,
///         no upgrade and no price feed: an option is settled by delivery, at the strike its writer chose.
///
///         A call:  the writer locks OKB. Until expiry the holder may pay the strike and take the OKB.
///         A put:   the writer locks dollars. Until expiry the holder may deliver OKB and take the dollars.
///         The premium goes from the buyer's wallet to the writer's wallet in the buying transaction.
///         Its writer names it in OKB or in dollars.
contract OptionsLayer {
    enum State {
        None,
        Open, // written, on offer, nobody holds it
        Sold, // somebody holds it and may exercise it until expiry
        Exercised,
        Cancelled, // taken back by its writer before anybody bought it
        Expired // collateral taken back by its writer after expiry
    }

    struct Option {
        address writer;
        address holder;
        address quote; // the dollar token of this option
        bool put;
        bool okb; // the premium is in OKB (18 decimals) instead of the dollar token
        State state;
        uint64 expiry; // last second at which it can be bought or exercised
        uint128 size; // OKB, 18 decimals
        uint128 strike; // quote units for one whole OKB
        uint128 premium; // for the whole option: OKB when `okb` is set, quote units otherwise
    }

    uint256 public constant MAX_TERM = 365 days;
    uint256 private constant ONE = 1e18;
    uint256 private constant SEND_GAS = 40_000;

    /// @notice The two dollar tokens an option may be quoted in. The second may be the zero address.
    address public immutable quoteA;
    address public immutable quoteB;

    Option[] private book;

    /// @notice What the contract must hold of each asset: collateral of living options plus payments
    ///         waiting to be withdrawn. Key is the token, or the zero address for OKB.
    mapping(address => uint256) public obligations;
    /// @notice Payments that could not be pushed to their receiver and wait for `withdraw`.
    mapping(address => mapping(address => uint256)) public owed;

    uint256 private entered = 1;

    event Written(uint256 indexed id, address indexed writer, bool put, address quote, uint256 size, uint256 strike, uint256 premium, bool okb, uint256 expiry);
    event Bought(uint256 indexed id, address indexed holder, address indexed writer, uint256 premium);
    event Exercised(uint256 indexed id, address indexed holder, uint256 okb, uint256 dollars);
    event Cancelled(uint256 indexed id);
    event Reclaimed(uint256 indexed id);
    event Handed(uint256 indexed id, address indexed from, address indexed to);
    event Kept(address indexed asset, address indexed receiver, uint256 amount);
    event Withdrawn(address indexed asset, address indexed receiver, uint256 amount);

    error NotAQuote();
    error NothingLocked();
    error BadStrike();
    error BadPremium();
    error BadExpiry();
    error NoSuchOption();
    error WrongState();
    error TooLate();
    error TooEarly();
    error NotYours();
    error OwnOption();
    error WrongValue();
    error TransferFailed();
    error ShortTransfer();
    error Reentered();

    modifier lock() {
        if (entered != 1) revert Reentered();
        entered = 2;
        _;
        entered = 1;
    }

    constructor(address a, address b) {
        if (a == address(0) || a == b || a.code.length == 0) revert NotAQuote();
        if (b != address(0) && b.code.length == 0) revert NotAQuote();
        quoteA = a;
        quoteB = b;
    }

    // ---------------------------------------------------------------- writing

    /// @notice Write a call. The OKB sent with the call is its size and stays locked here.
    /// @param okb true to be paid the premium in OKB, false in the dollar token.
    function writeCall(address quote, uint256 strike, uint256 expiry, uint256 premium, bool okb) external payable lock returns (uint256 id) {
        uint256 size = msg.value;
        _check(quote, size, strike, expiry, premium);
        obligations[address(0)] += size;
        id = _add(msg.sender, quote, false, okb, size, strike, expiry, premium);
    }

    /// @notice Write a put. The dollars the holder could claim (size times strike) are pulled and locked here.
    /// @param okb true to be paid the premium in OKB, false in the dollar token.
    function writePut(address quote, uint256 size, uint256 strike, uint256 expiry, uint256 premium, bool okb) external lock returns (uint256 id) {
        _check(quote, size, strike, expiry, premium);
        uint256 dollars = cost(size, strike);
        obligations[quote] += dollars;
        id = _add(msg.sender, quote, true, okb, size, strike, expiry, premium);
        uint256 before = _balance(quote);
        if (!_pull(quote, msg.sender, address(this), dollars)) revert TransferFailed();
        if (_balance(quote) - before != dollars) revert ShortTransfer();
    }

    /// @notice Take an option off the market before anybody bought it. The collateral returns to its writer.
    function cancel(uint256 id) external lock {
        Option storage o = _get(id);
        if (o.writer != msg.sender) revert NotYours();
        if (o.state != State.Open) revert WrongState();
        o.state = State.Cancelled;
        emit Cancelled(id);
        _release(o);
    }

    /// @notice After expiry, the writer of an option nobody exercised takes the collateral back.
    function reclaim(uint256 id) external lock {
        Option storage o = _get(id);
        if (o.writer != msg.sender) revert NotYours();
        if (o.state != State.Sold && o.state != State.Open) revert WrongState();
        if (block.timestamp <= o.expiry) revert TooEarly();
        o.state = State.Expired;
        emit Reclaimed(id);
        _release(o);
    }

    // ---------------------------------------------------------------- holding

    /// @notice Buy an option on offer. The premium moves from the buyer to the writer, in full.
    ///         A premium in OKB is sent with this call, to the wei. A premium in dollars is pulled.
    function buy(uint256 id) external payable lock {
        Option storage o = _get(id);
        if (o.state != State.Open) revert WrongState();
        if (block.timestamp > o.expiry) revert TooLate();
        if (o.writer == msg.sender) revert OwnOption();
        o.state = State.Sold;
        o.holder = msg.sender;
        emit Bought(id, msg.sender, o.writer, o.premium);
        if (o.okb) {
            if (msg.value != o.premium) revert WrongValue();
            // pushed to the writer; kept here for them if their address refuses it, so a writer cannot block a sale
            _payNative(o.writer, o.premium);
        } else {
            if (msg.value != 0) revert WrongValue();
            if (!_pull(o.quote, msg.sender, o.writer, o.premium)) revert TransferFailed();
        }
    }

    /// @notice Exercise, at any time until expiry.
    ///         Call: the holder pays size times strike in dollars and receives the OKB.
    ///         Put:  the holder sends the OKB with this call and receives the locked dollars.
    function exercise(uint256 id) external payable lock {
        Option storage o = _get(id);
        if (o.state != State.Sold) revert WrongState();
        if (o.holder != msg.sender) revert NotYours();
        if (block.timestamp > o.expiry) revert TooLate();
        o.state = State.Exercised;
        uint256 size = o.size;
        uint256 dollars = cost(size, o.strike);
        address quote = o.quote;
        address writer = o.writer;
        emit Exercised(id, msg.sender, size, dollars);

        if (o.put) {
            if (msg.value != size) revert WrongValue();
            obligations[quote] -= dollars;
            _payNative(writer, size);
            if (!_push(quote, msg.sender, dollars)) revert TransferFailed();
        } else {
            if (msg.value != 0) revert WrongValue();
            obligations[address(0)] -= size;
            // The strike goes straight to the writer. If the token refuses that receiver, it is kept
            // here for the writer instead, so that a writer can never block an exercise.
            if (!_pull(quote, msg.sender, writer, dollars)) {
                uint256 before = _balance(quote);
                if (!_pull(quote, msg.sender, address(this), dollars)) revert TransferFailed();
                if (_balance(quote) - before != dollars) revert ShortTransfer();
                _keep(quote, writer, dollars);
            }
            _sendNative(msg.sender, size);
        }
    }

    /// @notice Give a held option to another address.
    function hand(uint256 id, address to) external lock {
        Option storage o = _get(id);
        if (o.state != State.Sold) revert WrongState();
        if (o.holder != msg.sender) revert NotYours();
        if (to == address(0) || to == o.writer) revert OwnOption();
        o.holder = to;
        emit Handed(id, msg.sender, to);
    }

    /// @notice Take a payment that could not be pushed. `asset` is a quote token, or zero for OKB.
    function withdraw(address asset) external lock {
        uint256 amount = owed[asset][msg.sender];
        if (amount == 0) revert NothingLocked();
        owed[asset][msg.sender] = 0;
        obligations[asset] -= amount;
        emit Withdrawn(asset, msg.sender, amount);
        if (asset == address(0)) _sendNative(msg.sender, amount);
        else if (!_push(asset, msg.sender, amount)) revert TransferFailed();
    }

    // ---------------------------------------------------------------- reading

    function count() external view returns (uint256) {
        return book.length;
    }

    function get(uint256 id) external view returns (Option memory) {
        return _get(id);
    }

    /// @notice `n` options starting at `from`, in the order they were written.
    function page(uint256 from, uint256 n) external view returns (Option[] memory out) {
        uint256 total = book.length;
        if (from >= total) return new Option[](0);
        uint256 end = from + n;
        if (end > total) end = total;
        out = new Option[](end - from);
        for (uint256 i = from; i < end; i++) out[i - from] = book[i];
    }

    /// @notice Dollars for `size` OKB at `strike`.
    function cost(uint256 size, uint256 strike) public pure returns (uint256) {
        return (size * strike) / ONE;
    }

    /// @notice What the contract holds of an asset and what it must hold. `asset` zero is OKB.
    function cover(address asset) external view returns (uint256 held, uint256 needed) {
        held = asset == address(0) ? address(this).balance : _balance(asset);
        needed = obligations[asset];
    }

    // ---------------------------------------------------------------- inside

    function _check(address quote, uint256 size, uint256 strike, uint256 expiry, uint256 premium) private view {
        if (quote == address(0) || (quote != quoteA && quote != quoteB)) revert NotAQuote();
        if (size == 0 || size > type(uint128).max) revert NothingLocked();
        if (strike == 0 || strike > type(uint128).max || cost(size, strike) == 0) revert BadStrike();
        if (premium == 0 || premium > type(uint128).max) revert BadPremium();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_TERM) revert BadExpiry();
    }

    function _add(address writer, address quote, bool put, bool okb, uint256 size, uint256 strike, uint256 expiry, uint256 premium) private returns (uint256 id) {
        id = book.length;
        book.push(Option(writer, address(0), quote, put, okb, State.Open, uint64(expiry), uint128(size), uint128(strike), uint128(premium)));
        emit Written(id, writer, put, quote, size, strike, premium, okb, expiry);
    }

    function _get(uint256 id) private view returns (Option storage o) {
        if (id >= book.length) revert NoSuchOption();
        o = book[id];
    }

    /// The collateral of an option goes back to its writer, who is the caller.
    function _release(Option storage o) private {
        if (o.put) {
            uint256 dollars = cost(o.size, o.strike);
            obligations[o.quote] -= dollars;
            if (!_push(o.quote, o.writer, dollars)) revert TransferFailed();
        } else {
            obligations[address(0)] -= o.size;
            _sendNative(o.writer, o.size);
        }
    }

    /// OKB to somebody who is not the caller: pushed with a small gas allowance, kept for them if refused.
    function _payNative(address to, uint256 amount) private {
        (bool ok, ) = to.call{value: amount, gas: SEND_GAS}("");
        if (!ok) _keep(address(0), to, amount);
    }

    /// OKB to the caller.
    function _sendNative(address to, uint256 amount) private {
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _keep(address asset, address receiver, uint256 amount) private {
        owed[asset][receiver] += amount;
        obligations[asset] += amount;
        emit Kept(asset, receiver, amount);
    }

    function _balance(address token) private view returns (uint256) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        if (!ok || data.length < 32) revert TransferFailed();
        return abi.decode(data, (uint256));
    }

    /// transferFrom that accepts tokens returning nothing and never reverts.
    function _pull(address token, address from, address to, uint256 amount) private returns (bool) {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(0x23b872dd, from, to, amount));
        return ok && (data.length == 0 || abi.decode(data, (bool)));
    }

    /// transfer that accepts tokens returning nothing and never reverts.
    function _push(address token, address to, uint256 amount) private returns (bool) {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        return ok && (data.length == 0 || abi.decode(data, (bool)));
    }
}
