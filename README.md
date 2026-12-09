# Chess K-12 Monte Carlo (2nd grade)

A web app that runs a 7-round Swiss, 5,000-run Monte Carlo for the 230+ player
2nd grade section of the 2026 US Chess K-12 Grade Championships. It shows each
player's most likely matchups and results, plus separate team competition and
prize analysis.

Live site: https://for-this-list-of-o2legg.freebuff.site

## What it does

- Simulates the full 7-round Swiss tournament 5,000 times for 2nd grade.
- Shows per-player likely opponents, expected score, and score distribution.
- Runs separate team competition analysis (best 3 players per school).
- Computes individual medals, class prizes, and team trophies per US Chess rules.
- Uses real USCF scholastic Swiss pairing rules (27A1, 28A, 28J, 28L, 28N,
  29B, 29C1, 29C2, 29D1, 29D2, 29E3-29E5f).
- Applies real tiebreaks: Modified Median, Solkoff, cumulative, head-to-head,
  then random.

## Project files

- `index.html`, `app.js`, `styles.css` - the front end.
- `data.json` - 2nd grade simulation output (5,000 runs).
- `data/` - entry lists, teams, per-section data, and last-year results.
- `sim/simulate.mjs` - the Monte Carlo simulator (Node).
- `sim-rs/` - the same simulator in Rust, about 6x faster.
- `sim/parse.mjs`, `sim/refresh.mjs`, `sim/build-all.mjs` - data pipeline.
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
A: 5,000 for 2nd grade (with per-round live data). 1,000 for each other grade.

**Q: What prizes are computed?**
A: Medals, class prizes (by rating band), and team trophies, following the 2026
Sections and Prizes rules for each grade.

**Q: Can I rerun for a different grade?**
A: Yes. The app has a grade picker. Other grades use precomputed 1,000-run data.

**Q: Is the bundle committed?**
A: No. `freebuff-sites-build/` is gitignored. Run `node sim/pack.mjs` to create it.
" 