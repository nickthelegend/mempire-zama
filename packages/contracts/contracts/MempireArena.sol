// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MempireGems} from "./MempireGems.sol";

/// @title MempireArena: Sealed Waves
/// @notice Clash-style battles on an encrypted deck, on the Zama Protocol. Each seat submits a secret 8-card deck
///         (encrypted roster ids). The contract shuffles it under FHE (Fisher-Yates with encrypted random indices) and
///         deals a 4-card hand plus a 4-card queue. Only the seat's own key can decrypt its hand and its next card: not
///         the opponent, not the relayer.
///         Each wave both seats seal up to two plays (encrypted `slot | spot << 3`). The contract resolves them under FHE:
///         the card is selected out of the encrypted hand (a card you don't hold can never come out, an empty slot plays
///         nothing), the played card cycles to the back of the queue and the queue front refills its slot. Only each
///         play's card and spot become publicly decryptable; the slot, the rest of the hand and the deck order never do.
///         The battle is Mempire's deterministic engine replayed from the revealed waves; the relayer settles the result
///         and anyone can replay it from the events. A winner opens a chest drawn with FHE randomness and earns an
///         FHE-random amount of Gems (ERC-7984, encrypted balances).
///         v2: decks with a duplicate card are replaced by the starter deck under FHE (no reveal); a seat can opt a coach
///         into its hand's ACL; daily streak claims and a skin shop paid in encrypted Gems.
///         v3 (fog of war): with its plays, each seat seals an encrypted AMBUSH on one enemy lane. The contract compares
///         it with the enemy's encrypted plays under FHE: only "this unit walked into an ambush" is ever published, so a
///         trap that misses is never revealed. Each wave also rolls an FHE-random SURGE per seat (18.75%), published with
///         the wave's KMS proof. Both ride in the revealed spot byte: spot | ambushed << 3 | surge << 4.
///         v4 (inputs bound to the seat): a seat sends its own deck and seals from its own key, so every encrypted input
///         proof is bound to (this contract, that seat) and FHE.fromExternal accepts it only from that seat. The relayer
///         can't carry, replay or re-use a player's ciphertexts in another match, and can't censor a seal: the player
///         can always send it. The relayer only tops up the seat's gas. An opted-in coach is granted a seat's hand only
///         after the OTHER seat has sealed that wave, so a coach can never inform the opponent's plays.
contract MempireArena is ZamaEthereumConfig, EIP712 {
    // ------------------------------------------------------------------ constants

    uint8 public constant DECK_SIZE = 8;
    uint8 public constant HAND_SIZE = 4;
    uint8 public constant ROSTER_SIZE = 32;
    uint8 public constant NONE = 255;
    /// @dev A play byte with slot 4 (no card) and spot 0: what a seat that didn't seal in time plays.
    uint8 public constant NO_PLAY = 4;
    uint8 public constant WAVES = 4;
    uint8 public constant SUDDEN_DEATH_WAVES = 5;
    /// @dev After this long, anyone may close the wave: a seat that didn't seal plays nothing.
    uint64 public constant WAVE_WINDOW = 3 minutes;
    /// @dev A proposed result can be disputed by the losing seat for this long; after it, anyone may finalise.
    uint64 public constant REVIEW_WINDOW = 10 minutes;
    /// @dev A match stuck waiting for a deck (or for the relayer to settle) may be voided by anyone after this.
    uint64 public constant DECK_WINDOW = 10 minutes;
    uint64 public constant SETTLE_WINDOW = 1 hours;

    enum Phase {
        None,
        Deck, // waiting for both encrypted decks
        Sealing, // the current wave is open for sealed plays
        Revealing, // both seats sealed (or the wave closed): card + spot of each play are publicly decryptable
        Settling, // the last wave is revealed: the relayer settles (or opens sudden death)
        Chest, // the winner's chest is rolled and publicly decryptable
        Over,
        Review // a result is proposed: the losing seat may accept or dispute it before any reward is paid
    }

    bytes32 internal constant COACH_TYPEHASH =
        keccak256("Coach(uint256 matchId,uint8 seat,address coach,bool on,uint64 deadline)");
    bytes32 internal constant DAILY_TYPEHASH = keccak256("Daily(address player,uint32 day,uint64 deadline)");
    bytes32 internal constant BUY_TYPEHASH = keccak256("BuySkin(address player,uint8 skin,uint64 deadline)");

    /// @dev The starter deck (roster ids of ETH BTC DOGE SOL WIF PEPE TSLA NVDA), dealt instead of a deck with duplicates.
    uint8[8] internal STARTER = [1, 0, 5, 2, 18, 26, 11, 12];
    /// @dev Win reward: 50 + an FHE-random 0..31 Gems. Daily: 10 + 5 per streak day after the first, up to +30.
    uint64 public constant WIN_GEMS_BASE = 50;
    uint64 public constant DAILY_BASE = 10;
    uint64 public constant DAILY_STEP = 5;
    uint16 public constant DAILY_MAX_BONUS_DAYS = 6;
    uint8 public constant SKINS = 3; // 1 neon, 2 golden, 3 frozen
    /// @dev Ambush lanes: 0 left, 1 right, 2 centre; anything else is "no ambush". Unit spots 0-2 are the left lane,
    ///      3-5 the right lane, 6-7 the centre. Spells fly over ambushes.
    uint8 public constant NO_TRAP = 3;
    uint8 public constant AMBUSHED = 8; // bit 3 of a revealed spot
    uint8 public constant SURGED = 16; // bit 4 of a revealed spot
    /// @dev Surge chance: an FHE-random 0..15 below 3 (18.75%).
    uint8 public constant SURGE_BELOW = 3;
    /// @dev Roster ids of the six spells (JPM BONK MEW CATS PEPE SILLY).
    uint8[6] internal SPELLS = [16, 17, 24, 25, 26, 30];

    // ------------------------------------------------------------------ storage

    struct Match {
        address[2] seats;
        Phase phase;
        uint8 wave; // current wave, 0-based
        uint8 waves; // 4, or 5 after sudden death
        uint32 seed; // public seed of the deterministic battle engine
        bool[2] dealt;
        bool[2] sealedBy;
        uint64 createdAt;
        uint64 waveAt; // when the current wave opened
        uint8 winner; // 0, 1, 2 = draw; NONE until settled
        uint8 crowns0;
        uint8 crowns1;
        bytes32 finalHash;
        uint8 chestCard; // NONE until opened
        uint8 chestRarity;
        uint64 settledAt; // when the result was proposed (Review), or when the last wave was revealed (Settling)
        bool[2] accepted; // a losing seat signed off the proposed result (its own replay matched)
        bool disputed; // a losing seat disputed the result: no rewards, no stats
        bool voided; // ended by timeout: nothing was paid
    }

    struct Hidden {
        euint8[4] hand;
        euint8[4] queue; // queue[0] is the next card
        euint8 playA;
        euint8 playB;
        euint8 trap; // this wave's ambush lane (encrypted; only the seat can decrypt it)
    }

    struct Revealed {
        uint8[4] cards; // [s0 A, s0 B, s1 A, s1 B]
        uint8[4] spots;
    }

    struct Stats {
        uint32 games;
        uint32 wins;
    }

    address public immutable relayer;
    uint256 public matchCount;
    mapping(uint256 => Match) internal _matches;
    mapping(uint256 => Hidden[2]) internal _hidden;
    mapping(uint256 => euint8[8]) internal _pending; // [s0 cardA, s0 spotA, s0 cardB, s0 spotB, s1 ...]
    mapping(uint256 => mapping(uint8 => Revealed)) internal _waves;
    mapping(uint256 => euint8[2]) internal _chest; // [card, roll]
    mapping(address => Stats) internal _stats;
    mapping(address => uint16[32]) internal _owned;

    MempireGems public gems;
    mapping(uint256 => address[2]) internal _coach;
    mapping(uint256 => euint64) internal _reward;
    mapping(address => uint32) public lastDay;
    mapping(address => uint16) public streak;
    mapping(address => mapping(uint8 => ebool)) internal _skins;
    mapping(bytes32 => bool) public usedSig;

    // ------------------------------------------------------------------ events

    event MatchCreated(uint256 indexed matchId, address seat0, address seat1, uint32 seed);
    event DeckSubmitted(uint256 indexed matchId, uint8 seat, bytes32 cardsHash);
    event Dealt(uint256 indexed matchId, uint8 seat);
    event WaveOpened(uint256 indexed matchId, uint8 wave);
    event Sealed(uint256 indexed matchId, uint8 wave, uint8 seat, bytes32 playA, bytes32 playB, bytes32 trap);
    event WaveResolved(uint256 indexed matchId, uint8 wave, bool timedOut);
    event WaveRevealed(uint256 indexed matchId, uint8 wave, uint8[4] cards, uint8[4] spots);
    event SuddenDeath(uint256 indexed matchId);
    event Settled(uint256 indexed matchId, uint8 winner, uint8 crowns0, uint8 crowns1, bytes32 finalHash);
    event Accepted(uint256 indexed matchId, uint8 seat);
    event Disputed(uint256 indexed matchId, uint8 seat, bytes32 replayHash);
    event Finalized(uint256 indexed matchId, uint8 winner);
    event Voided(uint256 indexed matchId, Phase at);
    event ChestRolled(uint256 indexed matchId, address winner);
    event ChestOpened(uint256 indexed matchId, address winner, uint8 card, uint8 rarity);
    event GemsSet(address gems);
    event CoachSet(uint256 indexed matchId, uint8 seat, address coach, bool on);
    event WinReward(uint256 indexed matchId, address winner, bytes32 amount);
    event DailyClaimed(address indexed player, uint32 day, uint16 streak, uint64 amount);
    event SkinPurchase(address indexed player, uint8 skin, bytes32 owned);

    error NotRelayer();
    error BadSeats();
    error BadSeat();
    error BadPhase();
    error BadWave();
    error BadResult();
    error BadSig();
    error Expired();
    error AlreadyDealt();
    error AlreadySealed();
    error TooEarly();
    error AlreadySet();
    error BadDay();
    error BadSkin();
    error Used();
    error NotSeat();
    error NotLoser();

    function _onlyRelayer() internal view {
        if (msg.sender != relayer) revert NotRelayer();
    }

    constructor(address relayer_) EIP712("Mempire", "1") {
        require(relayer_ != address(0), "relayer");
        relayer = relayer_;
    }

    // ------------------------------------------------------------------ match + decks

    /// @notice Open a match between two addresses (seat 0, seat 1). The engine seed is public: it only drives the
    ///         deterministic battle, never the deal (that uses FHE randomness).
    function createMatch(address seat0, address seat1) external returns (uint256 id) {
        _onlyRelayer();
        if (seat0 == address(0) || seat1 == address(0) || seat0 == seat1) revert BadSeats();
        id = ++matchCount;
        Match storage m = _matches[id];
        m.seats[0] = seat0;
        m.seats[1] = seat1;
        m.phase = Phase.Deck;
        m.waves = WAVES;
        m.seed = uint32(uint256(keccak256(abi.encode(id, block.prevrandao))));
        m.createdAt = uint64(block.timestamp);
        m.winner = NONE;
        m.chestCard = NONE;
        emit MatchCreated(id, seat0, seat1, m.seed);
    }

    /// @notice A seat submits its own encrypted 8-card deck. The input proof is bound to (this contract, the seat), so
    ///         only the seat's own transaction can use it. The deck is checked, shuffled and dealt here, all under FHE.
    function submitDeck(uint256 id, uint8 seat, externalEuint8[8] calldata cards, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Deck) revert BadPhase();
        if (seat > 1) revert BadSeat();
        if (msg.sender != m.seats[seat]) revert NotSeat();
        if (m.dealt[seat]) revert AlreadyDealt();
        bytes32 cardsHash = keccak256(abi.encodePacked(cards));

        euint8[8] memory d;
        euint8 zero = FHE.asEuint8(0);
        for (uint8 i = 0; i < DECK_SIZE; i++) {
            euint8 c = FHE.fromExternal(cards[i], proof);
            // An id outside the roster becomes card 0, so every dealt card is a real card.
            d[i] = FHE.select(FHE.lt(c, ROSTER_SIZE), c, zero);
        }
        _dedupe(d);
        _shuffle(d);

        Hidden storage h = _hidden[id][seat];
        address owner = m.seats[seat];
        for (uint8 k = 0; k < HAND_SIZE; k++) {
            h.hand[k] = d[k];
            h.queue[k] = d[k + HAND_SIZE];
            FHE.allowThis(d[k]);
            FHE.allowThis(d[k + HAND_SIZE]);
            FHE.allow(d[k], owner);
        }
        FHE.allow(h.queue[0], owner);
        m.dealt[seat] = true;
        emit DeckSubmitted(id, seat, cardsHash);
        emit Dealt(id, seat);
        if (m.dealt[0] && m.dealt[1]) _openWave(m, id);
    }

    /// @dev Deck integrity without a reveal: 28 encrypted pairwise comparisons; if any two cards are equal the whole deck
    ///      becomes the starter deck (encrypted selects, so nobody learns whether it happened or which card repeated).
    function _dedupe(euint8[8] memory d) internal {
        ebool[28] memory eqs;
        uint8 n = 0;
        for (uint8 i = 0; i < DECK_SIZE; i++) {
            for (uint8 j = i + 1; j < DECK_SIZE; j++) eqs[n++] = FHE.eq(d[i], d[j]);
        }
        // OR-reduce as a tree (depth 5, not 27).
        uint8 len = 28;
        while (len > 1) {
            uint8 half = len / 2;
            for (uint8 k = 0; k < half; k++) eqs[k] = FHE.or(eqs[2 * k], eqs[2 * k + 1]);
            if (len % 2 == 1) {
                eqs[half] = eqs[len - 1];
                len = half + 1;
            } else {
                len = half;
            }
        }
        ebool dup = eqs[0];
        for (uint8 i = 0; i < DECK_SIZE; i++) d[i] = FHE.select(dup, FHE.asEuint8(STARTER[i]), d[i]);
    }

    /// @dev Uniform Fisher-Yates under FHE: for i = 7..1 draw an encrypted j in [0, i] and swap d[i] with d[j] using
    ///      encrypted selects. j is exact for i+1 in {2, 4, 8} and a 65536-wide draw mod (i+1) otherwise (bias < 1/9000).
    function _shuffle(euint8[8] memory d) internal {
        for (uint8 i = DECK_SIZE - 1; i > 0; i--) {
            uint8 n = i + 1;
            euint8 j = (n & (n - 1)) == 0 ? FHE.randEuint8(n) : FHE.asEuint8(FHE.rem(FHE.randEuint16(), uint16(n)));
            euint8 top = d[i];
            euint8 newTop = top;
            for (uint8 k = 0; k < i; k++) {
                ebool hit = FHE.eq(j, k);
                newTop = FHE.select(hit, d[k], newTop);
                d[k] = FHE.select(hit, top, d[k]);
            }
            d[i] = newTop;
        }
    }

    // ------------------------------------------------------------------ waves

    /// @notice A seat seals its own two plays and its ambush for the current wave (proof bound to the seat). A play
    ///         byte is `slot | spot << 3`: slot 0-3 plays that hand slot, 4-7 plays nothing; spot 0-7 is where it lands.
    ///         The trap is an enemy lane (0 left, 1 right, 2 centre, 3+ none). When both seats have sealed, the wave is
    ///         resolved in this transaction.
    function seal(
        uint256 id,
        uint8 wave,
        uint8 seat,
        externalEuint8[3] calldata plays, // [playA, playB, trap]
        bytes calldata proof
    ) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Sealing) revert BadPhase();
        if (wave != m.wave) revert BadWave();
        if (seat > 1) revert BadSeat();
        if (msg.sender != m.seats[seat]) revert NotSeat();
        if (m.sealedBy[seat]) revert AlreadySealed();
        bytes32 a = externalEuint8.unwrap(plays[0]);
        bytes32 b = externalEuint8.unwrap(plays[1]);
        bytes32 t = externalEuint8.unwrap(plays[2]);
        Hidden storage h = _hidden[id][seat];
        h.playA = FHE.fromExternal(plays[0], proof);
        h.playB = FHE.fromExternal(plays[1], proof);
        h.trap = FHE.fromExternal(plays[2], proof);
        FHE.allowThis(h.playA);
        FHE.allowThis(h.playB);
        FHE.allowThis(h.trap);
        FHE.allow(h.trap, m.seats[seat]);
        m.sealedBy[seat] = true;
        emit Sealed(id, wave, seat, a, b, t);
        if (m.sealedBy[0] && m.sealedBy[1]) {
            _resolve(m, id, false);
        } else {
            // This seat's plays are locked: only now may the other seat's coach read the other seat's hand.
            Hidden storage o = _hidden[id][1 - seat];
            _grantCoach(id, 1 - seat, o.hand, o.queue[0]);
        }
    }

    /// @notice After WAVE_WINDOW, anyone may close the wave; a seat that didn't seal plays nothing.
    function closeWave(uint256 id) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Sealing) revert BadPhase();
        if (block.timestamp < m.waveAt + WAVE_WINDOW) revert TooEarly();
        for (uint8 s = 0; s < 2; s++) {
            if (!m.sealedBy[s]) {
                Hidden storage h = _hidden[id][s];
                h.playA = FHE.asEuint8(NO_PLAY);
                h.playB = FHE.asEuint8(NO_PLAY);
                h.trap = FHE.asEuint8(NO_TRAP);
                FHE.allowThis(h.playA);
                FHE.allowThis(h.playB);
                FHE.allowThis(h.trap);
            }
        }
        _resolve(m, id, true);
    }

    function _resolve(Match storage m, uint256 id, bool timedOut) internal {
        euint8[8] storage p = _pending[id];
        for (uint8 s = 0; s < 2; s++) {
            Hidden storage h = _hidden[id][s];
            euint8[4] memory hand = h.hand;
            euint8[4] memory queue = h.queue;
            (euint8 cardA, euint8 spotA) = _play(hand, queue, h.playA);
            (euint8 cardB, euint8 spotB) = _play(hand, queue, h.playB);
            address owner = m.seats[s];
            for (uint8 k = 0; k < HAND_SIZE; k++) {
                h.hand[k] = hand[k];
                h.queue[k] = queue[k];
                FHE.allowThis(hand[k]);
                FHE.allowThis(queue[k]);
                FHE.allow(hand[k], owner);
            }
            FHE.allow(queue[0], owner);
            p[s * 4] = cardA;
            p[s * 4 + 1] = spotA;
            p[s * 4 + 2] = cardB;
            p[s * 4 + 3] = spotB;
        }
        _fogOfWar(id, p);
        for (uint8 i = 0; i < 8; i++) {
            FHE.allowThis(p[i]);
            FHE.makePubliclyDecryptable(p[i]);
        }
        m.phase = Phase.Revealing;
        emit WaveResolved(id, m.wave, timedOut);
    }

    /// @dev Fog of war, under FHE: each played unit is checked against the enemy's encrypted ambush lane, and each seat
    ///      rolls an encrypted surge. Both fold into the spot byte (bits 3 and 4) before it is made public, so the only
    ///      thing a trap ever reveals is a hit. A missed trap, the trap lane and the roll itself stay encrypted.
    function _fogOfWar(uint256 id, euint8[8] storage p) internal {
        euint8 zero = FHE.asEuint8(0);
        euint8 ambushBit = FHE.asEuint8(AMBUSHED);
        euint8 surgeBit = FHE.asEuint8(SURGED);
        for (uint8 s = 0; s < 2; s++) {
            euint8 enemyTrap = _hidden[id][1 - s].trap;
            euint8 surge = FHE.select(FHE.lt(FHE.randEuint8(16), SURGE_BELOW), surgeBit, zero);
            for (uint8 j = 0; j < 2; j++) {
                euint8 card = p[s * 4 + j * 2];
                euint8 spot = p[s * 4 + j * 2 + 1];
                ebool hit = FHE.and(_isUnit(card), FHE.eq(_laneOf(spot), enemyTrap));
                p[s * 4 + j * 2 + 1] = FHE.or(FHE.or(spot, FHE.select(hit, ambushBit, zero)), surge);
            }
        }
    }

    /// @dev A real unit card: in the roster and not one of the six spells (NONE = no play is not a unit).
    function _isUnit(euint8 card) internal returns (ebool) {
        ebool spell = FHE.eq(card, SPELLS[0]);
        for (uint8 i = 1; i < 6; i++) spell = FHE.or(spell, FHE.eq(card, SPELLS[i]));
        return FHE.and(FHE.lt(card, ROSTER_SIZE), FHE.not(spell));
    }

    /// @dev Lane of a unit spot: 0-2 left (0), 3-5 right (1), 6-7 centre (2).
    function _laneOf(euint8 spot) internal returns (euint8) {
        return FHE.select(FHE.lt(spot, 3), FHE.asEuint8(0), FHE.select(FHE.lt(spot, 6), FHE.asEuint8(1), FHE.asEuint8(2)));
    }

    /// @notice A seat's encrypted ambush lane for the current/last wave (only that seat can decrypt it).
    function trapOf(uint256 id, uint8 seat) external view returns (bytes32) {
        return FHE.toBytes32(_hidden[id][seat].trap);
    }

    /// @dev One play under FHE. card = hand[slot] (NONE when slot >= 4); then the cycle: the played slot takes the queue
    ///      front, the queue shifts, and the played card slips back into one of the last three queue places, picked by
    ///      an FHE-random draw (1/4, 1/4, 1/2 for places 1, 2, 3). Its card is public once revealed, but where it went
    ///      is not, so watching the reveals never tells anyone the hand or the next card. All encrypted selects, so a
    ///      card the seat doesn't hold can never come out.
    function _play(euint8[4] memory hand, euint8[4] memory queue, euint8 play) internal returns (euint8 card, euint8 spot) {
        euint8 slot = FHE.and(play, uint8(7));
        spot = FHE.and(FHE.shr(play, uint8(3)), uint8(7));
        ebool played = FHE.lt(slot, HAND_SIZE);
        card = FHE.asEuint8(NONE);
        euint8 next = queue[0];
        for (uint8 k = 0; k < HAND_SIZE; k++) {
            ebool hit = FHE.eq(slot, k);
            card = FHE.select(hit, hand[k], card);
            hand[k] = FHE.select(hit, next, hand[k]);
        }
        euint8 r = FHE.randEuint8(4);
        ebool at1 = FHE.eq(r, 0);
        ebool at2 = FHE.eq(r, 1);
        ebool at3 = FHE.ge(r, 2);
        // shifted queue s = [q1, q2, q3]; the played card goes in at place 1, 2 or 3
        euint8 n1 = FHE.select(at1, card, queue[2]);
        euint8 n2 = FHE.select(at1, queue[2], FHE.select(at2, card, queue[3]));
        euint8 n3 = FHE.select(at3, card, queue[3]);
        queue[0] = FHE.select(played, queue[1], queue[0]);
        queue[1] = FHE.select(played, n1, queue[1]);
        queue[2] = FHE.select(played, n2, queue[2]);
        queue[3] = FHE.select(played, n3, queue[3]);
    }

    /// @notice Publish the wave's 8 revealed values with the KMS proof (anyone can call; the proof is what counts):
    ///         [s0 cardA, s0 spotA, s0 cardB, s0 spotB, s1 cardA, s1 spotA, s1 cardB, s1 spotB]. Opens the next wave.
    function publishWave(uint256 id, uint8 wave, bytes calldata cleartexts, bytes calldata decryptionProof) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Revealing) revert BadPhase();
        if (wave != m.wave) revert BadWave();
        euint8[8] storage p = _pending[id];
        bytes32[] memory hs = new bytes32[](8);
        for (uint8 i = 0; i < 8; i++) hs[i] = FHE.toBytes32(p[i]);
        FHE.checkSignatures(hs, cleartexts, decryptionProof);
        Revealed storage r = _waves[id][wave];
        for (uint8 i = 0; i < 4; i++) {
            r.cards[i] = uint8(_word(cleartexts, i * 2));
            r.spots[i] = uint8(_word(cleartexts, i * 2 + 1));
        }
        emit WaveRevealed(id, wave, r.cards, r.spots);
        m.wave = wave + 1;
        if (m.wave < m.waves) {
            _openWave(m, id);
        } else {
            m.phase = Phase.Settling;
            m.settledAt = uint64(block.timestamp);
        }
    }

    function _openWave(Match storage m, uint256 id) internal {
        m.phase = Phase.Sealing;
        m.sealedBy[0] = false;
        m.sealedBy[1] = false;
        m.waveAt = uint64(block.timestamp);
        emit WaveOpened(id, m.wave);
    }

    // ------------------------------------------------------------------ result

    /// @notice Crowns are level after wave 4: play a fifth, sudden-death wave.
    function extendSuddenDeath(uint256 id) external {
        _onlyRelayer();
        Match storage m = _matches[id];
        if (m.phase != Phase.Settling || m.waves != WAVES) revert BadPhase();
        m.waves = SUDDEN_DEATH_WAVES;
        emit SuddenDeath(id);
        _openWave(m, id);
    }

    /// @notice Propose the result the relayer replayed from the revealed waves (winner 0/1, 2 = draw). Allowed after the
    ///         last wave, or early while sealing once a wave is revealed (a king fell). Nothing is paid yet: the match
    ///         goes to Review, where the losing seat (both seats for a draw) can replay the public waves itself and
    ///         accept() or dispute() with its own key. Rewards are paid on acceptance, or by anyone after REVIEW_WINDOW.
    function settle(uint256 id, uint8 winner, uint8 crowns0, uint8 crowns1, bytes32 finalHash) external {
        _onlyRelayer();
        Match storage m = _matches[id];
        if (m.phase != Phase.Settling && !(m.phase == Phase.Sealing && m.wave > 0)) revert BadPhase();
        if (winner > 2 || crowns0 > 3 || crowns1 > 3) revert BadResult();
        m.winner = winner;
        m.crowns0 = crowns0;
        m.crowns1 = crowns1;
        m.finalHash = finalHash;
        m.settledAt = uint64(block.timestamp);
        m.phase = Phase.Review;
        emit Settled(id, winner, crowns0, crowns1, finalHash);
    }

    /// @notice A losing seat (either seat for a draw) signs off the proposed result from its own key, typically after its
    ///         browser replayed the public waves and got the same final hash. Once every losing seat accepted, rewards are paid.
    function accept(uint256 id, uint8 seat) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Review) revert BadPhase();
        if (seat > 1) revert BadSeat();
        if (msg.sender != m.seats[seat]) revert NotSeat();
        if (m.winner == seat) revert NotLoser();
        m.accepted[seat] = true;
        emit Accepted(id, seat);
        if (m.winner < 2 || (m.accepted[0] && m.accepted[1])) _finalize(m, id);
    }

    /// @notice A losing seat disputes the proposed result (its replay gave another hash): the match ends with no rewards
    ///         and no stats, and the event keeps the replay hash the seat computed.
    function dispute(uint256 id, uint8 seat, bytes32 replayHash) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Review) revert BadPhase();
        if (seat > 1) revert BadSeat();
        if (msg.sender != m.seats[seat]) revert NotSeat();
        if (m.winner == seat) revert NotLoser();
        m.disputed = true;
        m.phase = Phase.Over;
        emit Disputed(id, seat, replayHash);
    }

    /// @notice After REVIEW_WINDOW without a dispute, anyone may finalise the proposed result.
    function finalize(uint256 id) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Review) revert BadPhase();
        if (block.timestamp < m.settledAt + REVIEW_WINDOW) revert TooEarly();
        _finalize(m, id);
    }

    /// @notice Anyone may end a stuck match with nothing paid: a deck never arrived (DECK_WINDOW after creation), or the
    ///         relayer never settled (SETTLE_WINDOW after the last reveal). Live waves can always be closed by closeWave.
    function voidMatch(uint256 id) external {
        Match storage m = _matches[id];
        Phase at = m.phase;
        if (at == Phase.Deck) {
            if (block.timestamp < m.createdAt + DECK_WINDOW) revert TooEarly();
        } else if (at == Phase.Settling) {
            if (block.timestamp < m.settledAt + SETTLE_WINDOW) revert TooEarly();
        } else {
            revert BadPhase();
        }
        m.voided = true;
        m.phase = Phase.Over;
        emit Voided(id, at);
    }

    /// @dev Pays the accepted result: stats, and for a win an FHE-random Gems reward plus an FHE-rolled chest.
    function _finalize(Match storage m, uint256 id) internal {
        uint8 winner = m.winner;
        _stats[m.seats[0]].games++;
        _stats[m.seats[1]].games++;
        emit Finalized(id, winner);
        if (winner < 2) {
            _stats[m.seats[winner]].wins++;
            if (address(gems) != address(0)) {
                // The amount is FHE-random and stays encrypted: only the winner can decrypt the reward or the balance.
                euint64 amount = FHE.add(FHE.asEuint64(WIN_GEMS_BASE), FHE.randEuint64(32));
                FHE.allowTransient(amount, address(gems));
                euint64 minted = gems.mint(m.seats[winner], amount);
                _reward[id] = minted;
                emit WinReward(id, m.seats[winner], FHE.toBytes32(minted));
            }
            euint8 card = FHE.randEuint8(ROSTER_SIZE);
            euint8 roll = FHE.randEuint8(64);
            FHE.allowThis(card);
            FHE.allowThis(roll);
            FHE.makePubliclyDecryptable(card);
            FHE.makePubliclyDecryptable(roll);
            _chest[id][0] = card;
            _chest[id][1] = roll;
            m.phase = Phase.Chest;
            emit ChestRolled(id, m.seats[winner]);
        } else {
            m.phase = Phase.Over;
        }
    }

    /// @notice Open the chest with the KMS proof: [card, roll]. Rarity: roll < 2 legendary (3), < 8 epic (2),
    ///         < 24 rare (1), else common (0). The card is added to the winner's collection.
    function publishChest(uint256 id, bytes calldata cleartexts, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.phase != Phase.Chest) revert BadPhase();
        bytes32[] memory hs = new bytes32[](2);
        hs[0] = FHE.toBytes32(_chest[id][0]);
        hs[1] = FHE.toBytes32(_chest[id][1]);
        FHE.checkSignatures(hs, cleartexts, proof);
        uint8 card = uint8(_word(cleartexts, 0));
        uint256 roll = _word(cleartexts, 1);
        uint8 rarity = roll < 2 ? 3 : roll < 8 ? 2 : roll < 24 ? 1 : 0;
        address w = m.seats[m.winner];
        _owned[w][card]++;
        m.chestCard = card;
        m.chestRarity = rarity;
        m.phase = Phase.Over;
        emit ChestOpened(id, w, card, rarity);
    }

    // ------------------------------------------------------------------ gems, coach, daily, shop

    /// @notice One-time link to the Gems token (deployed after the arena, with the arena as its minter).
    function setGems(address gems_) external {
        _onlyRelayer();
        if (address(gems) != address(0)) revert AlreadySet();
        require(MempireGems(gems_).arena() == address(this), "not our gems");
        gems = MempireGems(gems_);
        emit GemsSet(gems_);
    }

    /// @notice A seat opts a coach into its hand's ACL (EIP-712 `Coach`, signed by the seat). While on, each wave's hand
    ///         and next card are granted to the coach, but only once the OTHER seat has sealed that wave, so whoever runs
    ///         the coach can't use it to shape the opponent's plays. Turning it off stops future grants (handles already
    ///         granted stay readable: an ACL grant can't be revoked). The opponent itself can never be the coach.
    function setCoach(uint256 id, uint8 seat, address coach, bool on, uint64 deadline, bytes calldata sig) external {
        Match storage m = _matches[id];
        if (m.phase == Phase.None || m.phase == Phase.Over) revert BadPhase();
        if (seat > 1) revert BadSeat();
        // The opponent can't coach you, and one coach can't serve both seats (it would carry one hand into the other's tips).
        if (on && (coach == address(0) || coach == m.seats[1 - seat] || coach == _coach[id][1 - seat])) revert BadSeats();
        bytes32 digest = _checkSig(m.seats[seat], keccak256(abi.encode(COACH_TYPEHASH, id, seat, coach, on, deadline)), deadline, sig);
        _use(digest);
        _coach[id][seat] = on ? coach : address(0);
        emit CoachSet(id, seat, coach, on);
        if (on && m.phase == Phase.Sealing && m.sealedBy[1 - seat] && !m.sealedBy[seat]) {
            Hidden storage h = _hidden[id][seat];
            _grantCoach(id, seat, h.hand, h.queue[0]);
        }
    }

    function _grantCoach(uint256 id, uint8 seat, euint8[4] storage hand, euint8 next) internal {
        address c = _coach[id][seat];
        if (c == address(0)) return;
        for (uint8 k = 0; k < HAND_SIZE; k++) FHE.allow(hand[k], c);
        FHE.allow(next, c);
    }


    /// @notice Daily streak claim, relayed with the player's EIP-712 `Daily` signature. Once per UTC day; claiming on the
    ///         day after the last claim extends the streak, otherwise it restarts at 1. Mints 10 + 5 per extra streak day.
    function claimDaily(address player, uint32 day, uint64 deadline, bytes calldata sig) external {
        if (address(gems) == address(0)) revert BadPhase();
        if (day != uint32(block.timestamp / 1 days) || day <= lastDay[player]) revert BadDay();
        _checkSig(player, keccak256(abi.encode(DAILY_TYPEHASH, player, day, deadline)), deadline, sig);
        uint16 s = lastDay[player] + 1 == day ? streak[player] + 1 : 1;
        streak[player] = s;
        lastDay[player] = day;
        uint16 bonusDays = s - 1 > DAILY_MAX_BONUS_DAYS ? DAILY_MAX_BONUS_DAYS : s - 1;
        uint64 amount = DAILY_BASE + DAILY_STEP * bonusDays;
        euint64 a = FHE.asEuint64(amount);
        FHE.allowTransient(a, address(gems));
        gems.mint(player, a);
        emit DailyClaimed(player, day, s, amount);
    }

    function skinPrice(uint8 skin) public pure returns (uint64) {
        if (skin == 1) return 60;
        if (skin == 2) return 90;
        if (skin == 3) return 120;
        revert BadSkin();
    }

    /// @notice Buy a skin with Gems, relayed with the player's EIP-712 `BuySkin` signature. The price is burned only if the
    ///         encrypted balance covers it (ERC7984's encrypted check: a short balance burns 0, no revert, no leak). The
    ///         encrypted "owns" flag is OR-ed with success and granted to the player, who decrypts whether it worked.
    function buySkin(address player, uint8 skin, uint64 deadline, bytes calldata sig) external {
        if (address(gems) == address(0)) revert BadPhase();
        uint64 price = skinPrice(skin);
        bytes32 digest = _checkSig(player, keccak256(abi.encode(BUY_TYPEHASH, player, skin, deadline)), deadline, sig);
        _use(digest);
        euint64 p = FHE.asEuint64(price);
        FHE.allowTransient(p, address(gems));
        euint64 burned = gems.burn(player, p);
        ebool ok = FHE.eq(burned, price);
        ebool prev = _skins[player][skin];
        ebool owns = FHE.isInitialized(prev) ? FHE.or(prev, ok) : ok;
        FHE.allowThis(owns);
        FHE.allow(owns, player);
        _skins[player][skin] = owns;
        emit SkinPurchase(player, skin, FHE.toBytes32(owns));
    }

    // ------------------------------------------------------------------ views

    function getMatch(uint256 id) external view returns (Match memory) {
        return _matches[id];
    }

    /// @notice A seat's encrypted hand and next card. Only that seat's key can decrypt them (FHE ACL).
    function handOf(uint256 id, uint8 seat) external view returns (bytes32[4] memory hand, bytes32 next) {
        Hidden storage h = _hidden[id][seat];
        for (uint8 k = 0; k < HAND_SIZE; k++) hand[k] = FHE.toBytes32(h.hand[k]);
        next = FHE.toBytes32(h.queue[0]);
    }

    /// @notice A seat's encrypted queue handles (queue[0] is the next card). Handles only: the seat can decrypt
    ///         queue[0]; queue[1..3] are readable by nobody, so the order of the rest of the deck stays hidden.
    function queueOf(uint256 id, uint8 seat) external view returns (bytes32[4] memory queue) {
        Hidden storage h = _hidden[id][seat];
        for (uint8 k = 0; k < HAND_SIZE; k++) queue[k] = FHE.toBytes32(h.queue[k]);
    }

    function waveOf(uint256 id, uint8 wave) external view returns (uint8[4] memory cards, uint8[4] memory spots) {
        Revealed storage r = _waves[id][wave];
        return (r.cards, r.spots);
    }

    /// @notice The 8 handles of the resolved wave, in publishWave's order, for KMS public decryption.
    function pendingHandles(uint256 id) external view returns (bytes32[8] memory hs) {
        for (uint8 i = 0; i < 8; i++) hs[i] = FHE.toBytes32(_pending[id][i]);
    }

    function chestHandles(uint256 id) external view returns (bytes32 card, bytes32 roll) {
        return (FHE.toBytes32(_chest[id][0]), FHE.toBytes32(_chest[id][1]));
    }

    function coachOf(uint256 id, uint8 seat) external view returns (address) {
        return _coach[id][seat];
    }

    /// @notice The winner's Gems reward handle (the winner can user-decrypt it; ERC7984 grants it).
    function rewardOf(uint256 id) external view returns (bytes32) {
        return FHE.toBytes32(_reward[id]);
    }

    /// @notice Encrypted "owns skin" flags (skins 1..3); each readable only by the player.
    function skinsOf(address a) external view returns (bytes32[3] memory out) {
        for (uint8 s = 1; s <= SKINS; s++) out[s - 1] = FHE.toBytes32(_skins[a][s]);
    }

    function statsOf(address a) external view returns (uint32 games, uint32 wins) {
        Stats storage s = _stats[a];
        return (s.games, s.wins);
    }

    function ownedOf(address a) external view returns (uint16[32] memory) {
        return _owned[a];
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ------------------------------------------------------------------ internals

    function _checkSig(address signer, bytes32 structHash, uint64 deadline, bytes calldata sig) internal view returns (bytes32 digest) {
        if (block.timestamp > deadline) revert Expired();
        digest = _hashTypedDataV4(structHash);
        if (ECDSA.recover(digest, sig) != signer) revert BadSig();
    }

    function _use(bytes32 digest) internal {
        if (usedSig[digest]) revert Used();
        usedSig[digest] = true;
    }

    function _word(bytes calldata data, uint256 i) internal pure returns (uint256 v) {
        uint256 off = i * 32;
        v = uint256(bytes32(data[off:off + 32]));
    }
}
