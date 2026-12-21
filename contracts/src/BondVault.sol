// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {LMS} from "./LMS.sol";

/// @title BondVault
/// @notice Holds tokens that move only with an LMS (hash-based) signature.
/// No owner, no admin, no upgrade, no ECDSA path. Anyone may submit a signed
/// instruction and pay its gas; the submitter cannot change it.
/// @dev Deployed by VaultFactory as a minimal clone. The key is part of the
/// clone's code, so the vault address commits to it.
contract BondVault {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    bytes32 private constant DOMAIN = keccak256("Hornbill.BondVault.v1");

    /// @notice Lowest leaf the vault still accepts. Each signature uses up its leaf and all below it.
    uint32 public nextLeaf;

    event Executed(uint32 indexed leaf, bytes32 indexed digest);

    error Expired();
    error LeafAlreadyUsed(uint32 leaf, uint32 nextLeaf);
    error InvalidSignature();

    receive() external payable {}

    /// @notice The LMS key: identifier I and Merkle root T[1].
    function key() public view returns (bytes16 id, bytes32 root) {
        return abi.decode(Clones.fetchCloneArgs(address(this)), (bytes16, bytes32));
    }

    /// @notice The message the LMS key signs. Bound to this chain and this vault.
    function digest(Call[] calldata calls, uint256 deadline) public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), calls, deadline));
    }

    /// @notice Runs `calls` in order, all or nothing, if `sig` signs them.
    function execute(Call[] calldata calls, uint256 deadline, bytes calldata sig) external {
        if (block.timestamp > deadline) revert Expired();
        uint32 leaf = LMS.leaf(sig);
        if (leaf < nextLeaf) revert LeafAlreadyUsed(leaf, nextLeaf);

        (bytes16 id, bytes32 root) = key();
        bytes32 d = digest(calls, deadline);
        if (!LMS.verify(id, root, abi.encodePacked(d), sig)) revert InvalidSignature();
        nextLeaf = leaf + 1; // before the calls, so a reentrant replay fails

        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
        emit Executed(leaf, d);
    }
}
