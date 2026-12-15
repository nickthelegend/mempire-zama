# Mempire on Zama: clay art kit (Dec 14 2026)

Nick: the glossy mobile-game icons didn't look premium, so every UI object, the mascot, the 32 fighter cards and the
backgrounds were regenerated as one clay set. The 3D arena, fonts and layout are unchanged.

- **Material:** premium sculpted clay figurine: smooth hand-sculpted polymer clay with a soft satin sheen, rounded
  chunky forms, gentle bevels, tiny subtle tool marks, no fingerprints, no gloss streaks, no glitter, no outlines.
  (Clashy's clay is lumpy play-dough with thumb presses in indigo and pink; Mempire's is smoother, royal and warmer.)
- **Palette:** royal violet `#7A3CFF` (main), warm gold `#F6B73C` (accent and trim), cream `#FFF0D9` (light), deep
  plum `#2A1650` (shadows and ink), sky gem blue `#4CC3FF` only for gems and the scepter jewel.
- **Face:** Mempire's mark: two small round plum dots with one white catchlight each, set wide, and a small confident
  smirk. Only on objects where a face fits (gem, sun, crown coin); chests, icons and nav objects carry none.
- **Mascot:** the emperor kid: chubby clay kid, brown swoopy hair, gold crown with a blue gem, violet cape with a cream
  fur collar, a gold scepter with a blue gem.
- **Light / background:** soft studio light from the upper left, a faint warm rim light. Objects: transparent
  background, no ground shadow. Backgrounds: clay diorama scenes at dusk in violet and gold.
- **Banned:** real logos and brand marks (fighters wear generic emblems in their coin's colour), existing game or meme
  characters copied as-is, readable text except the MEMPIRE wordmark.

Style line used in every prompt:

> Premium sculpted clay 3D render: smooth hand-sculpted polymer clay with a soft satin sheen, chunky rounded toy
> proportions, gentle bevels, no fingerprints, no outlines; royal violet #7A3CFF, warm gold #F6B73C trim, cream
> #FFF0D9 highlights, deep plum #2A1650 shading; soft studio light from the upper left with a faint warm rim light.

Files: `packages/web/public/ui/*.webp` and `packages/web/public/art/card_*.webp` (same names as before, so no code
changed). Generated with ChatGPT as grid sheets and cut apart by script. 3D art generated with ChatGPT.

## Fighter sprite sheets

Every one of the 32 fighters has a walk-and-fight sheet at `packages/web/public/art/sprites/<ticker>.webp`: a 4x2
atlas of 256x320 frames, facing right. Row 1 is a 4-frame walk cycle (contact, passing, contact, passing); row 2 is
ready, wind-up, strike (with a small swoosh) and follow-through. Each sheet was generated with ChatGPT from the
fighter's own card art (uploaded as the reference, same clay style line), then cut by script: every frame of a sheet
gets one shared scale and its feet are pinned to the same point in the cell, so switching frames never shifts the
body.

- **Arena** (`three/UnitsBillboard.tsx`): walk frames advance with the stride phase (distance walked, so feet don't
  slide); attack frames follow the simulation's cooldown: wind-up as the next blow charges, strike on the hit,
  follow-through as it recovers, ready stance in between. The existing squash, bob, lean, hit-stop and recoil still
  play on top. If a sheet fails to load, the unit falls back to its card art.
- **Card sheet** (`components/Fighter.tsx`): the fighter walks in and attacks on a loop; reduced motion shows the
  ready pose.

## Dec 15 additions

- **$BTC re-rendered as a crossbow knight** (it is a Ranged card; the old art had a sword and shield). Card art and its
  walk-and-shoot sheet were generated with ChatGPT from the old card as the reference, then cut with the same rules:
  one shared scale per sheet, feet pinned at y = 309, enclosed white gaps (crossbow string) made transparent.
- **Fog-of-war icons:** `ui/ambush.webp` (trap jaw under a cloth), `ui/ambush-hit.webp` (net on a shield),
  `ui/surge.webp` (gold bolt with a gem), `ui/nopeek.webp` (locked eye), cut from one 2x2 sheet.
- **VS splash:** `ui/vs-splash.webp`, the emperor kid against the hooded Mempire AI, behind the arena loading screen
  and the versus intro.
