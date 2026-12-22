// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LMS} from "../src/LMS.sol";

interface Vm {
    function readFile(string calldata) external view returns (string memory);
    function parseJsonString(string calldata, string calldata) external pure returns (string memory);
    function parseBytes(string calldata) external pure returns (bytes memory);
    function toString(uint256) external pure returns (string memory);
    function assume(bool) external pure;
}

contract Harness {
    function verify(bytes calldata pk, bytes calldata message, bytes calldata sig) external view returns (bool) {
        return LMS.verify(bytes16(pk[8:24]), bytes32(pk[24:56]), message, sig);
    }

    function verifyHSS(bytes calldata pk, bytes calldata message, bytes calldata sig) external view returns (bool, uint32) {
        return (LMS.verifyHSS(bytes16(pk[8:24]), bytes32(pk[24:56]), message, sig), LMS.leafHSS(sig));
    }
}

contract LMSTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Harness h = new Harness();
    string rfc = vm.readFile("contracts/test/vectors/rfc8554-tc2-top.json");
    string own = vm.readFile("contracts/test/vectors/ts-signer.json");

    string hss = vm.readFile("contracts/test/vectors/ts-hss.json");

    function _hex(string memory json, string memory k) internal pure returns (bytes memory) {
        return vm.parseBytes(string.concat("0x", vm.parseJsonString(json, string.concat(".", k))));
    }

    /// RFC 8554 Appendix F, test case 2, top-level signature.
    function test_rfc8554_vector() public view {
        assert(h.verify(_hex(rfc, "public_key"), _hex(rfc, "message"), _hex(rfc, "signature")));
    }

    /// Eight signatures from the TypeScript signer the app uses.
    function test_typescript_signer_vectors() public view {
        bytes memory pk = _hex(own, "public_key");
        for (uint256 i; i < 8; ++i) {
            string memory n = vm.toString(i);
            assert(h.verify(pk, _hex(own, string.concat("message_", n)), _hex(own, string.concat("signature_", n))));
        }
    }

    function testFuzz_any_changed_signature_byte_fails(uint256 pos, uint8 flip) public view {
        vm.assume(flip != 0);
        bytes memory sig = _hex(rfc, "signature");
        pos %= sig.length;
        sig[pos] = bytes1(uint8(sig[pos]) ^ flip);
        assert(!h.verify(_hex(rfc, "public_key"), _hex(rfc, "message"), sig));
    }

    function testFuzz_any_changed_message_byte_fails(uint256 pos, uint8 flip) public view {
        vm.assume(flip != 0);
        bytes memory m = _hex(rfc, "message");
        pos %= m.length;
        m[pos] = bytes1(uint8(m[pos]) ^ flip);
        assert(!h.verify(_hex(rfc, "public_key"), m, _hex(rfc, "signature")));
    }

    function testFuzz_any_changed_key_byte_fails(uint256 pos, uint8 flip) public view {
        vm.assume(flip != 0);
        bytes memory pk = _hex(rfc, "public_key");
        pos = 8 + (pos % 48);
        pk[pos] = bytes1(uint8(pk[pos]) ^ flip);
        assert(!h.verify(pk, _hex(rfc, "message"), _hex(rfc, "signature")));
    }

    function test_wrong_length_fails() public view {
        bytes memory sig = _hex(rfc, "signature");
        bytes memory pk = _hex(rfc, "public_key");
        bytes memory m = _hex(rfc, "message");
        assert(!h.verify(pk, m, bytes.concat(sig, hex"00")));
        assembly { mstore(sig, 2507) }
        assert(!h.verify(pk, m, sig));
    }

    /// Two-level signatures from the TypeScript signer the app uses: first, middle and last leaf.
    function test_hss_vectors() public view {
        bytes memory pk = _hex(hss, "public_key");
        uint32[3] memory leaves = [uint32(0), 777_777, 1_048_575];
        for (uint256 i; i < 3; ++i) {
            string memory n = vm.toString(i);
            (bool ok, uint32 leaf) = h.verifyHSS(pk, _hex(hss, "message"), _hex(hss, string.concat("signature_", n)));
            assert(ok && leaf == leaves[i]);
        }
    }

    function testFuzz_any_changed_hss_byte_fails(uint256 pos, uint8 flip) public view {
        vm.assume(flip != 0);
        bytes memory sig = _hex(hss, "signature_1");
        pos %= sig.length;
        sig[pos] = bytes1(uint8(sig[pos]) ^ flip);
        (bool ok,) = h.verifyHSS(_hex(hss, "public_key"), _hex(hss, "message"), sig);
        assert(!ok);
    }
}
