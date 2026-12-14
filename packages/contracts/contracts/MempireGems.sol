// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title Mempire Gems (GEM)
/// @notice An ERC-7984 confidential token (OpenZeppelin's ERC7984 on the Zama Protocol). Every balance and every amount
///         is encrypted; a holder's balance is readable only by the holder (FHE ACL). The arena is the only minter: it
///         mints an FHE-random amount to each match winner and a daily streak reward, and burns gems in the skin shop
///         with an encrypted balance check (a short balance burns 0, never reverts, never leaks).
contract MempireGems is ZamaEthereumConfig, ERC7984 {
    address public immutable arena;

    error NotArena();

    function _onlyArena() internal view {
        if (msg.sender != arena) revert NotArena();
    }

    constructor(address arena_) ERC7984("Mempire Gems", "GEM", "") {
        require(arena_ != address(0), "arena");
        arena = arena_;
    }

    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice Mint an encrypted amount (the arena must hold an ACL grant on it). Returns the minted amount.
    function mint(address to, euint64 amount) external returns (euint64 minted) {
        _onlyArena();
        require(FHE.isAllowed(amount, msg.sender), "amount ACL");
        minted = _mint(to, amount);
        FHE.allowTransient(minted, msg.sender);
    }

    /// @notice Burn up to `amount` from `from`: the encrypted balance check inside ERC7984 burns all of it or nothing.
    ///         Returns the burned amount (encrypted, transiently allowed to the arena).
    function burn(address from, euint64 amount) external returns (euint64 burned) {
        _onlyArena();
        require(FHE.isAllowed(amount, msg.sender), "amount ACL");
        burned = _burn(from, amount);
        FHE.allowTransient(burned, msg.sender);
    }
}
