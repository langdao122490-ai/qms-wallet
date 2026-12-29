// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./interfaces.sol";
import "./SmartAccount.sol";

/// @notice Testnet gas paymaster for SmartAccount users. Sponsors operations only when the account's verifier is allowlisted
///         and the operation's maximum cost is below `maxCostPerOp`. No storage writes in the validation phase.
contract QmsPaymaster is IPaymaster {
    address public immutable entryPoint;
    address public owner;
    mapping(address => bool) public allowedVerifier;
    uint256 public maxCostPerOp;

    modifier onlyOwner() {
        require(msg.sender == owner, "only owner");
        _;
    }

    modifier onlyEntryPoint() {
        require(msg.sender == entryPoint, "only EntryPoint");
        _;
    }

    constructor(address _entryPoint) {
        require(_entryPoint != address(0), "entryPoint");
        entryPoint = _entryPoint;
        owner = msg.sender;
        maxCostPerOp = 0.05 ether;
    }

    function setAllowedVerifier(address verifier, bool allowed) external onlyOwner {
        allowedVerifier[verifier] = allowed;
    }

    function setMaxCostPerOp(uint256 newMaxCost) external onlyOwner {
        maxCostPerOp = newMaxCost;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "owner");
        owner = newOwner;
    }

    function validatePaymasterUserOp(PackedUserOperation calldata userOp, bytes32, uint256 maxCost)
        external
        view
        override
        onlyEntryPoint
        returns (bytes memory context, uint256 validationData)
    {
        require(maxCost <= maxCostPerOp, "paymaster cost cap");
        address verifier = SmartAccount(payable(userOp.sender)).verifier();
        require(allowedVerifier[verifier], "verifier not sponsored");
        return ("", 0);
    }

    function postOp(PostOpMode, bytes calldata, uint256, uint256) external view override onlyEntryPoint {}

    function withdrawDeposit(uint256 amount) external onlyOwner {
        IEntryPoint(entryPoint).withdrawTo(payable(owner), amount);
    }

    /// @notice Convenience helper for the owner: pull QMS out of the paymaster's own balance before depositing it to EntryPoint.
    function depositToEntryPoint() external payable onlyOwner {
        IEntryPoint(entryPoint).depositTo{value: msg.value}(address(this));
    }

    receive() external payable {}
}
