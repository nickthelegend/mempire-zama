import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Battle } from "./pages/Battle.tsx";
import { Cards } from "./pages/Cards.tsx";
import { DeckPage } from "./pages/Deck.tsx";
import { Fair } from "./pages/Fair.tsx";
import { Home } from "./pages/Home.tsx";
import { Verify } from "./pages/Verify.tsx";
import { Shop } from "./pages/Shop.tsx";
import { Board } from "./pages/Board.tsx";
import { player, loadProfile, onProfile } from "./lib/burner.ts";
import { go, useHash, useStats } from "./lib/hooks.ts";
import { isMuted, onMuted, setMuted } from "./lib/sfx.ts";
import { Chip } from "./components/kit.tsx";
import { useShownGems } from "./lib/gems.ts";
import { PrimerHost } from "./components/Primer.tsx";
import { ProfileSheet } from "./components/ProfileSheet.tsx";

const TABS = [
  { path: "/", label: "Home", icon: "/ui/nav-home.webp" },
  { path: "/cards", label: "Cards", icon: "/ui/nav-deck.webp" },
  { path: "/deck", label: "Deck", icon: "/ui/nav-battle.webp" },
  { path: "/board", label: "Board", icon: "/ui/nav-duels.webp" },
  { path: "/shop", label: "Shop", icon: "/ui/nav-shop.webp" },
];

export default function App() {
  const route = useHash();
  const me = player();
  const battle = route.match(/^\/m\/([A-Za-z0-9]+)/); // AI matches: on-chain id; friend lobbies: a 6-letter code
  const verify = route.match(/^\/verify\/(\d+)/);
  if (battle) {
    return (
      <div className="stage">
        <div className="phone battlephone">
          <Battle key={battle[1]} id={battle[1]} />
        </div>
        <PrimerHost />
      </div>
    );
  }
  return (
    <div className="stage">
      <div className="phone">
        <TopBar addr={me.address} />
        <main className="scroll" key={route}>
          {verify ? <Verify id={verify[1]} /> : route === "/cards" ? <Cards /> : route === "/deck" ? <DeckPage /> : route === "/fair" ? <Fair /> : route === "/shop" ? <Shop /> : route === "/board" ? <Board /> : <Home />}
        </main>
        <nav className="tabs" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.path} className={`tab ${route === t.path ? "on" : ""}`} onClick={() => go(t.path)} aria-current={route === t.path ? "page" : undefined}>
              <img src={t.icon} alt="" />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
      </div>
      <PrimerHost />
    </div>
  );
}

function TopBar({ addr }: { addr: `0x${string}` }) {
  const { stats } = useStats(addr);
  const gemsShown = useShownGems();
  const [name, setName] = useState(() => loadProfile().name || "New Emperor");
  useEffect(() => onProfile(() => setName(loadProfile().name || "New Emperor")), []);
  const [profile, setProfile] = useState(false);
  return (
    <header className="topbar">
      <button className="profbtn" onClick={() => setProfile(true)} aria-label={`${name}: open your profile`}>
        <span className="avatar"><img src="/ui/avatar_guest.webp" alt="" /></span>
        <div className="who">
          <b>{name}</b>
          <span className="mono">{addr.slice(0, 6)}…{addr.slice(-4)}</span>
        </div>
      </button>
      <Chip icon="/ui/crown.webp" value={stats ? stats.wins : "–"} label="wins on Sepolia" />
      <button className="chipbtn" onClick={() => go("/shop")} aria-label="Gems: encrypted, open the shop to reveal">
        <Chip icon="/ui/item-gem.webp" value={gemsShown ?? "🔒"} label={gemsShown === null ? "Gems (encrypted)" : "Gems (decrypted for you only)"} />
      </button>
      <MuteButton />
      {profile ? createPortal(<ProfileSheet onClose={() => setProfile(false)} />, document.body) : null}
    </header>
  );
}

export function MuteButton() {
  const [m, setM] = useState(isMuted());
  useEffect(() => onMuted(setM), []);
  return (
    <button className="mute" onClick={() => setMuted(!m)} aria-label={m ? "Sound off, tap to turn on" : "Sound on, tap to mute"} aria-pressed={m}>
      {m ? "🔇" : "🔊"}
    </button>
  );
}
