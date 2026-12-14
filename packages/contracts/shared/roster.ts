/**
 * The Mempire roster: 32 fighters, one per coin or stock. A card's id is its index here, and the contract stores
 * each card's elixir cost by id, so this list is the single source for the contract, the relay and the web app.
 *
 * Archetype and trait come from the original Mempire game (an FNV-1a hash of the coin's id there), copied as fixed
 * numbers so every card fights exactly as it did in Mempire. Every card is level 1: no pay-to-win.
 */
export const ARCHETYPE = { Tank: 0, Swarm: 1, Ranged: 2, Splash: 3, Support: 4, Spell: 5 } as const;
export const ARCHETYPE_NAMES = ["Tank", "Swarm", "Ranged", "Splash", "Support", "Spell"] as const;
/** Elixir cost per archetype (Mempire's numbers). */
export const ARCHETYPE_COST = [4, 3, 3, 4, 3, 4] as const;

export type RosterCard = {
  id: number;
  ticker: string;
  name: string;
  kind: "crypto" | "stock" | "meme";
  archetype: number;
  trait: number;
  hue: number;
};

const raw: [string, string, RosterCard["kind"], keyof typeof ARCHETYPE, number, number][] = [
  // ticker, name, kind, archetype, trait, hue
  ["BTC", "Bitcoin", "crypto", "Ranged", 5, 38],
  ["ETH", "Ethereum", "crypto", "Tank", 5, 320],
  ["SOL", "Solana", "crypto", "Support", 1, 265],
  ["XRP", "XRP", "crypto", "Support", 4, 130],
  ["ADA", "Cardano", "crypto", "Splash", 0, 52],
  ["DOGE", "Dogecoin", "crypto", "Splash", 1, 12],
  ["AVAX", "Avalanche", "crypto", "Swarm", 4, 350],
  ["LINK", "Chainlink", "crypto", "Splash", 0, 88],
  ["DOT", "Polkadot", "crypto", "Tank", 1, 228],
  ["SHIB", "Shiba Inu", "crypto", "Splash", 4, 300],
  ["AAPL", "Apple", "stock", "Swarm", 0, 38],
  ["TSLA", "Tesla", "stock", "Ranged", 1, 320],
  ["NVDA", "Nvidia", "stock", "Tank", 5, 265],
  ["MSFT", "Microsoft", "stock", "Support", 0, 205],
  ["META", "Meta", "stock", "Ranged", 5, 12],
  ["SPY", "S&P 500", "stock", "Tank", 2, 300],
  ["JPM", "JPMorgan", "stock", "Spell", 3, 255],
  ["BONK", "Bonk", "meme", "Spell", 0, 38],
  ["WIF", "dogwifhat", "meme", "Swarm", 2, 320],
  ["POPCAT", "Popcat", "meme", "Ranged", 2, 265],
  ["PNUT", "Peanut", "meme", "Ranged", 5, 205],
  ["GOAT", "Goatseus", "meme", "Swarm", 1, 52],
  ["CHILLGUY", "Chill Guy", "meme", "Tank", 1, 12],
  ["MOODENG", "Moo Deng", "meme", "Support", 4, 350],
  ["MEW", "Mew", "meme", "Spell", 0, 190],
  ["CATS", "Cats", "meme", "Spell", 1, 28],
  ["PEPE", "Pepe", "meme", "Spell", 1, 165],
  ["BRETT", "Brett", "meme", "Ranged", 1, 300],
  ["MOG", "Mog", "meme", "Splash", 0, 15],
  ["GIGA", "Gigachad", "meme", "Support", 5, 110],
  ["SILLY", "Silly Dragon", "meme", "Spell", 2, 320],
  ["HARAMBE", "Harambe", "meme", "Swarm", 2, 265],
];

export const ROSTER: RosterCard[] = raw.map(([ticker, name, kind, arch, trait, hue], id) => ({
  id,
  ticker,
  name,
  kind,
  archetype: ARCHETYPE[arch],
  trait,
  hue,
}));

export const ROSTER_SIZE = ROSTER.length; // 32: a power of two, so FHE.randEuint8(32) draws a chest card uniformly
export const costOf = (id: number) => ARCHETYPE_COST[ROSTER[id].archetype];
/** Constructor argument: every card's elixir cost, by id. */
export const rosterCosts = () => ROSTER.map((c) => costOf(c.id));

/** A starter deck: two of every role so a first match plays well. */
export const STARTER_DECK = ["ETH", "BTC", "DOGE", "SOL", "WIF", "PEPE", "TSLA", "NVDA"].map(
  (t) => ROSTER.find((c) => c.ticker === t)!.id,
);
/** The AI's decks, picked per match by the relay. */
export const AI_DECKS = [
  ["CHILLGUY", "POPCAT", "MOG", "GIGA", "HARAMBE", "BONK", "PNUT", "SPY"],
  ["DOT", "META", "LINK", "MOODENG", "AVAX", "CATS", "BRETT", "ADA"],
  ["NVDA", "BTC", "SHIB", "XRP", "GOAT", "SILLY", "TSLA", "JPM"],
].map((d) => d.map((t) => ROSTER.find((c) => c.ticker === t)!.id));

export const CHEST_RARITY = ["Common", "Rare", "Epic", "Legendary"] as const;
/** The contract maps a 0-63 roll to a rarity: 2/64 legendary, 6/64 epic, 16/64 rare, the rest common. */
export const rarityOfRoll = (roll: number) => (roll < 2 ? 3 : roll < 8 ? 2 : roll < 24 ? 1 : 0);
