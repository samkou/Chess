# Chess K-12 Monte Carlo (2nd grade)

A web app that runs a 7-round Swiss, 250,000-run Monte Carlo for the 230+ player
2nd grade section of the 2026 US Chess K-12 Grade Championships. It shows each
player's most likely matchups and results, plus separate team competition and
prize analysis.

Live site: https://for-this-list-of-o2legg.freebuff.site

## Official pairings and results

The Pairings tab lists every board of every round from the official US Chess
results page (https://uschess.org/results/2026/k12/), with the results as they
are posted. `node sim/fetch-results.mjs` copies the page into
`published/2nd-grade.json`; the grade keeps its own file names, so a second
section needs `--xsection 3 --grade "3rd Grade"`.

A board with no result yet is still a pairing. The model then plays that exact
board in round 1 with the printed colors (`published/2nd-grade-round1.txt`), and
the Live tab simulates the rest of the event from those boards. Run the copy
again after each round, then `node sim/pack.mjs`.

## Live results during the event

The Live tab takes the real boards and results of each round. After every round
the app plays the rest of the tournament again from the real standings, so all
its numbers are a forecast for this event.

- Enter a round by pasting the boards: `Doe, Jane ; Smith, John ; 1-0`,
  `Doe, Jane vs Smith, John 0-1`, or `Lee, Max ; bye ; 1` for a bye.
- Unpaired players get a full-point bye (28L). You can change it to half a point,
  zero, or a withdrawal.
- The results are saved in a D1 database by `worker.js`, so every phone that opens
  the page shows the same event. The page asks the server for new results every
  six seconds.
- The dashboard shows the standings now, who is above and below the model,
  the team race with a live trophy chance, the opponent of each player in the
  next round (the posted pairing when the organizers have published it), and the
  prize chances from here.
- A round counts only when every board of it has a result. Until then the
  forecast runs from the last finished round and the posted boards of the next.

The old pre-event forecast stays on the Players, Teams and Prizes tabs.

## What it does

- Simulates the full 7-round Swiss tournament 250,000 times for every grade.
- Shows per-player likely opponents, expected score, and score distribution.
- Runs separate team competition analysis (best 3 players per school).
- Computes individual medals, class prizes, and team trophies per US Chess rules.
- Uses real USCF scholastic Swiss pairing rules (27A1, 28A, 28J, 28L, 28N,
  29B, 29C1, 29C2, 29D1, 29D2, 29E3-29E5f).
- Applies real tiebreaks: Modified Median, Solkoff, cumulative, head-to-head,
  then random.

## Project files

- `index.html`, `app.js`, `styles.css` - the front end.
- `data.json` - 2nd grade simulation output (250,000 runs).
- `data/` - entry lists, teams, per-section data, and last-year results.
- `sim/simulate.mjs` - the Monte Carlo simulator (Node).
- `sim-rs/` - the same simulator in Rust, about 6x faster.
- `sim/parse.mjs`, `sim/refresh.mjs`, `sim/build-all.mjs` - data pipeline.
- `sim/fetch-results.mjs` - copies the official pairings and results into `published/`.
- `live-sim.js` - plays the rest of the event from the real standings.
- `worker.js` - serves the page and the shared live results (D1 binding `DB`).
- `sim/pack.mjs` - rebuilds `freebuff-sites-build/` for deploy.
- `sim/calibrate.mjs`, `sim/backtest.mjs` - calibration and dispersion checks.

## Run locally

```
python3 -m http.server 3000
```
Then open http://localhost:3000.

## Rebuild

```
node sim/refresh.mjs --all   # rebuild all sections
node sim/pack.mjs            # rebuild deploy bundle
```

## Faster runs (Rust)

The simulator also has a Rust version in `sim-rs/`. It uses the same model,
pairing rules and output file. It splits the runs over the CPU cores.

```
sh sim/build-rust.sh                 # build the binary (needs cargo)
node sim/build-all.mjs               # uses Rust when the binary exists
node sim/build-250k.mjs              # 250,000 runs for every section
SIM_JS=1 node sim/build-all.mjs      # force the Node version
```

Measured on 2 CPU cores, 2nd grade (236 players, 250,000 runs):

| Version | Time |
| --- | --- |
| Node (`sim/simulate.mjs`) | 37 min |
| Rust (`sim-rs`) | 4 min 15 s |

The Rust run gives the same totals as the Node run: expected points 828.5, mean
score spread 0.87, 46.7 medal places, 12 class medals, 10 team trophies and
27,496 stored opponent pairs. Per-player expected scores match the Node run
with a correlation of 0.999996.

`SIM_PROFILE=1` prints where the time goes (rounds, tiebreaks, team prizes).

## FAQ

**Q: Why does the model have variance added?**
A: The first version was too unimodal. Per-tournament form spread, game swing, and
a weekly shock were increased by 10% after a 2025 backtest showed real score spread
about 1.28x the model.

**Q: Where do player ratings come from?**
A: The entry list is the source of truth for names and schools. Ratings come from
the official entry list. Peak ratings are not available; a prior-year K-12 result
is used as a trend bias instead.

**Q: How are teams scored?**
A: A team is a school with at least 2 players. Its score is the sum of its top 3
players' points. Tiebreaks: Modified Median, then Solkoff, then total.

**Q: How many runs are used?**
A: 250,000 for every grade. The opponent tables and the score-by-score medal
chances use the first 50,000 runs; every count is divided by the number of runs
it came from.

**Q: What prizes are computed?**
A: Medals, class prizes (by rating band), and team trophies, following the 2026
Sections and Prizes rules for each grade.

**Q: Can I rerun for a different grade?**
A: Yes. The app has a grade picker. Other grades use precomputed 1,000-run data.

**Q: Do the live results survive a redeploy?**
A: Yes. They live in the D1 database of the site, not in the page. A new deploy
of the code keeps the results.

**Q: Who can enter results?**
A: Anyone who opens the page. Writes are accepted only from the site's own
origin, and each round is saved as one block, so a mistake touches one round.
Ask for an editing code if you want the tab locked to the scorekeepers.

**Q: Is the bundle committed?**
A: No. `freebuff-sites-build/` is gitignored. Run `node sim/pack.mjs` to create it.
" 