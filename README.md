# chess-review

small site i built to review chess.com games, in the browser, for free and with no
account. type a username, pick a game, and stockfish (wasm, runs locally) grades
every move — blunders, brilliancies, missed mates, traps.

there's a coach that talks out loud while you step through the game. pick a
personality — levy, danya, anna or magnus. the commentary isn't canned: a small
neural net (built and trained in your browser, on this game's own engine data)
scores each moment for excitement, severity, blame and teach, an opponent model
reads the player across the board from their actual moves, and the coach speaks
from both — hype lines included. and if you load a bunch of your own games first,
the site learns your repertoire and tells you what you usually play in a given
spot (it literally reads your old pgns).

what's in there:

- game list with result/time-control filters, opponent search, month browser, newest-games-watcher
- move grades with badges (!! brilliant, ?? blunder, ¿ tricky...), accuracy per player, eval graph + eval bar
- top moves for every position, click "play this" to test an alternative
- explore mode — drag pieces around and the engine answers at the opponent's real elo
- mate-in-N banner with a "show the mate" button
- live name suggestions under the username search
- captured material, clocks, last-move + check highlights, sounds, crowd reactions

run it locally:

```bash
node server.mjs
```

open http://localhost:3000 — server.mjs also proxies chess.com api calls so you
don't fight rate limits while developing. the site itself is just the `public/`
folder, so it deploys as-is to github pages.

notes:

- not affiliated with chess.com. game data: chess.com published-data api
- engine: stockfish (wasm build from the stockfish.js project)
- the coach "ai" is a hand-written net + rules, trained live in the tab on the
  game's own analysis — nothing is sent anywhere, there's no api behind it
- pieces by C. M. L. Burnett, CC BY-SA 3.0 (via lichess)
- analysis is entirely client-side, no games ever get uploaded anywhere
