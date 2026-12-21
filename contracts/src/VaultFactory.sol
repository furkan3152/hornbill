// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {BondVault} from "./BondVault.sol";

/// @title VaultFactory
/// @notice Gives every LMS key one vault address, known before the vault exists.
/// Tokens can be sent there first; the vault is deployed on its first withdrawal.
contract VaultFactory {
    address public immutable implementation;

    event VaultDeployed(address indexed vault);

    constructor() {
        implementation = address(new BondVault());
    }

    function vaultOf(bytes16 id, bytes32 root) public view returns (address) {
        return Clones.predictDeterministicAddressWithImmutableArgs(implementation, abi.encode(id, root), 0);
    }

    /// @notice Deploys the vault for a key. Does nothing if it already exists.
    function deploy(bytes16 id, bytes32 root) public returns (BondVault vault) {
        address a = vaultOf(id, root);
        if (a.code.length == 0) {
            Clones.cloneDeterministicWithImmutableArgs(implementation, abi.encode(id, root), 0);
            emit VaultDeployed(a);
        }
        return BondVault(payable(a));
    }

    /// @notice Deploys the vault if needed and runs a signed instruction on it.
    function deployAndExecute(
        bytes16 id,
        bytes32 root,
        BondVault.Call[] calldata calls,
        uint256 deadline,
        bytes calldata sig
    ) external {
        deploy(id, root).execute(calls, deadline, sig);
    }
}
