// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatInsuranceFund} from "../src/MidnatInsuranceFund.sol";
import {MidnatReviewGate} from "../src/MidnatReviewGate.sol";
import {MidnatOracleAnchor} from "../src/MidnatOracleAnchor.sol";
import {
    IMidnatOracleAnchor,
    IMidnatVaultSettlement,
    IMidnatInsuranceCover
} from "../src/interfaces/IMidnat.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

/// @notice Shared harness. Deploys the REAL MidnatOracleAnchor (the exact
///         source deployed on X Layer Testnet) and feeds it EIP-712 signed
///         reports, so every test exercises the production oracle path.
abstract contract BaseTest is Test {
    MockERC20 internal usdt0;
    MidnatOracleAnchor internal anchor;
    MidnatVault internal vault;
    MidnatInsuranceFund internal insurance;
    MidnatReviewGate internal reviewGate;
    MidnatClearingHouse internal ch;

    uint256 internal constant SIGNER_PK = 0xA11CE;
    address internal oracleSigner;
    address internal lp;
    address internal lp2;
    address internal trader;
    address internal trader2;
    address internal keeper;

    string internal constant SYM = "NVDA";
    bytes32 internal symKey;

    uint256 internal constant START_PRICE_E8 = 180e8;
    uint256 internal constant BPS = 1e4;

    /// @dev Base timestamp every test starts at. IMPORTANT (via-ir): never
    ///      cache block.timestamp in a local and reuse it across vm.warp -
    ///      the IR optimizer rematerializes such locals as fresh TIMESTAMP
    ///      reads (sound on-chain, wrong under warp). Anchor absolute warp
    ///      targets on this literal constant instead.
    uint256 internal constant START_TS = 1_800_000_000;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint256 timestamp)");

    function setUp() public virtual {
        vm.warp(START_TS);
        oracleSigner = vm.addr(SIGNER_PK);
        lp = makeAddr("lp");
        lp2 = makeAddr("lp2");
        trader = makeAddr("trader");
        trader2 = makeAddr("trader2");
        keeper = makeAddr("keeper");

        usdt0 = new MockERC20("USD T0", unicode"USD\u20ae0", 6);
        anchor = new MidnatOracleAnchor(oracleSigner);
        vault = new MidnatVault(IERC20(address(usdt0)));
        insurance = new MidnatInsuranceFund(IERC20(address(usdt0)));
        address reviewAuthority = makeAddr("independent-reviewer");
        ch = new MidnatClearingHouse(
            IERC20(address(usdt0)),
            IMidnatOracleAnchor(address(anchor)),
            IMidnatVaultSettlement(address(vault)),
            IMidnatInsuranceCover(address(insurance)),
            reviewAuthority,
            keeper,
            keeper,
            8000, // globalOiFactorBps: max total OI = 80% of NAV
            100_000, // minCollateralE6 = 0.1 unit (economic model minimum)
            1_000_000, // minSizeE6 = 1 unit
            address(this) // launch authority in the local harness
        );
        reviewGate = MidnatReviewGate(address(ch.reviewGate()));
        bytes32 reviewDigest = keccak256("base-test-reviewed-release");
        vm.prank(reviewAuthority);
        reviewGate.setReviewApproval(reviewDigest, true);
        ch.enableLaunch(reviewDigest);
        ch.setGlobalMode(ch.MODE_NORMAL());
        vault.wireClearingHouse(address(ch));
        insurance.wireClearingHouse(address(ch));
        insurance.wireVault(address(vault));

        symKey = keccak256(bytes(SYM));
        ch.listMarket(SYM, defaultParams());
        anchorPrice(SYM, START_PRICE_E8, 40, block.timestamp);
    }

    function defaultParams() internal pure returns (MidnatClearingHouse.MarketParams memory) {
        return MidnatClearingHouse.MarketParams({
            maxLeverageX: 25,
            maintenanceMarginBps: 100, // 1% of notional
            openFeeBps: 8,
            closeFeeBps: 8,
            liqFeeBps: 20,
            baseSpreadBps: 2,
            impactScaleBps: 50,
            impactMaxBps: 25,
            marketOiFactorBps: 4000, // market cap = 40% of NAV
            sideOiFactorBps: 6000, // side cap = 60% of market cap
            maxConfidenceBps: 500,
            maxPriceAgeSec: 120,
            stressMoveBps: 1000, // 10% adverse move on the dominant side
            stressFundingBps: 0 // no funding drain in the default fixture
        });
    }

    // ------------------------------------------------------------------
    // Insurance helpers
    // ------------------------------------------------------------------

    /// @dev Fund the ring-fenced insurance reserve from a fresh mint.
    function fundInsurance(uint256 tokens) internal {
        usdt0.mint(address(this), tokens);
        usdt0.approve(address(insurance), tokens);
        insurance.fund(tokens);
    }

    // ------------------------------------------------------------------
    // Oracle helpers: sign with the real EIP-712 domain and post through
    // the real anchorReports path.
    // ------------------------------------------------------------------

    function anchorPrice(string memory symbol, uint256 priceE8, uint256 confBps, uint256 ts) internal {
        MidnatOracleAnchor.Report[] memory reports = new MidnatOracleAnchor.Report[](1);
        reports[0] =
            MidnatOracleAnchor.Report({symbol: symbol, price: priceE8, confidenceBps: confBps, timestamp: ts});
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = _signReport(reports[0]);
        anchor.anchorReports(reports, sigs);
    }

    function refreshPrice(uint256 priceE8) internal {
        anchorPrice(SYM, priceE8, 40, block.timestamp);
    }

    function _signReport(MidnatOracleAnchor.Report memory r) internal view returns (bytes memory) {
        bytes32 ds = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH, keccak256(bytes("Midnat Oracle")), keccak256(bytes("1")), block.chainid
            )
        );
        bytes32 structHash =
            keccak256(abi.encode(REPORT_TYPEHASH, keccak256(bytes(r.symbol)), r.price, r.confidenceBps, r.timestamp));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", ds, structHash));
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(SIGNER_PK, digest);
        return abi.encodePacked(rr, ss, v);
    }

    // ------------------------------------------------------------------
    // Actor helpers
    // ------------------------------------------------------------------

    function lpDeposit(address who, uint256 assets) internal returns (uint256 shares) {
        usdt0.mint(who, assets);
        vm.startPrank(who);
        usdt0.approve(address(vault), assets);
        shares = vault.deposit(assets, who);
        vm.stopPrank();
    }

    function traderDeposit(address who, uint256 tokens) internal {
        usdt0.mint(who, tokens);
        vm.startPrank(who);
        usdt0.approve(address(ch), tokens);
        ch.deposit(tokens);
        vm.stopPrank();
    }

    function openFor(address who, bool isLong, uint256 collE6, uint256 sizeE6) internal returns (uint256 id) {
        vm.prank(who);
        id = ch.openPosition(symKey, isLong, collE6, sizeE6, isLong ? type(uint256).max : 0, block.timestamp + 60);
    }

    function closeFor(address who, uint256 id) internal {
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        vm.prank(who);
        ch.closePosition(id, p.isLong ? 0 : type(uint256).max, block.timestamp + 60);
    }

    // ------------------------------------------------------------------
    // Invariant helpers
    // ------------------------------------------------------------------

    /// @dev Custody law: clearing-house token balance equals its internal
    ///      ledger exactly (6-decimal token: E6 == token units).
    function assertCustodyExact() internal view {
        assertEq(usdt0.balanceOf(address(ch)), ch.custodyLedgerE6(), "custody ledger != CH token balance");
    }

    /// @dev Token conservation: no value created or destroyed anywhere.
    function systemBalance() internal view returns (uint256) {
        return usdt0.balanceOf(address(ch)) + usdt0.balanceOf(address(vault)) + usdt0.balanceOf(lp)
            + usdt0.balanceOf(lp2) + usdt0.balanceOf(trader) + usdt0.balanceOf(trader2) + usdt0.balanceOf(keeper);
    }
}
