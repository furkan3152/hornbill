// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LMS} from "./LMS.sol";

interface IBalance {
    function balanceOf(address) external view returns (uint256);
}

/// @title Nest
/// @notice Holds tokens that move only with a hash-based signature (HSS, RFC 8554).
/// No owner, no admin, no upgrade, no ECDSA path. Anyone may submit a signed
/// instruction and pay its gas; the submitter cannot change it.
/// @dev Deployed by NestFactory as a minimal clone. The key is part of the
/// clone's code, so the address commits to it.
contract Nest {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    /// @notice `holder` must end up with at least `least` more of `token` than
    /// it had before the calls, or none of them happens. Token zero is BNB.
    struct Gain {
        address token;
        address holder;
        uint256 least;
    }

    /// @notice What the owner signs.
    struct Order {
        Call[] calls;
        Gain[] gains;
        /// Gas the calls need. With less, the order is refused and its leaf stays unused.
        uint256 gas;
        uint256 deadline;
    }

    bytes32 private constant DOMAIN = keccak256("Hornbill.Nest.v1");

    /// @notice Leaves that can never sign again.
    mapping(uint32 leaf => bool) public used;

    event Executed(uint32 indexed leaf, bytes32 indexed digest);
    /// @notice The order was signed correctly but its calls failed. Nothing moved, and the leaf is used up.
    event Failed(uint32 indexed leaf, bytes32 indexed digest, bytes reason);

    error Expired();
    error LeafAlreadyUsed(uint32 leaf);
    error InvalidSignature();
    error NotEnoughGas();
    error OnlySelf();
    error TooLittleArrived(address token, address holder, uint256 gained, uint256 least);

    receive() external payable {}

    /// @notice The top LMS key: identifier I and Merkle root T[1].
    function key() public view returns (bytes16 id, bytes32 root) {
        return abi.decode(Clones.fetchCloneArgs(address(this)), (bytes16, bytes32));
    }

    /// @notice The message the key signs. Bound to this chain and this nest.
    function digest(Order calldata order) public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), order));
    }

    /// @notice Runs a signed order, all or nothing. A leaf whose signature has
    /// reached the chain is used up even when the calls fail, because a second
    /// signature on it would weaken the key.
    /// @return done False if the calls failed and nothing moved.
    function execute(Order calldata order, bytes calldata sig) external returns (bool done) {
        if (block.timestamp > order.deadline) revert Expired();
        uint32 leaf = LMS.leafHSS(sig);
        if (used[leaf]) revert LeafAlreadyUsed(leaf);

        (bytes16 id, bytes32 root) = key();
        bytes32 d = digest(order);
        if (!LMS.verifyHSS(id, root, abi.encodePacked(d), sig)) revert InvalidSignature();
        used[leaf] = true; // before the calls, so a reentrant replay fails

        // A call gets at most 63/64 of the gas left. Without this check a submitter
        // could starve the calls and use up the leaf for nothing.
        if ((gasleft() - gasleft() / 64) < order.gas + 10_000) revert NotEnoughGas();
        try this.run(order.calls, order.gains) {
            emit Executed(leaf, d);
            return true;
        } catch (bytes memory reason) {
            emit Failed(leaf, d, reason);
        }
    }

    /// @dev Only `execute` gets here. A separate call, so that a failure undoes all of it.
    function run(Call[] calldata calls, Gain[] calldata gains) external {
        if (msg.sender != address(this)) revert OnlySelf();
        uint256[] memory had = new uint256[](gains.length);
        for (uint256 i; i < gains.length; ++i) {
            had[i] = _balance(gains[i]);
        }
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
        for (uint256 i; i < gains.length; ++i) {
            uint256 has = _balance(gains[i]);
            uint256 gained = has > had[i] ? has - had[i] : 0;
            if (gained < gains[i].least) revert TooLittleArrived(gains[i].token, gains[i].holder, gained, gains[i].least);
        }
    }

    function _balance(Gain calldata g) private view returns (uint256) {
        return g.token == address(0) ? g.holder.balance : IBalance(g.token).balanceOf(g.holder);
    }
}
