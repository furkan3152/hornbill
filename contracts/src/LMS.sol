// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title LMS and two-level HSS signature verification (RFC 8554)
/// @notice One parameter set only: LMS_SHA256_M32_H10 with LMOTS_SHA256_N32_W4,
/// on both levels. Security rests on SHA-256 alone. A two-level key has 2^20
/// leaves and must never sign two messages with the same one; callers track used leaves.
library LMS {
    uint32 internal constant LMS_TYPE = 6; // LMS_SHA256_M32_H10
    uint32 internal constant OTS_TYPE = 3; // LMOTS_SHA256_N32_W4
    uint32 internal constant LEAVES = 1024;

    /// q(4) || otsType(4) || C(32) || y(67*32) || lmsType(4) || path(10*32)
    uint256 internal constant SIGNATURE_LENGTH = 2508;
    uint256 private constant Y_OFFSET = 40;
    uint256 private constant LMS_TYPE_OFFSET = 2184;
    uint256 private constant PATH_OFFSET = 2188;

    /// Nspk(4) || sig[0] by the top key || pub[1](56) || sig[1] by the lower key
    uint256 internal constant HSS_LENGTH = 5076;
    uint256 private constant PUB_OFFSET = 2512;
    uint256 private constant SIG_OFFSET = 2568;

    /// @notice Leaf of a two-level signature: 1,024 per lower key, counted across all of them.
    /// Reverts on out-of-bounds if too short.
    function leafHSS(bytes calldata sig) internal pure returns (uint32) {
        uint32 q0 = uint32(bytes4(sig[4:8]));
        uint32 q1 = uint32(bytes4(sig[SIG_OFFSET:SIG_OFFSET + 4]));
        // Out of range on either level: verification refuses it anyway, and no valid leaf is hidden behind it.
        if (q0 >= LEAVES || q1 >= LEAVES) return type(uint32).max;
        return q0 * LEAVES + q1;
    }

    /// @notice True only if the top key (`id`, `root`) signed a lower key that signed `message`.
    function verifyHSS(bytes16 id, bytes32 root, bytes memory message, bytes calldata sig) internal view returns (bool) {
        if (sig.length != HSS_LENGTH || uint32(bytes4(sig[0:4])) != 1) return false;
        bytes calldata pub = sig[PUB_OFFSET:SIG_OFFSET];
        if (uint32(bytes4(pub[0:4])) != LMS_TYPE || uint32(bytes4(pub[4:8])) != OTS_TYPE) return false;
        return verify(id, root, pub, sig[4:PUB_OFFSET]) && verify(bytes16(pub[8:24]), bytes32(pub[24:56]), message, sig[SIG_OFFSET:]);
    }

    /// @notice Leaf index of a signature. Reverts on out-of-bounds if shorter than 4 bytes.
    function leaf(bytes calldata sig) internal pure returns (uint32) {
        return uint32(bytes4(sig[0:4]));
    }

    /// @notice True only if `sig` is a valid signature of `message` under (`id`, `root`).
    function verify(bytes16 id, bytes32 root, bytes memory message, bytes calldata sig) internal view returns (bool) {
        if (sig.length != SIGNATURE_LENGTH) return false;
        uint32 q = leaf(sig);
        if (q >= LEAVES) return false;
        if (uint32(bytes4(sig[4:8])) != OTS_TYPE) return false;
        if (uint32(bytes4(sig[LMS_TYPE_OFFSET:LMS_TYPE_OFFSET + 4])) != LMS_TYPE) return false;

        // Q = H(I || q || D_MESG || C || message)
        bytes32 h = sha256(abi.encodePacked(id, q, uint16(0x8181), bytes32(sig[8:40]), message));
        return _root(id, q, _otsKey(id, q, h, sig), sig) == root;
    }

    /// @dev RFC 8554 Algorithm 4b: finish the 67 hash chains and hash their ends.
    function _otsKey(bytes16 id, uint32 q, bytes32 h, bytes calldata sig) private view returns (bytes32 k) {
        // Checksum: sum of (15 - digit) over the 64 digits of h, shifted left by 4.
        uint256 sum;
        for (uint256 i; i < 64; ++i) {
            sum += 15 - ((uint256(h) >> (4 * i)) & 0xf);
        }
        uint256 checksum = sum << 4;

        // ends = I || q || D_PBLC || z[0] || ... || z[66]
        bytes memory ends = new bytes(22 + 67 * 32);
        bytes22 prefix = bytes22(abi.encodePacked(id, q, uint16(0x8080)));
        bool ok = true;

        assembly ("memory-safe") {
            mstore(add(ends, 32), prefix)
            let out := add(ends, 54)
            // Chain input, 55 bytes: I(16) || q(4) || i(2) || j(1) || tmp(32)
            let buf := mload(0x40)
            mstore(buf, prefix)
            let tmpPtr := add(buf, 23)
            let y := add(sig.offset, Y_OFFSET)

            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let digit
                switch lt(i, 64)
                case 1 { digit := and(shr(sub(252, mul(i, 4)), h), 0xf) }
                default { digit := and(shr(sub(12, mul(sub(i, 64), 4)), checksum), 0xf) }

                mstore8(add(buf, 20), shr(8, i))
                mstore8(add(buf, 21), i)
                mstore(tmpPtr, calldataload(add(y, mul(i, 32))))
                for { let j := digit } lt(j, 15) { j := add(j, 1) } {
                    mstore8(add(buf, 22), j)
                    ok := and(ok, staticcall(gas(), 2, buf, 55, tmpPtr, 32))
                }
                mstore(add(out, mul(i, 32)), mload(tmpPtr))
            }
        }
        // A failed precompile call can only mean out of gas; never treat it as valid.
        require(ok);
        k = sha256(ends);
    }

    /// @dev RFC 8554 Algorithm 6a: climb from the leaf to the root.
    function _root(bytes16 id, uint32 q, bytes32 k, bytes calldata sig) private pure returns (bytes32 node) {
        uint32 n = LEAVES + q;
        node = sha256(abi.encodePacked(id, n, uint16(0x8282), k));
        for (uint256 i; i < 10; ++i) {
            uint256 o = PATH_OFFSET + i * 32;
            bytes32 sibling = bytes32(sig[o:o + 32]);
            (bytes32 left, bytes32 right) = n & 1 == 1 ? (sibling, node) : (node, sibling);
            n >>= 1;
            node = sha256(abi.encodePacked(id, n, uint16(0x8383), left, right));
        }
    }
}
