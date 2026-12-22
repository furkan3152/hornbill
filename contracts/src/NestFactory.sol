// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Nest} from "./Nest.sol";

/// @title NestFactory
/// @notice Gives every key one nest address, known before the nest exists.
/// Tokens can be sent there first; the nest is deployed on its first withdrawal.
contract NestFactory {
    address public immutable implementation;

    event NestDeployed(address indexed nest);

    constructor() {
        implementation = address(new Nest());
    }

    function nestOf(bytes16 id, bytes32 root) public view returns (address) {
        return Clones.predictDeterministicAddressWithImmutableArgs(implementation, abi.encode(id, root), 0);
    }

    /// @notice Deploys the nest for a key. Does nothing if it already exists.
    function deploy(bytes16 id, bytes32 root) public returns (Nest nest) {
        address a = nestOf(id, root);
        if (a.code.length == 0) {
            Clones.cloneDeterministicWithImmutableArgs(implementation, abi.encode(id, root), 0);
            emit NestDeployed(a);
        }
        return Nest(payable(a));
    }

    /// @notice Deploys the nest if needed and runs a signed order on it.
    function deployAndExecute(bytes16 id, bytes32 root, Nest.Order calldata order, bytes calldata sig) external returns (bool done) {
        return deploy(id, root).execute(order, sig);
    }
}
