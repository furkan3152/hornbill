// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Returns false instead of failing while paused, as ERC-20 allows.
contract SilentToken {
    mapping(address => uint256) public balanceOf;
    bool paused;

    function mint(address to, uint256 n) external {
        balanceOf[to] += n;
    }

    function pause() external {
        paused = true;
    }

    function transfer(address to, uint256 n) external returns (bool) {
        if (paused) return false;
        balanceOf[msg.sender] -= n;
        balanceOf[to] += n;
        return true;
    }
}

/// Pays out what it is told, to whom it is told.
contract BadSwap {
    SilentToken immutable token;

    constructor(SilentToken t) {
        token = t;
    }

    function swap(address to, uint256 out) external {
        token.transfer(to, out);
    }
}
