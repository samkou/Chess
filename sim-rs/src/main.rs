// Monte Carlo Swiss simulation, Rust port of sim/simulate.mjs.
// Same model, same pairing rules (US Chess 7th edition chapter 2) and the same
// output (data.json for the web app). Rust makes the run about 10 times faster,
// and the runs are split over the CPU cores.

use std::collections::HashMap;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

// optional phase timers, switched on with SIM_PROFILE=1
static T_PAIR: AtomicU64 = AtomicU64::new(0);
static T_SORT: AtomicU64 = AtomicU64::new(0);
static T_TEAM: AtomicU64 = AtomicU64::new(0);
static T_SETUP: AtomicU64 = AtomicU64::new(0);
static T_GROUP: AtomicU64 = AtomicU64::new(0);
static T_MATCH: AtomicU64 = AtomicU64::new(0);
static T_PLAY: AtomicU64 = AtomicU64::new(0);

const ROUNDS: usize = 7;
const BYE_POINTS: f64 = 1.0;
const HALF_BYE_POINTS: f64 = 0.5;
const DRAW_BASE: f64 = 0.15;
const DRAW_DECAY: f64 = 200.0;
// The Elo logistic already holds the game-to-game noise. A second independent
// game swing counted it twice, so it is gone.
const GAME_SD: f64 = 0.0;
// Form spread falls smoothly with rating. No step at 800 or 1200, so a player
// one point below a line gets no extra lottery ticket.
const FORM_SD_MAX: f64 = 340.0;
const FORM_SD_MIN: f64 = 160.0;
const FORM_SD_SLOPE: f64 = 0.14;
const FORM_SD_UNRATED: f64 = 360.0;
// The weekly shock piled a second large noise on the form. It is removed; the
// smooth form spread is the whole tournament-level noise now.
const WEEK_SHOCK_P: f64 = 0.0;
const WEEK_SHOCK_Z: f64 = 0.0;
const TREND_WEIGHT: f64 = 0.25;
const LAST_YEAR_WEIGHT: f64 = 25.0;
const LAST_YEAR_CAP: f64 = 60.0;

fn form_sd_for(rating: f64, unrated: bool) -> f64 {
    if unrated {
        return FORM_SD_UNRATED;
    }
    (FORM_SD_MAX - FORM_SD_SLOPE * rating).max(FORM_SD_MIN)
}
const TOP_OPPONENTS: usize = 12;
const TOP_PER_ROUND: usize = 5;
const WHITE: u8 = 1;
const BLACK: u8 = 2;
const SEED: u32 = 20261208;

// ---------------------------------------------------------------- utilities

struct Rng {
    a: u32,
}

impl Rng {
    fn new(seed: u32) -> Rng {
        Rng { a: seed }
    }
    #[inline]
    fn next_f(&mut self) -> f64 {
        self.a = self.a.wrapping_add(0x6d2b79f5);
        let mut t = (self.a ^ (self.a >> 15)).wrapping_mul(1 | self.a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
    #[inline]
    fn gauss(&mut self) -> f64 {
        let u = 1.0 - self.next_f();
        let v = self.next_f();
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }
}

fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            dash = false;
        } else if !dash && !out.is_empty() {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn deaccent(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å'
        | 'Ā' | 'Ă' | 'Ą' => 'a',
        'ç' | 'ć' | 'č' | 'Ç' | 'Ć' | 'Č' => 'c',
        'ď' | 'Đ' | 'Ð' => 'd',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' | 'È' | 'É' | 'Ê' | 'Ë' | 'Ē'
        | 'Ĕ' | 'Ė' | 'Ę' | 'Ě' => 'e',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' | 'Ĝ' | 'Ğ' | 'Ġ' | 'Ģ' => 'g',
        'ì' | 'í' | 'î' | 'ï' | 'ī' | 'ĭ' | 'į' | 'ı' | 'Ì' | 'Í' | 'Î' | 'Ï' | 'Ī' | 'Ĭ'
        | 'Į' | 'İ' => 'i',
        'ł' | 'Ł' | 'ĺ' | 'ľ' | 'ļ' => 'l',
        'ñ' | 'ń' | 'ň' | 'Ñ' | 'Ń' | 'Ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö'
        | 'Ø' | 'Ō' | 'Ŏ' | 'Ő' => 'o',
        'ŕ' | 'ř' | 'Ŕ' | 'Ř' => 'r',
        'ś' | 'š' | 'ş' | 'Ś' | 'Š' | 'Ş' => 's',
        'ť' | 'ţ' | 'Ť' | 'Ţ' => 't',
        'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'Ù' | 'Ú' | 'Û' | 'Ü' | 'Ū' | 'Ŭ'
        | 'Ů' | 'Ű' => 'u',
        'ý' | 'ÿ' | 'Ý' | 'Ÿ' => 'y',
        'ź' | 'ż' | 'ž' | 'Ź' | 'Ż' | 'Ž' => 'z',
        _ => c,
    }
}

fn norm_name(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        let c = deaccent(c);
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        }
    }
    out
}

fn parse_num(s: &str) -> Option<f64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    t.parse::<f64>().ok()
}

// JSON helpers
fn num(x: f64, d: usize) -> String {
    if !x.is_finite() {
        return "0".to_string();
    }
    let mut s = format!("{:.*}", d, x);
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s == "-0" {
        s = "0".to_string();
    }
    s
}

fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | bytes[i + 2] as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(B64[(n >> 6) as usize & 63] as char);
        out.push(B64[n as usize & 63] as char);
        i += 3;
    }
    let rest = bytes.len() - i;
    if rest == 1 {
        let n = (bytes[i] as u32) << 16;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push_str("==");
    } else if rest == 2 {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(B64[(n >> 6) as usize & 63] as char);
        out.push('=');
    }
    out
}

// ---------------------------------------------------------------- input data

#[derive(Clone)]
struct Player {
    name: String,
    uscf: String,
    rating: f64,
    proj: f64,
    proj_missing: bool,
    unrated: bool,
    half_byes: usize,
    // the exact rounds of the requested half-point byes
    half_bye_rounds: Vec<usize>,
    zero_rounds: Vec<usize>,
}

#[derive(Clone)]
struct LastYear {
    section: String,
    rating: Option<f64>,
    pts: f64,
    place: Option<f64>,
}

struct TeamDef {
    name: String,
    idxs: Vec<usize>,
}

struct Cfg {
    section: String,
    n: usize,
    players: Vec<Player>,
    rating: Vec<f64>,
    form_sd: Vec<f64>,
    trend_bias: Vec<f64>,
    class_of: Vec<i8>,
    class_names: Vec<String>,
    mate: Vec<u8>,             // n*n, 1 when the two players are teammates
    team_of: Vec<usize>,       // team index, or usize::MAX
    team_names: Vec<String>,
    teams: Vec<TeamDef>,
    medal_places: usize,
    team_trophies: usize,
    sims: usize,
    detail_sims: usize,
    // runs that count the opponent and score-by-score tables (the detail sample)
    detail_runs: usize,
    // round 1 pairings that are already published: (white, black, white)
    fixed_r1: Vec<(usize, usize, usize)>,
    // round 1 byes from the published list: (player, points)
    fixed_byes: Vec<(usize, f64)>,
    live: bool,
    accelerated: bool,
    seed: u32,
    prior: Vec<Option<LastYear>>,
    intercept: f64,
    slope: f64,
    rated: usize,
}

fn prize_rules(section: &str) -> (usize, usize, Vec<(i32, i32)>) {
    let r = match section {
        "Kindergarten" => (10, 5, vec![(800, 999), (600, 799), (400, 599)]),
        "1st Grade" => (15, 5, vec![(800, 999), (600, 799), (400, 599)]),
        "2nd Grade" => (25, 10, vec![(1000, 1299), (700, 999), (400, 699)]),
        "3rd Grade" => (25, 10, vec![(1000, 1299), (700, 999), (400, 699)]),
        "4th Grade" => (25, 10, vec![(1100, 1399), (800, 1099), (500, 799)]),
        "5th Grade" => (30, 10, vec![(1100, 1399), (800, 1099), (500, 799)]),
        "6th Grade" => (25, 10, vec![(1400, 1699), (1100, 1399), (800, 1099)]),
        "7th Grade" => (20, 10, vec![(1400, 1699), (1100, 1399), (800, 1099)]),
        "8th Grade" => (20, 10, vec![(1400, 1699), (1100, 1399), (800, 1099)]),
        "9th Grade" => (15, 5, vec![(1600, 1899), (1300, 1599), (1000, 1299)]),
        "10th Grade" => (10, 5, vec![(1600, 1899), (1300, 1599), (1000, 1299)]),
        "11th Grade" => (10, 5, vec![(1600, 1899), (1300, 1599), (1000, 1299)]),
        "12th Grade" => (10, 5, vec![(1600, 1899), (1300, 1599), (1000, 1299)]),
        _ => (25, 10, vec![(1000, 1299), (700, 999), (400, 699)]),
    };
    r
}

fn load() -> Cfg {
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str, d: &str| -> String {
        let key = format!("--{}", k);
        for i in 0..args.len() {
            if args[i] == key && i + 1 < args.len() {
                return args[i + 1].clone();
            }
        }
        d.to_string()
    };
    let section = arg("section", "2nd Grade");
    let sims: usize = arg("sims", "1000").parse().unwrap_or(1000);
    let live = arg("live", "1") != "0";
    let detail_sims: usize = arg("detail", &sims.to_string()).parse().unwrap_or(sims);
    let detail_sims = detail_sims.min(sims);
    // the opponent and score-by-score tables use more runs than the stored
    // per-run matrices; every one of those counts is divided by this number
    let detail_runs: usize = arg("detailruns", "50000").parse().unwrap_or(50000);
    let detail_runs = detail_runs.min(sims).max(1);
    let default_input = if section == "2nd Grade" {
        "data".to_string()
    } else {
        format!("data/sections/{}", slugify(&section))
    };
    let input_dir = arg("input", &default_input);

    let (medal_places, team_trophies, bands) = prize_rules(&section);
    let mut class_names: Vec<String> = bands.iter().map(|(lo, hi)| format!("{}-{}", lo, hi)).collect();
    class_names.push(format!("Under {} / Unrated", bands[bands.len() - 1].0));

    // players.txt: a markdown table, one row per player
    let raw = fs::read_to_string(format!("{}/players.txt", input_dir))
        .unwrap_or_else(|e| panic!("cannot read {}/players.txt: {}", input_dir, e));
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut seen_header = false;
    for line in raw.split('\n') {
        let l = line.trim();
        if !l.starts_with('|') {
            continue;
        }
        let after: String = l.chars().skip(1).collect();
        if after.trim_start().starts_with('-') {
            continue;
        }
        if !seen_header {
            seen_header = true;
            continue;
        }
        let cells: Vec<String> = l.split('|').map(|c| c.trim().to_string()).collect();
        if cells.len() < 3 {
            continue;
        }
        rows.push(cells[1..cells.len() - 1].to_vec());
    }

    let mut players: Vec<Player> = Vec::with_capacity(rows.len());
    for (idx, c) in rows.iter().enumerate() {
        let name = c[0].clone();
        let rating = parse_num(c.get(1).map(|s| s.as_str()).unwrap_or(""));
        let bye_raw = c.get(2).cloned().unwrap_or_default();
        let proj = parse_num(c.get(3).map(|s| s.as_str()).unwrap_or(""));
        let uscf = c.get(4).cloned().unwrap_or_default();
        // The entry list shows the round of each requested half-point bye
        // ("6" = round 6, not six byes). US Chess allows at most two.
        let mut half_bye_rounds: Vec<usize> = Vec::new();
        // "0pt: 7" is a zero-point bye, not a half-point bye
        let half_raw = if bye_raw.to_ascii_lowercase().starts_with("0pt") {
            ""
        } else {
            bye_raw.as_str()
        };
        for part in half_raw.split(|c: char| !c.is_ascii_digit()) {
            if part.is_empty() {
                continue;
            }
            if let Ok(r) = part.parse::<usize>() {
                if (1..=ROUNDS).contains(&r) {
                    half_bye_rounds.push(r);
                }
            }
        }
        half_bye_rounds.sort_unstable();
        half_bye_rounds.dedup();
        if half_bye_rounds.len() > 2 {
            half_bye_rounds.truncate(2);
        }
        let half_byes = half_bye_rounds.len();
        let mut zero_rounds = Vec::new();
        let low = bye_raw.to_ascii_lowercase();
        if low.starts_with("0pt:") {
            let digits: String = bye_raw[4..].trim().chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(r) = digits.parse::<usize>() {
                zero_rounds.push(r);
            }
        }
        let _ = idx;
        players.push(Player {
            unrated: rating.is_none(),
            name,
            uscf,
            rating: rating.unwrap_or(0.0),
            proj: proj.unwrap_or(3.0),
            proj_missing: proj.is_none(),
            half_byes,
            half_bye_rounds,
            zero_rounds,
        });
    }
    let n = players.len();

    // unrated: fit rating = intercept + slope * projected points
    let rated: Vec<usize> = (0..n).filter(|&i| !players[i].unrated).collect();
    let mut mx = 0.0;
    let mut my = 0.0;
    for &i in &rated {
        mx += players[i].proj;
        my += players[i].rating;
    }
    mx /= rated.len() as f64;
    my /= rated.len() as f64;
    let mut sxy = 0.0;
    let mut sxx = 0.0;
    for &i in &rated {
        let x = players[i].proj;
        sxy += (x - mx) * (players[i].rating - my);
        sxx += (x - mx) * (x - mx);
    }
    let slope = if sxx != 0.0 { sxy / sxx } else { 0.0 };
    let intercept = my - slope * mx;
    for p in players.iter_mut() {
        if !p.proj_missing {
            continue;
        }
        // an unrated player has no rating yet (0 here, as in the JavaScript)
        let raw = (p.rating - intercept) / slope;
        let est = if raw.is_finite() { raw } else { 3.0 };
        p.proj = (est.max(0.0).min(ROUNDS as f64) * 10.0).round() / 10.0;
    }
    for p in players.iter_mut() {
        if p.unrated {
            let r = intercept + slope * p.proj;
            p.rating = r.round().max(100.0);
        }
    }

    // teams.csv: "Player, Team"
    let mut team_names: Vec<String> = Vec::new();
    let mut team_of = vec![usize::MAX; n];
    let team_file = format!("{}/teams.csv", input_dir);
    if let Ok(txt) = fs::read_to_string(&team_file) {
        let mut by_name: HashMap<String, usize> = HashMap::new();
        let mut by_uscf: HashMap<String, usize> = HashMap::new();
        for (i, p) in players.iter().enumerate() {
            by_name.insert(norm_name(&p.name), i);
            if !p.uscf.is_empty() && p.uscf != "0" {
                by_uscf.insert(p.uscf.clone(), i);
            }
        }
        for line in txt.split(['\n', '\r']) {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            let mut parts: Vec<String> = t
                .split([',', '\t', ';'])
                .map(|s| s.trim_matches('"').trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if parts.len() < 2 {
                continue;
            }
            let first = parts[0].to_ascii_lowercase();
            if (first == "player" || first == "name") && parts[1].to_ascii_lowercase().starts_with("team") {
                continue;
            }
            let team = parts.split_off(1).join(", ");
            let key = norm_name(&parts[0]);
            let p = by_name.get(&key).copied().or_else(|| by_uscf.get(&parts[0]).copied());
            if let Some(p) = p {
                let ti = match team_names.iter().position(|x| x == &team) {
                    Some(t) => t,
                    None => {
                        team_names.push(team.clone());
                        team_names.len() - 1
                    }
                };
                team_of[p] = ti;
            }
        }
    }

    let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
    for i in 0..n {
        if team_of[i] != usize::MAX {
            groups.entry(team_of[i]).or_default().push(i);
        }
    }
    let mut teams: Vec<TeamDef> = groups
        .into_iter()
        .filter(|(_, v)| v.len() >= 2)
        .map(|(ti, mut idxs)| {
            idxs.sort();
            TeamDef { name: team_names[ti].clone(), idxs }
        })
        .collect();
    teams.sort_by(|a, b| a.name.cmp(&b.name));

    // 28N: teammates should not be paired
    let mut mate = vec![0u8; n * n];
    for t in teams.iter() {
        for x in 0..t.idxs.len() {
            for y in (x + 1)..t.idxs.len() {
                let (a, b) = (t.idxs[x], t.idxs[y]);
                mate[a * n + b] = 1;
                mate[b * n + a] = 1;
            }
        }
    }

    // class prizes
    let mut class_of = vec![-1i8; n];
    for i in 0..n {
        if players[i].unrated {
            class_of[i] = (class_names.len() - 1) as i8;
            continue;
        }
        for (c, (lo, hi)) in bands.iter().enumerate() {
            if players[i].rating >= *lo as f64 && players[i].rating <= *hi as f64 {
                class_of[i] = c as i8;
                break;
            }
        }
        if class_of[i] < 0 && players[i].rating > bands[0].1 as f64 {
            class_of[i] = -1;
        }
        if class_of[i] < 0 && players[i].rating < bands[bands.len() - 1].0 as f64 {
            class_of[i] = (class_names.len() - 1) as i8;
        }
    }

    // last year's K-12, a small trend bias
    let mut last_year: HashMap<String, LastYear> = HashMap::new();
    if let Ok(txt) = fs::read_to_string("data/last-year.csv") {
        for line in txt.split(['\n', '\r']) {
            let t = line.trim();
            if t.is_empty() || t.to_ascii_lowercase().starts_with("name") {
                continue;
            }
            let f: Vec<&str> = t.split(',').map(|s| s.trim()).collect();
            if f.len() < 4 || f[0].is_empty() {
                continue;
            }
            last_year.insert(
                norm_name(f[0]),
                LastYear {
                    section: f[1].to_string(),
                    rating: parse_num(f[2]),
                    pts: parse_num(f[3]).unwrap_or(f64::NAN),
                    place: f.get(4).and_then(|s| parse_num(s)),
                },
            );
        }
    }
    let mut prior: Vec<Option<LastYear>> = Vec::with_capacity(n);
    for p in players.iter() {
        prior.push(last_year.get(&norm_name(&p.name)).cloned());
    }

    let mut form_sd = vec![0.0f64; n];
    let mut trend_bias = vec![0.0f64; n];
    for i in 0..n {
        let p = &players[i];
        form_sd[i] = form_sd_for(p.rating, p.unrated);
        if p.unrated {
            trend_bias[i] = 0.0;
            continue;
        }
        // The organizer's projection above the rating line is a plus, below it
        // is a minus. (Before, the sign was backwards.)
        let implied = intercept + slope * p.proj;
        let mut b = TREND_WEIGHT * (implied - p.rating);
        if let Some(ly) = &prior[i] {
            if ly.pts.is_finite() {
                // A player who jumped a lot since last year is not judged by
                // last year's score. The bigger the jump, the less it counts.
                let jump = ly.rating.map(|r| p.rating - r).unwrap_or(0.0);
                let shrink = if jump > 100.0 {
                    (1.0 - (jump - 100.0) / 300.0).max(0.0)
                } else {
                    1.0
                };
                let t = ((ly.pts - 3.5) * LAST_YEAR_WEIGHT)
                    .max(-LAST_YEAR_CAP)
                    .min(LAST_YEAR_CAP);
                b += t * shrink;
            }
        }
        trend_bias[i] = b;
    }

    // accelerated pairings: the 2026 regulations declare them for 3rd, 4th
    // and 5th grade. Rounds 1 and 2 pair the top half and the bottom half as
    // two separate Swiss fields.
    let accelerated = matches!(section.as_str(), "3rd Grade" | "4th Grade" | "5th Grade");

    // Published round 1 pairings. The file has one board per line,
    // "White name|Black name". The real pairings replace the 28J pairing of
    // round 1, so every chance in the output starts from the real board.
    let pair_file = arg("pairings", "");
    let mut fixed_r1: Vec<(usize, usize, usize)> = Vec::new();
    let mut fixed_byes: Vec<(usize, f64)> = Vec::new();
    if !pair_file.is_empty() {
        match fs::read_to_string(&pair_file) {
            Ok(txt) => {
                let mut by_name: HashMap<String, usize> = HashMap::new();
                for (i, p) in players.iter().enumerate() {
                    by_name.insert(norm_name(&p.name), i);
                }
                for line in txt.split(['\n', '\r']) {
                    let t = line.trim();
                    if t.is_empty() || t.starts_with('#') {
                        continue;
                    }
                    let f: Vec<&str> = t.split('|').map(|s| s.trim()).collect();
                    if f.len() < 2 {
                        continue;
                    }
                    if f[1].eq_ignore_ascii_case("bye") {
                        if let Some(&i) = by_name.get(&norm_name(f[0])) {
                            let pts = f.get(2).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.5);
                            fixed_byes.push((i, pts));
                        }
                        continue;
                    }
                    if let (Some(&w), Some(&b)) =
                        (by_name.get(&norm_name(f[0])), by_name.get(&norm_name(f[1])))
                    {
                        if w != b {
                            fixed_r1.push((w, b, w));
                        }
                    }
                }
            }
            Err(e) => eprintln!("cannot read pairings file {}: {}", pair_file, e),
        }
        eprintln!(
            "published round 1 pairings: {} boards, {} byes",
            fixed_r1.len(),
            fixed_byes.len()
        );
    }

    let rating = players.iter().map(|p| p.rating).collect();
    Cfg {
        fixed_r1,
        fixed_byes,
        section,
        n,
        players,
        rating,
        form_sd,
        trend_bias,
        class_of,
        class_names,
        mate,
        team_of,
        team_names,
        teams,
        medal_places,
        team_trophies,
        sims,
        detail_sims,
        detail_runs,
        live,
        accelerated,
        seed: arg("seed", &SEED.to_string()).parse().unwrap_or(SEED),
        prior,
        intercept,
        slope,
        rated: rated.len(),
    }
}

// ------------------------------------------------------------- accumulators

#[derive(Clone, Default)]
struct Stats {
    forced_repeats: i64,
    teammate_pairs: i64,
    team_swaps: i64,
    color_triples: i64,
}

#[derive(Clone)]
struct TeamAgg {
    sum: f64,
    rank_sum: i64,
    firsts: i64,
    trophies: i64,
    dist: Vec<i64>,
    in_top3: Vec<i64>,
    what_if: Vec<i64>,
}

struct Agg {
    score_sum: Vec<f64>,
    place_sum: Vec<f64>,
    first_share: Vec<f64>,
    top3_share: Vec<f64>,
    bye_count: Vec<i64>,
    score_hist: Vec<i64>,
    // score histogram over the detail runs only, so it matches score_medal
    detail_hist: Vec<i64>,
    medal_count: Vec<i64>,
    class_medal_count: Vec<i64>,
    class_win_count: Vec<i64>,
    score_medal: Vec<i64>,
    score_class: Vec<i64>,
    meet: Option<Vec<i32>>,
    pair_pts: Option<Vec<f64>>,
    pair_round: Option<Vec<i32>>,
    pair_round_white: Option<Vec<i32>>,
    scores_matrix: Option<Vec<u8>>,
    round_matrix: Option<Vec<u16>>,
    teams: Vec<TeamAgg>,
    class_tiebreak: i64,
    team_tiebreak: i64,
    stats: Stats,
}

impl Agg {
    fn new(cfg: &Cfg, detail: bool, live: bool) -> Agg {
        let n = cfg.n;
        let r2 = 2 * ROUNDS + 1;
        let nn = n * n;
        Agg {
            score_sum: vec![0.0; n],
            place_sum: vec![0.0; n],
            first_share: vec![0.0; n],
            top3_share: vec![0.0; n],
            bye_count: vec![0; n],
            score_hist: vec![0; n * r2],
            detail_hist: vec![0; n * r2],
            medal_count: vec![0; n],
            class_medal_count: vec![0; n],
            class_win_count: vec![0; n],
            score_medal: vec![0; n * r2],
            score_class: vec![0; n * r2],
            meet: if detail { Some(vec![0; nn]) } else { None },
            pair_pts: if detail { Some(vec![0.0; nn]) } else { None },
            pair_round: if detail { Some(vec![0; ROUNDS * nn]) } else { None },
            pair_round_white: if detail { Some(vec![0; ROUNDS * nn]) } else { None },
            scores_matrix: if detail { Some(vec![0u8; cfg.detail_sims * n]) } else { None },
            round_matrix: if detail && live {
                Some(vec![0u16; cfg.detail_sims * n])
            } else {
                None
            },
            teams: cfg
                .teams
                .iter()
                .map(|t| TeamAgg {
                    sum: 0.0,
                    rank_sum: 0,
                    firsts: 0,
                    trophies: 0,
                    dist: vec![0; 6 * ROUNDS + 1],
                    in_top3: vec![0; t.idxs.len()],
                    what_if: vec![0; t.idxs.len()],
                })
                .collect(),
            class_tiebreak: 0,
            team_tiebreak: 0,
            stats: Stats::default(),
        }
    }

    fn merge(&mut self, o: Agg) {
        fn add_f(a: &mut [f64], b: &[f64]) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        fn add_i(a: &mut [i64], b: &[i64]) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        add_f(&mut self.score_sum, &o.score_sum);
        add_f(&mut self.place_sum, &o.place_sum);
        add_f(&mut self.first_share, &o.first_share);
        add_f(&mut self.top3_share, &o.top3_share);
        add_i(&mut self.bye_count, &o.bye_count);
        add_i(&mut self.score_hist, &o.score_hist);
        add_i(&mut self.detail_hist, &o.detail_hist);
        add_i(&mut self.medal_count, &o.medal_count);
        add_i(&mut self.class_medal_count, &o.class_medal_count);
        add_i(&mut self.class_win_count, &o.class_win_count);
        add_i(&mut self.score_medal, &o.score_medal);
        add_i(&mut self.score_class, &o.score_class);
        if let (Some(a), Some(b)) = (self.meet.as_mut(), o.meet.as_ref()) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        if let (Some(a), Some(b)) = (self.pair_pts.as_mut(), o.pair_pts.as_ref()) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        if let (Some(a), Some(b)) = (self.pair_round.as_mut(), o.pair_round.as_ref()) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        if let (Some(a), Some(b)) = (self.pair_round_white.as_mut(), o.pair_round_white.as_ref()) {
            for (x, y) in a.iter_mut().zip(b) {
                *x += *y;
            }
        }
        if let Some(b) = o.scores_matrix {
            if let Some(a) = self.scores_matrix.as_mut() {
                a.copy_from_slice(&b);
            }
        }
        if let Some(b) = o.round_matrix {
            if let Some(a) = self.round_matrix.as_mut() {
                a.copy_from_slice(&b);
            }
        }
        for (x, y) in self.teams.iter_mut().zip(o.teams.iter()) {
            x.sum += y.sum;
            x.rank_sum += y.rank_sum;
            x.firsts += y.firsts;
            x.trophies += y.trophies;
            add_i(&mut x.dist, &y.dist);
            add_i(&mut x.in_top3, &y.in_top3);
            add_i(&mut x.what_if, &y.what_if);
        }
        self.class_tiebreak += o.class_tiebreak;
        self.team_tiebreak += o.team_tiebreak;
        self.stats.forced_repeats += o.stats.forced_repeats;
        self.stats.teammate_pairs += o.stats.teammate_pairs;
        self.stats.team_swaps += o.stats.team_swaps;
        self.stats.color_triples += o.stats.color_triples;
    }
}

// ------------------------------------------------------------------- one run

struct Sim<'a> {
    cfg: &'a Cfg,
    n: usize,
    rate: Vec<f64>,
    draw_base: f64,
    rng: Rng,
    score: Vec<f64>,
    form: Vec<f64>,
    wc: Vec<u8>,
    bc: Vec<u8>,
    had_bye: Vec<u8>,
    pno: Vec<i32>,
    hist: Vec<i8>,
    round_res: Vec<f64>,
    round_opp: Vec<i32>,
    played: Vec<u8>,
    round: usize,
    stats: Stats,
}

impl<'a> Sim<'a> {
    fn new(cfg: &'a Cfg, draw_base: f64, rating_scale: f64, seed: u32) -> Sim<'a> {
        let n = cfg.n;
        Sim {
            cfg,
            n,
            rate: cfg.rating.iter().map(|r| 1000.0 + rating_scale * (r - 1000.0)).collect(),
            draw_base,
            rng: Rng::new(seed),
            score: vec![0.0; n],
            form: vec![0.0; n],
            wc: vec![0; n],
            bc: vec![0; n],
            had_bye: vec![0; n],
            pno: vec![0; n],
            hist: vec![-1; n * ROUNDS],
            round_res: vec![0.0; n * ROUNDS],
            round_opp: vec![-1; n * ROUNDS],
            played: vec![0; n * n],
            round: 0,
            stats: Stats::default(),
        }
    }

    #[inline]
    fn key(&self, a: usize, b: usize) -> usize {
        if a < b {
            a * self.n + b
        } else {
            b * self.n + a
        }
    }

    #[inline]
    fn mates(&self, a: usize, b: usize) -> bool {
        self.cfg.mate[a * self.n + b] != 0
    }

    #[inline]
    fn was_played(&self, a: usize, b: usize) -> bool {
        self.played[self.key(a, b)] != 0
    }

    fn due_color(&self, i: usize) -> u8 {
        if self.wc[i] > self.bc[i] {
            return BLACK;
        }
        if self.bc[i] > self.wc[i] {
            return WHITE;
        }
        let mut r = self.round as isize - 2;
        while r >= 0 {
            let h = self.hist[i * ROUNDS + r as usize];
            if h != -1 {
                return 3 - h as u8;
            }
            r -= 1;
        }
        0
    }

    fn color_priority(&self, p: usize, q: usize) -> usize {
        let up = (self.wc[p] as i32 - self.bc[p] as i32).abs();
        let uq = (self.wc[q] as i32 - self.bc[q] as i32).abs();
        if (up > 0) != (uq > 0) {
            return if up > 0 { p } else { q };
        }
        if up != uq {
            return if up > uq { p } else { q };
        }
        let mut r = self.round as isize - 2;
        while r >= 0 {
            let a = self.hist[p * ROUNDS + r as usize];
            let b = self.hist[q * ROUNDS + r as usize];
            if a != b {
                // a history entry is never 0, so the older branches of the
                // JavaScript check cannot be taken
                return if a == BLACK as i8 { p } else { q };
            }
            r -= 1;
        }
        if self.pno[p] <= self.pno[q] {
            p
        } else {
            q
        }
    }

    #[inline]
    fn triple(&self, i: usize, c: u8) -> i32 {
        if self.round >= 3
            && self.hist[i * ROUNDS + self.round - 2] == c as i8
            && self.hist[i * ROUNDS + self.round - 3] == c as i8
        {
            1
        } else {
            0
        }
    }

    fn choose_white(&self, p: usize, q: usize) -> usize {
        let dp = self.due_color(p);
        let dq = self.due_color(q);
        let w;
        if dp == WHITE && dq != WHITE {
            w = p;
        } else if dq == WHITE && dp != WHITE {
            w = q;
        } else if dp == BLACK && dq != BLACK {
            w = q;
        } else if dq == BLACK && dp != BLACK {
            w = p;
        } else if dp == 0 && dq == 0 {
            w = if self.pno[p] <= self.pno[q] { p } else { q };
        } else {
            let pr = self.color_priority(p, q);
            w = if dp == WHITE {
                pr
            } else if pr == p {
                q
            } else {
                p
            };
        }
        let other = if w == p { q } else { p };
        let keep = self.triple(w, WHITE) + self.triple(other, BLACK);
        let flip = self.triple(other, WHITE) + self.triple(w, BLACK);
        if flip < keep {
            other
        } else {
            w
        }
    }

    fn pair_quality(&self, a: usize, b: usize) -> i32 {
        let w = self.choose_white(a, b);
        let bl = if w == a { b } else { a };
        let mut q = 10 * (self.triple(w, WHITE) + self.triple(bl, BLACK));
        let dw = self.due_color(a);
        let db = self.due_color(b);
        if dw != 0 && (dw == WHITE) != (w == a) {
            q += 1;
        }
        if db != 0 && (db == WHITE) != (w == b) {
            q += 1;
        }
        q
    }

    fn play(&mut self, p: usize, q: usize, forced_white: Option<usize>, detail: bool, agg: &mut Agg) {
        let n = self.n;
        let key = self.key(p, q);
        if self.played[key] != 0 {
            self.stats.forced_repeats += 1;
        }
        if self.mates(p, q) {
            self.stats.teammate_pairs += 1;
        }
        self.played[key] = 1;

        let white = match forced_white {
            Some(w) => w,
            None => self.choose_white(p, q),
        };
        let black = if white == p { q } else { p };
        self.wc[white] += 1;
        self.bc[black] += 1;
        self.hist[white * ROUNDS + self.round - 1] = WHITE as i8;
        self.hist[black * ROUNDS + self.round - 1] = BLACK as i8;
        if self.round >= 3 {
            for &i in [white, black].iter() {
                let c = if i == white { WHITE } else { BLACK };
                if self.hist[i * ROUNDS + self.round - 2] == c as i8
                    && self.hist[i * ROUNDS + self.round - 3] == c as i8
                {
                    self.stats.color_triples += 1;
                }
            }
        }

        // one game: this week's form plus a game swing
        let g1 = if GAME_SD > 0.0 { self.rng.gauss() * GAME_SD } else { 0.0 };
        let g2 = if GAME_SD > 0.0 { self.rng.gauss() * GAME_SD } else { 0.0 };
        let d = (self.rate[q] + self.form[q] + g1) - (self.rate[p] + self.form[p] + g2);
        // 10^(d/400) = 2^(d * log2(10) / 400); exp2 is much faster than powf
        let e = 1.0 / (1.0 + (d * 0.008314545125684).exp2());
        // Draws are more common at higher ratings, so the base rate follows
        // the average rating of the two players (about 7.5% at 500, 15% at 2000).
        let avg_r = (self.rate[p] + self.rate[q]) / 2.0;
        let rate_factor = 0.5 + 0.5 * (avg_r / 2000.0).min(1.0);
        let draw = (self.draw_base * rate_factor * (-d.abs() / DRAW_DECAY).exp()).min(0.9);
        let pw = (e - draw / 2.0).max(0.0);
        let pd = draw.min(1.0 - pw);
        let u = self.rng.next_f();
        let res = if u < pw {
            1.0
        } else if u < pw + pd {
            0.5
        } else {
            0.0
        };

        self.score[p] += res;
        self.score[q] += 1.0 - res;
        self.round_res[p * ROUNDS + self.round - 1] = res;
        self.round_res[q * ROUNDS + self.round - 1] = 1.0 - res;
        self.round_opp[p * ROUNDS + self.round - 1] = q as i32;
        self.round_opp[q * ROUNDS + self.round - 1] = p as i32;

        if detail {
            agg.meet.as_mut().unwrap()[key] += 1;
            agg.pair_pts.as_mut().unwrap()[key] += if p < q { res } else { 1.0 - res };
            agg.pair_round.as_mut().unwrap()[(self.round - 1) * n * n + key] += 1;
            let low = if p < q { p } else { q };
            if white == low {
                agg.pair_round_white.as_mut().unwrap()[(self.round - 1) * n * n + key] += 1;
            }
        }
    }

    fn color_swaps(&self, pairs: &mut Vec<(usize, usize)>) {
        if pairs.len() < 2 {
            return;
        }
        for _pass in 0..4 {
            let mut best_gain = 0;
            let mut bi: isize = -1;
            let mut bj: isize = -1;
            let limit = if pairs.len() < 12 { 200.0 } else { 80.0 };
            for i in 0..pairs.len() - 1 {
                let j = i + 1;
                let (u1, v1) = pairs[i];
                let (u2, v2) = pairs[j];
                if (self.rate[v1] - self.rate[v2]).abs() > limit {
                    continue;
                }
                if self.was_played(u1, v2) || self.was_played(u2, v1) {
                    continue;
                }
                if self.mates(u1, v2) || self.mates(u2, v1) {
                    continue;
                }
                let gain = self.pair_quality(u1, v1) + self.pair_quality(u2, v2)
                    - self.pair_quality(u1, v2)
                    - self.pair_quality(u2, v1);
                if gain > best_gain {
                    best_gain = gain;
                    bi = i as isize;
                    bj = j as isize;
                }
            }
            if bi < 0 {
                break;
            }
            let t = pairs[bi as usize].1;
            pairs[bi as usize].1 = pairs[bj as usize].1;
            pairs[bj as usize].1 = t;
        }
    }

    fn half_matching(
        &self,
        members: &[usize],
        avoid_team: bool,
        used: &mut [bool],
        pairs: &mut [(usize, usize)],
    ) -> Option<Vec<(usize, usize)>> {
        let h = members.len() / 2;
        if h == 0 {
            return None;
        }
        for u in used[..h].iter_mut() {
            *u = false;
        }
        let mut budget: i32 = 20000;
        if self.half_dfs(0, h, members, used, pairs, &mut budget, avoid_team) {
            Some(pairs[..h].to_vec())
        } else {
            None
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn half_dfs(
        &self,
        i: usize,
        h: usize,
        members: &[usize],
        used: &mut [bool],
        pairs: &mut [(usize, usize)],
        budget: &mut i32,
        avoid_team: bool,
    ) -> bool {
        if i == h {
            return true;
        }
        *budget -= 1;
        if *budget < 0 {
            return false;
        }
        let u = members[i];
        macro_rules! attempt {
            ($j:expr) => {{
                let j = $j;
                if !used[j] {
                    let v = members[h + j];
                    if !self.was_played(u, v) && !(avoid_team && self.mates(u, v)) {
                        used[j] = true;
                        pairs[i] = (u, v);
                        if self.half_dfs(i + 1, h, members, used, pairs, budget, avoid_team) {
                            return true;
                        }
                        used[j] = false;
                    }
                }
            }};
        }
        // nearest lower-half player first: |j - i| ascending, then j ascending
        attempt!(i);
        for d in 1..h {
            if d <= i {
                attempt!(i - d);
            }
            if i + d < h {
                attempt!(i + d);
            }
        }
        false
    }

    fn full_matching(&self, members: &[usize], avoid_team: bool) -> Option<Vec<(usize, usize)>> {
        let mut pool: Vec<usize> = members.to_vec();
        let mut out: Vec<(usize, usize)> = Vec::with_capacity(members.len() / 2);
        let mut budget: i32 = 30000;
        if self.full_dfs(&mut pool, &mut out, &mut budget, avoid_team) {
            Some(out)
        } else {
            None
        }
    }

    fn full_dfs(
        &self,
        pool: &mut Vec<usize>,
        out: &mut Vec<(usize, usize)>,
        budget: &mut i32,
        avoid_team: bool,
    ) -> bool {
        if pool.is_empty() {
            return true;
        }
        *budget -= 1;
        if *budget < 0 {
            return false;
        }
        let a = pool.remove(0);
        let mut k = 0;
        while k < pool.len() {
            let v = pool[k];
            if !self.was_played(a, v) && !(avoid_team && self.mates(a, v)) {
                let b = pool.remove(k);
                out.push((a, b));
                if self.full_dfs(pool, out, budget, avoid_team) {
                    return true;
                }
                out.pop();
                pool.insert(k, b);
            }
            k += 1;
        }
        pool.insert(0, a);
        false
    }

    fn any_matching(&self, members: &[usize]) -> Vec<(usize, usize)> {
        let mut pool: Vec<usize> = members.to_vec();
        let mut pairs = Vec::new();
        while pool.len() > 1 {
            let a = pool.remove(0);
            let mut pick: isize = -1;
            for k in 0..pool.len() {
                if !self.was_played(a, pool[k]) {
                    pick = k as isize;
                    break;
                }
            }
            if pick < 0 {
                pick = 0;
            }
            let b = pool.remove(pick as usize);
            pairs.push((a, b));
        }
        pairs
    }

    fn pair_group(
        &self,
        members: &[usize],
        used: &mut [bool],
        pairs_buf: &mut [(usize, usize)],
    ) -> Vec<(usize, usize)> {
        if members.len() < 2 {
            return Vec::new();
        }
        let mut pairs = self
            .half_matching(members, true, used, pairs_buf)
            .or_else(|| self.half_matching(members, false, used, pairs_buf))
            .or_else(|| self.full_matching(members, true))
            .or_else(|| self.full_matching(members, false))
            .unwrap_or_else(|| self.any_matching(members));
        self.color_swaps(&mut pairs);
        pairs
    }
}

fn run_range(
    cfg: &Cfg,
    draw_base: f64,
    rating_scale: f64,
    detail: bool,
    live: bool,
    start: usize,
    end: usize,
) -> Agg {
    let n = cfg.n;
    let r2 = 2 * ROUNDS + 1;
    let mut agg = Agg::new(cfg, detail, live);
    let mut sim = Sim::new(cfg, draw_base, rating_scale, cfg.seed ^ (start as u32).wrapping_mul(0x9E3779B1));
    let profile = std::env::var("SIM_PROFILE").is_ok();
    let mut t_pair = 0u64;
    let mut t_sort = 0u64;
    let mut t_team = 0u64;
    let mut t_setup = 0u64;
    let mut t_group = 0u64;
    let mut t_match = 0u64;
    let mut t_play = 0u64;

    // the rated order never changes, so it is sorted once, not once per run
    let mut rated_idx: Vec<usize> = (0..n).filter(|&i| !cfg.players[i].unrated).collect();
    rated_idx.sort_by(|&a, &b| {
        sim.rate[b]
            .partial_cmp(&sim.rate[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    let unrated_base: Vec<usize> = (0..n).filter(|&i| cfg.players[i].unrated).collect();
    let mut unrated_idx: Vec<usize> = unrated_base.clone();

    let mut cumul = vec![0.0f64; n];
    let mut mm = vec![0.0f64; n];
    let mut solk = vec![0.0f64; n];
    let mut rand = vec![0.0f64; n];
    let mut place_of = vec![0i32; n];
    let mut vals: Vec<f64> = Vec::new();
    let mut m_used: Vec<bool> = vec![false; n];
    let mut m_pairs: Vec<(usize, usize)> = vec![(0, 0); n];
    let mut keys: Vec<i64> = vec![0; n];

    for sidx in start..end {
        // the opponent tables count this run only inside the detail sample
        let detail = detail && sidx < cfg.detail_runs;
        t_group = 0;
        t_match = 0;
        t_play = 0;
        let mark = std::time::Instant::now();
        // a fresh random stream for every run, so any run order gives the same
        // answer
        sim.rng = Rng::new(cfg.seed ^ (sidx as u32).wrapping_mul(0x9E3779B1));
        sim.score.fill(0.0);
        cumul.fill(0.0);
        sim.wc.fill(0);
        sim.bc.fill(0);
        sim.had_bye.fill(0);
        sim.played.fill(0);
        sim.round_res.fill(-1.0);
        sim.round_opp.fill(-1);
        sim.hist.fill(-1);

        // this week's form
        for i in 0..n {
            let mut f = cfg.trend_bias[i] + sim.rng.gauss() * cfg.form_sd[i];
            let u = sim.rng.next_f();
            if u < WEEK_SHOCK_P {
                f -= WEEK_SHOCK_Z * cfg.form_sd[i];
            } else if u > 1.0 - WEEK_SHOCK_P {
                f += WEEK_SHOCK_Z * cfg.form_sd[i];
            }
            sim.form[i] = f;
        }

        // 28A: pairing numbers, rated by rating (the same order every run),
        // unrated at the bottom in random order
        for k in (1..unrated_idx.len()).rev() {
            let j = (sim.rng.next_f() * (k as f64 + 1.0)) as usize;
            let j = j.min(k);
            unrated_idx.swap(k, j);
        }
        let mut rank = 0;
        for &i in rated_idx.iter().chain(unrated_idx.iter()) {
            sim.pno[i] = rank;
            rank += 1;
        }

        t_setup += mark.elapsed().as_nanos() as u64;
        let mark_rounds = std::time::Instant::now();
        for round in 1..=ROUNDS {
            sim.round = round;
            let mut avail: Vec<usize> = Vec::with_capacity(n);
            for i in 0..n {
                let p = &cfg.players[i];
                if p.half_bye_rounds.contains(&round) {
                    sim.score[i] += HALF_BYE_POINTS;
                    agg.bye_count[i] += 1;
                    continue;
                }
                if p.zero_rounds.contains(&round) {
                    agg.bye_count[i] += 1;
                    continue;
                }
                avail.push(i);
            }

            // a published round 1 bye is not a board, and it must leave the
            // list before the odd-man check below
            if round == 1 {
                for &(i, pts) in cfg.fixed_byes.iter() {
                    if let Some(pos) = avail.iter().position(|&x| x == i) {
                        sim.score[i] += pts;
                        sim.had_bye[i] = 1;
                        agg.bye_count[i] += 1;
                        sim.round_res[i * ROUNDS] = pts;
                        avail.remove(pos);
                    }
                }
            }

            if avail.len() % 2 == 1 {
                let mut pool: Vec<usize> = avail
                    .iter()
                    .copied()
                    .filter(|&i| sim.had_bye[i] == 0 && !cfg.players[i].unrated && cfg.players[i].half_byes == 0)
                    .collect();
                if pool.is_empty() {
                    pool = avail.iter().copied().filter(|&i| sim.had_bye[i] == 0).collect();
                }
                pool.sort_by(|&a, &b| {
                    sim.score[a]
                        .partial_cmp(&sim.score[b])
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then(sim.pno[b].cmp(&sim.pno[a]))
                });
                let b = if let Some(&b) = pool.first() {
                    b
                } else {
                    avail[avail.len() - 1]
                };
                sim.score[b] += BYE_POINTS;
                sim.had_bye[b] = 1;
                agg.bye_count[b] += 1;
                sim.round_res[b * ROUNDS + round - 1] = BYE_POINTS;
                let pos = avail.iter().position(|&x| x == b).unwrap();
                avail.remove(pos);
            }

            if round == 1 && cfg.accelerated && cfg.fixed_r1.is_empty() {
                // Accelerated round 1: pair inside each half of the field.
                avail.sort_by_key(|&i| sim.pno[i]);
                let half = avail.len() / 2;
                let start_color = if sim.rng.next_f() < 0.5 { 0 } else { 1 };
                for seg in [avail[..half].to_vec(), avail[half..].to_vec()] {
                    if seg.len() < 2 {
                        continue;
                    }
                    let h = seg.len() / 2;
                    let ups: Vec<usize> = seg[..h].to_vec();
                    let mut lows: Vec<usize> = seg[h..].to_vec();
                    for b in 0..h {
                        if !sim.mates(ups[b], lows[b]) {
                            continue;
                        }
                        let mut best: isize = -1;
                        let mut d = 1;
                        while d < h && best < 0 {
                            for b2 in [b + d, b.wrapping_sub(d)] {
                                if b2 >= h {
                                    continue;
                                }
                                if !sim.mates(ups[b], lows[b2]) && !sim.mates(ups[b2], lows[b]) {
                                    best = b2 as isize;
                                    break;
                                }
                            }
                            d += 1;
                        }
                        if best >= 0 {
                            lows.swap(b, best as usize);
                            sim.stats.team_swaps += 1;
                        }
                    }
                    for b in 0..h {
                        let forced = if (b + start_color) % 2 == 0 { Some(ups[b]) } else { Some(lows[b]) };
                        sim.play(ups[b], lows[b], forced, detail, &mut agg);
                    }
                }
            } else if round == 1 && !cfg.fixed_r1.is_empty() {
                // The organizers have already paired round 1. Play exactly those
                // boards, with the printed colors, so the output answers "what
                // happens from this board" and not "what if they re-paired".
                let mut mask = vec![false; n];
                for &i in avail.iter() {
                    mask[i] = true;
                }
                let mut used = vec![false; n];
                for &(w, b, white) in cfg.fixed_r1.iter() {
                    if used[w] || used[b] || !mask[w] || !mask[b] {
                        continue;
                    }
                    sim.play(w, b, Some(white), detail, &mut agg);
                    used[w] = true;
                    used[b] = true;
                }
                // anyone the published list does not pair (a late entry) is
                // paired the normal 28J way
                let mut rest: Vec<usize> = avail.iter().copied().filter(|&i| !used[i]).collect();
                rest.sort_by_key(|&i| sim.pno[i]);
                let half = rest.len() / 2;
                for b in 0..half {
                    sim.play(rest[b], rest[half + b], None, detail, &mut agg);
                }
            } else if round == 1 {
                avail.sort_by_key(|&i| sim.pno[i]);
                let half = avail.len() / 2;
                let start_color = if sim.rng.next_f() < 0.5 { 0 } else { 1 };
                let ups: Vec<usize> = avail[..half].to_vec();
                let mut lows: Vec<usize> = avail[half..].to_vec();
                for b in 0..half {
                    if !sim.mates(ups[b], lows[b]) {
                        continue;
                    }
                    let mut best: isize = -1;
                    let mut d = 1;
                    while d < half && best < 0 {
                        for b2 in [b + d, b.wrapping_sub(d)] {
                            if b2 >= half {
                                continue;
                            }
                            if !sim.mates(ups[b], lows[b2]) && !sim.mates(ups[b2], lows[b]) {
                                best = b2 as isize;
                                break;
                            }
                        }
                        d += 1;
                    }
                    if best >= 0 {
                        lows.swap(b, best as usize);
                        sim.stats.team_swaps += 1;
                    }
                }
                for b in 0..half {
                    let forced = if (b + start_color) % 2 == 0 { Some(ups[b]) } else { Some(lows[b]) };
                    sim.play(ups[b], lows[b], forced, detail, &mut agg);
                }
            } else {
                let mark_group = std::time::Instant::now();
                // score groups, high score first, then pairing number. Integer
                // keys keep the sort cheap.
                let stride = n as i64 + 1;
                // accelerated round 2: the top half and the bottom half of the
                // field stay apart while they sort out their own leaders
                let accel2 = cfg.accelerated && round == 2;
                let cut = (n / 2) as i32;
                let mut list: Vec<usize> = avail.clone();
                list.sort_unstable_by_key(|&i| {
                    let half = if accel2 && sim.pno[i] >= cut { 1 } else { 0 };
                    half * stride * stride
                        - ((sim.score[i] * 2.0) as i64) * stride + sim.pno[i] as i64
                });

                t_group += mark_group.elapsed().as_nanos() as u64;
                let mut pending: Vec<usize> = Vec::new();
                let mut snapshot: Vec<usize> = Vec::new();
                let mut members: Vec<usize> = Vec::with_capacity(n);
                let mut pairs: Vec<(usize, usize)> = Vec::with_capacity(n / 2);
                let mut gi = 0;
                while gi < list.len() {
                    let k = (sim.score[list[gi]] * 2.0).round() as i32;
                    let mut gj = gi + 1;
                    let half_gi = if accel2 && sim.pno[list[gi]] >= cut { 1 } else { 0 };
                    while gj < list.len()
                        && (if accel2 && sim.pno[list[gj]] >= cut { 1 } else { 0 }) == half_gi
                        && (sim.score[list[gj]] * 2.0).round() as i32 == k
                    {
                        gj += 1;
                    }
                    members.clear();
                    members.extend_from_slice(&list[gi..gj]);
                    gi = gj;

                    snapshot.clear();
                    snapshot.extend_from_slice(&pending);
                    for &p in snapshot.iter() {
                        let q = members
                            .iter()
                            .copied()
                            .find(|&m| !sim.was_played(p, m) && !sim.mates(p, m))
                            .or_else(|| members.iter().copied().find(|&m| !sim.was_played(p, m)));
                        if let Some(q) = q {
                            sim.play(p, q, None, detail, &mut agg);
                            members.retain(|&m| m != q);
                            pending.retain(|&x| x != p);
                        }
                    }

                    let mark_match = std::time::Instant::now();
                    pairs.clear();
                    while members.len() > 1 {
                        if members.len() % 2 == 1 {
                            drop_lowest(&mut members, &mut pending, cfg);
                            continue;
                        }
                        let m = sim
                            .half_matching(&members, true, &mut m_used, &mut m_pairs)
                            .or_else(|| sim.half_matching(&members, false, &mut m_used, &mut m_pairs))
                            .or_else(|| sim.full_matching(&members, true))
                            .or_else(|| sim.full_matching(&members, false));
                        if let Some(m) = m {
                            pairs = m;
                            sim.color_swaps(&mut pairs);
                            break;
                        }
                        drop_lowest(&mut members, &mut pending, cfg);
                    }
                    if members.len() == 1 {
                        drop_lowest(&mut members, &mut pending, cfg);
                    }
                    t_match += mark_match.elapsed().as_nanos() as u64;
                    let mark_play = std::time::Instant::now();
                    for &(a, b) in pairs.iter() {
                        sim.play(a, b, None, detail, &mut agg);
                    }
                    t_play += mark_play.elapsed().as_nanos() as u64;
                }
                if pending.len() > 1 {
                    let pairs = sim.pair_group(&pending, &mut m_used, &mut m_pairs);
                    for (a, b) in pairs {
                        sim.play(a, b, None, detail, &mut agg);
                    }
                }
            }

            for i in 0..n {
                cumul[i] += sim.score[i];
            }
        }

        t_pair += mark_rounds.elapsed().as_nanos() as u64;
        if profile {
            T_GROUP.fetch_add(t_group, Ordering::Relaxed);
            T_MATCH.fetch_add(t_match, Ordering::Relaxed);
            T_PLAY.fetch_add(t_play, Ordering::Relaxed);
        }
        let mark_sort = std::time::Instant::now();
        // standings on score, then pairing number
        let stride = n as i64 + 1;
        let mut sorder: Vec<usize> = (0..n).collect();
        sorder.sort_unstable_by_key(|&i| {
            -((sim.score[i] * 2.0) as i64) * stride + sim.pno[i] as i64
        });
        let mut pos = 0;
        while pos < n {
            let mut end = pos;
            let s = sim.score[sorder[pos]];
            while end + 1 < n && sim.score[sorder[end + 1]] == s {
                end += 1;
            }
            let k = (end - pos + 1) as f64;
            for j in pos..=end {
                let i = sorder[j];
                agg.place_sum[i] += pos as f64 + 1.0 + (k - 1.0) / 2.0;
                if pos == 0 {
                    agg.first_share[i] += 1.0 / k;
                }
                if pos < 3 {
                    agg.top3_share[i] += (k.min(3.0 - pos as f64)) / k;
                }
            }
            pos = end + 1;
        }

        for i in 0..n {
            let pts = sim.score[i];
            agg.score_sum[i] += pts;
            agg.score_hist[i * r2 + (pts * 2.0).round() as usize] += 1;
            if detail {
                agg.detail_hist[i * r2 + (pts * 2.0).round() as usize] += 1;
            }
            if detail && sidx < cfg.detail_sims {
                if let Some(m) = agg.scores_matrix.as_mut() {
                    m[sidx * n + i] = (pts * 2.0).round() as u8;
                }
            }
        }

        if detail && sidx < cfg.detail_sims {
            if let Some(rm) = agg.round_matrix.as_mut() {
                for i in 0..n {
                    let mut v: u16 = 0;
                    for r in 0..ROUNDS {
                        let res = sim.round_res[i * ROUNDS + r];
                        let code: u16 = if res < 0.0 {
                            0
                        } else if res == 0.0 {
                            1
                        } else if res == 0.5 {
                            2
                        } else {
                            3
                        };
                        v |= code << (2 * r);
                    }
                    rm[sidx * n + i] = v;
                }
            }
        }

        // tiebreak values: Modified Median, Solkoff, cumulative
        for i in 0..n {
            let mut list = [0.0f64; ROUNDS];
            let mut len = 0;
            solk[i] = 0.0;
            for r in 0..ROUNDS {
                let o = sim.round_opp[i * ROUNDS + r];
                if o < 0 {
                    continue;
                }
                let s = sim.score[o as usize];
                list[len] = s;
                len += 1;
                solk[i] += s;
            }
            let list = &mut list[..len];
            list.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mut sum: f64 = list.iter().sum();
            if len >= 2 {
                sum -= list[0];
                if sim.score[i] >= ROUNDS as f64 / 2.0 && len >= 3 {
                    sum -= list[len - 1];
                }
            }
            mm[i] = sum;
        }

        for i in 0..n {
            rand[i] = sim.rng.next_f();
        }
        // every value here is a multiple of half a point, so the four keys fit
        // in one integer
        for i in 0..n {
            let k = ((sim.score[i] * 2.0) as i64 * 128 + (mm[i] * 2.0) as i64) * 128;
            keys[i] = (k + (solk[i] * 2.0) as i64) * 128 + (cumul[i] * 2.0) as i64;
        }
        let mut prize_order: Vec<usize> = (0..n).collect();
        prize_order.sort_unstable_by(|&a, &b| {
            keys[b]
                .cmp(&keys[a])
                .then(rand[a].partial_cmp(&rand[b]).unwrap_or(std::cmp::Ordering::Equal))
        });
        // head-to-head: if exactly two players are still equal, the game counts
        let mut k = 0;
        while k < n {
            let mut e = k;
            while e + 1 < n
                && sim.score[prize_order[e + 1]] == sim.score[prize_order[k]]
                && mm[prize_order[e + 1]] == mm[prize_order[k]]
                && solk[prize_order[e + 1]] == solk[prize_order[k]]
                && cumul[prize_order[e + 1]] == cumul[prize_order[k]]
            {
                e += 1;
            }
            if e == k + 1 {
                let a = prize_order[k];
                let b = prize_order[e];
                for r in 0..ROUNDS {
                    if sim.round_opp[a * ROUNDS + r] == b as i32 {
                        let ra = sim.round_res[a * ROUNDS + r];
                        if ra < 0.5 {
                            prize_order[k] = b;
                            prize_order[e] = a;
                        }
                        break;
                    }
                }
            }
            k = e + 1;
        }
        for (pos, &i) in prize_order.iter().enumerate() {
            place_of[i] = pos as i32 + 1;
        }

        // medals: top places, all players tied for the last place included
        let cut_score = sim.score[prize_order[cfg.medal_places - 1]];
        for i in 0..n {
            if sim.score[i] >= cut_score {
                agg.medal_count[i] += 1;
                if detail {
                    agg.score_medal[i * r2 + (sim.score[i] * 2.0).round() as usize] += 1;
                }
            }
        }

        // class medals: top three in each class, on tiebreak
        for c in 0..cfg.class_names.len() {
            let mut taken = 0;
            let mut third: Option<f64> = None;
            let mut fourth: Option<f64> = None;
            for &i in prize_order.iter() {
                if cfg.class_of[i] != c as i8 {
                    continue;
                }
                if taken < 3 {
                    agg.class_medal_count[i] += 1;
                    if taken == 0 {
                        agg.class_win_count[i] += 1;
                    }
                    if taken == 2 {
                        third = Some(sim.score[i]);
                    }
                    if detail {
                        agg.score_class[i * r2 + (sim.score[i] * 2.0).round() as usize] += 1;
                    }
                } else if taken == 3 {
                    fourth = Some(sim.score[i]);
                }
                taken += 1;
                if taken >= 4 {
                    break;
                }
            }
            if taken > 3 && third == fourth {
                agg.class_tiebreak += 1;
            }
        }

        t_sort += mark_sort.elapsed().as_nanos() as u64;
        let mark_team = std::time::Instant::now();
        // team prizes: best three scores, then the team tiebreaks
        struct Standing {
            idx: usize,
            total: f64,
            tb: f64,
            tb2: f64,
            r: f64,
            best: [usize; 3],
            nb: usize,
        }
        let mut standings: Vec<Standing> = Vec::with_capacity(cfg.teams.len());
        for (ti, t) in cfg.teams.iter().enumerate() {
            let mut rows: Vec<(f64, f64, f64, i32, usize)> = t
                .idxs
                .iter()
                .map(|&i| (sim.score[i], mm[i], solk[i], place_of[i], i))
                .collect();
            rows.sort_by(|a, b| {
                b.0.partial_cmp(&a.0)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.3.cmp(&b.3))
            });
            let take = rows.len().min(3);
            let mut best = [0usize; 3];
            let mut total = 0.0;
            let mut tb = 0.0;
            let mut tb2 = 0.0;
            for q in 0..take {
                let (s, m, so, _pl, i) = rows[q];
                best[q] = i;
                total += s;
                tb += m;
                tb2 += so;
            }
            standings.push(Standing {
                idx: ti,
                total,
                tb,
                tb2,
                r: sim.rng.next_f(),
                best,
                nb: take,
            });
        }
        standings.sort_by(|a, b| {
            b.total
                .partial_cmp(&a.total)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(b.tb.partial_cmp(&a.tb).unwrap_or(std::cmp::Ordering::Equal))
                .then(b.tb2.partial_cmp(&a.tb2).unwrap_or(std::cmp::Ordering::Equal))
                .then(a.r.partial_cmp(&b.r).unwrap_or(std::cmp::Ordering::Equal))
        });
        let tt = cfg.team_trophies;
        if standings.len() > tt && standings[tt - 1].total == standings[tt].total {
            agg.team_tiebreak += 1;
        }
        let cut_total = if standings.len() >= tt { standings[tt - 1].total } else { -1.0 };

        for (rank, s) in standings.iter().enumerate() {
            let agg_t = &mut agg.teams[s.idx];
            agg_t.sum += s.total;
            agg_t.rank_sum += rank as i64 + 1;
            if rank == 0 {
                agg_t.firsts += 1;
            }
            if rank < tt {
                agg_t.trophies += 1;
            }
            agg_t.dist[(s.total * 2.0).round() as usize] += 1;
            let idxs = &cfg.teams[s.idx].idxs;
            for q in 0..s.nb {
                let i = s.best[q];
                let at = idxs.iter().position(|&x| x == i).unwrap();
                agg_t.in_top3[at] += 1;
            }
            for m in 0..idxs.len() {
                let i = idxs[m];
                vals.clear();
                vals.extend(idxs.iter().map(|&x| if x == i { 0.0 } else { sim.score[x] }));
                vals.sort_unstable_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
                let mut total = 0.0;
                for q in 0..vals.len().min(3) {
                    total += vals[q];
                }
                if total >= cut_total {
                    agg_t.what_if[m] += 1;
                }
            }
        }
        t_team += mark_team.elapsed().as_nanos() as u64;
    }
    if profile {
        T_PAIR.fetch_add(t_pair, Ordering::Relaxed);
        T_SORT.fetch_add(t_sort, Ordering::Relaxed);
        T_TEAM.fetch_add(t_team, Ordering::Relaxed);
        T_SETUP.fetch_add(t_setup, Ordering::Relaxed);
    }

    agg.stats = sim.stats.clone();
    agg
}

fn drop_lowest(members: &mut Vec<usize>, pending: &mut Vec<usize>, cfg: &Cfg) {
    let mut idx = members.len() - 1;
    while idx > 0 && cfg.players[members[idx]].unrated {
        idx -= 1;
    }
    let m = members.remove(idx);
    pending.push(m);
}

struct Model {
    agg: Agg,
    label: &'static str,
}

fn run_model(
    cfg: &Cfg,
    draw_base: f64,
    rating_scale: f64,
    detail: bool,
    threads: usize,
) -> Agg {
    let sims = cfg.sims;
    let mut threads = threads.max(1).min(sims.max(1));
    // the run-by-run detail comes from the first chunk only
    if detail && threads > 1 && sims / threads < cfg.detail_sims {
        threads = 1;
    }
    if threads == 1 {
        return run_range(cfg, draw_base, rating_scale, detail, cfg.live, 0, sims);
    }
    let chunk = (sims + threads - 1) / threads;
    let mut parts: Vec<Agg> = Vec::new();
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for t in 0..threads {
            let start = t * chunk;
            let end = ((t + 1) * chunk).min(sims);
            if start >= end {
                continue;
            }
            let detail_here = detail && start == 0;
            handles.push(scope.spawn(move || {
                run_range(cfg, draw_base, rating_scale, detail_here, cfg.live, start, end)
            }));
        }
        for h in handles {
            parts.push(h.join().unwrap());
        }
    });
    let mut it = parts.into_iter();
    let mut out = it.next().unwrap();
    for p in it {
        out.merge(p);
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |k: &str, d: &str| -> String {
        let key = format!("--{}", k);
        for i in 0..args.len() {
            if args[i] == key && i + 1 < args.len() {
                return args[i + 1].clone();
            }
        }
        d.to_string()
    };
    let mut cfg = load();
    let n = cfg.n;
    let r2 = 2 * ROUNDS + 1;
    let out_path = arg("out", "data.json");
    let threads: usize = arg("threads", &std::thread::available_parallelism().map(|v| v.get()).unwrap_or(1).to_string())
        .parse()
        .unwrap_or(1);
    // the detail sample is the first chunk of runs; keep the counts inside it
    if threads > 1 {
        let chunk = (cfg.sims + threads - 1) / threads;
        cfg.detail_runs = cfg.detail_runs.min(chunk);
        cfg.detail_sims = cfg.detail_sims.min(chunk);
    }

    println!(
        "{}: {} players, rated {}, unrated {}, teams {}",
        cfg.section,
        n,
        cfg.rated,
        n - cfg.rated,
        cfg.teams.len()
    );
    println!("unrated fit: rating = {:.0} + {:.0} * projPts", cfg.intercept, cfg.slope);
    println!(
        "{} runs (detail {} for the tables, {} for the matrices), {} thread{}",
        cfg.sims,
        cfg.detail_runs,
        cfg.detail_sims,
        threads,
        if threads == 1 { "" } else { "s" }
    );

    let t0 = std::time::Instant::now();
    let base = run_model(&cfg, DRAW_BASE, 1.0, true, threads);
    let alts: Vec<Model> = vec![
        Model { label: "draw 10%", agg: run_model(&cfg, 0.10, 1.0, false, threads) },
        Model { label: "draw 22%", agg: run_model(&cfg, 0.22, 1.0, false, threads) },
        Model {
            label: "ratings pulled together",
            agg: run_model(&cfg, DRAW_BASE, 0.7, false, threads),
        },
    ];
    let elapsed = t0.elapsed().as_secs_f64();
    let sims = cfg.sims as f64;
    if std::env::var("SIM_PROFILE").is_ok() {
        let g = |v: &AtomicU64| v.load(Ordering::Relaxed) as f64 / 1e9;
        let (p, s, tm, su) = (g(&T_PAIR), g(&T_SORT), g(&T_TEAM), g(&T_SETUP));
        println!(
            "profile (seconds of CPU): rounds {:.2}, standings/tiebreaks {:.2}, team {:.2}, setup {:.2}",
            p, s, tm, su
        );
        println!(
            "  rounds: sort/group {:.2}, match+swaps {:.2}, play {:.2}",
            g(&T_GROUP),
            g(&T_MATCH),
            g(&T_PLAY)
        );
    }

    // per player opponent lists
    let nn = n * n;
    let detail = base.meet.is_some();
    // every opponent table count comes from the detail runs, not from all runs
    let detail_f = if detail { cfg.detail_runs as f64 } else { 1.0 };
    let meet = base.meet.as_ref();
    let pair_pts = base.pair_pts.as_ref();
    let pair_round = base.pair_round.as_ref();
    let pair_round_white = base.pair_round_white.as_ref();
    let mut opp_stats: Vec<Vec<(usize, i32, f64, usize)>> = vec![Vec::new(); n];
    if detail {
        let meet = meet.unwrap();
        let pair_pts = pair_pts.unwrap();
        let pair_round = pair_round.unwrap();
        for a in 0..n {
            for b in (a + 1)..n {
                let key = a * n + b;
                let count = meet[key];
                if count < 2 {
                    continue;
                }
                let pts = pair_pts[key];
                let mut best_round = 0;
                let mut best_count = -1;
                for r in 0..ROUNDS {
                    let c = pair_round[r * nn + key];
                    if c > best_count {
                        best_count = c;
                        best_round = r + 1;
                    }
                }
                opp_stats[a].push((b, count, pts / count as f64, best_round));
                opp_stats[b].push((a, count, 1.0 - pts / count as f64, best_round));
            }
        }
    }

    let mut out = String::with_capacity(6_000_000);
    out.push_str("{\"meta\":{");
    out.push_str("\"section\":");
    json_str(&mut out, &cfg.section);
    out.push_str(&format!(",\"rounds\":{},\"sims\":{}", ROUNDS, cfg.sims));
    out.push_str(&format!(",\"detailSims\":{}", if detail { cfg.detail_sims } else { 0 }));
    out.push_str(&format!(",\"detailRuns\":{}", if detail { cfg.detail_runs } else { 0 }));
    out.push_str(&format!(",\"round1Fixed\":{}", cfg.fixed_r1.len()));
    out.push_str(&format!(",\"players\":{},\"seed\":{}", n, cfg.seed));
    out.push_str(",\"pairing\":\"USCF 7th edition, chapter 2 (28J, 28N, 29C1, 29D1, 29E)\"");
    out.push_str(",\"tiebreaks\":\"Modified Median, Solkoff, cumulative, head-to-head, then random\"");
    out.push_str(&format!(
        ",\"teammatePairs\":{},\"teamSwaps\":{}",
        base.stats.teammate_pairs, base.stats.team_swaps
    ));
    out.push_str(&format!(",\"byePoints\":{},\"halfByePoints\":{}", num(BYE_POINTS, 1), num(HALF_BYE_POINTS, 1)));
    out.push_str(&format!(",\"drawBase\":{},\"drawDecay\":{}", num(DRAW_BASE, 2), num(DRAW_DECAY, 0)));
    out.push_str(",\"drawRange\":[");
    for (i, a) in alts.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json_str(&mut out, a.label);
    }
    out.push(']');
    out.push_str(&format!(
        ",\"variance\":{{\"gameSd\":{},\"formSd\":{{\"under800\":{},\"mid\":{},\"high\":{},\"unrated\":{}}},\"weekShockP\":{},\"weekShockZ\":{},\"trendWeight\":{}}}",
        num(GAME_SD, 0),
        num(form_sd_for(1000.0, false), 0),
        num(form_sd_for(1000.0, false), 0),
        num(form_sd_for(1400.0, false), 0),
        num(FORM_SD_UNRATED, 0),
        num(WEEK_SHOCK_P, 2),
        num(WEEK_SHOCK_Z, 1),
        num(TREND_WEIGHT, 2)
    ));
    out.push_str(&format!(
        ",\"fit\":{{\"intercept\":{},\"slope\":{}}}",
        num((cfg.intercept * 10.0).round() / 10.0, 1),
        num((cfg.slope * 10.0).round() / 10.0, 1)
    ));
    out.push_str(&format!(
        ",\"teams\":{},\"live\":{}",
        cfg.team_of.iter().filter(|&&t| t != usize::MAX).count(),
        if detail && cfg.live { "true" } else { "false" }
    ));
    out.push_str(",\"generated\":\"");
    out.push_str(&now_iso());
    out.push('"');
    out.push_str(&format!(",\"scoreBuckets\":{}", r2));
    out.push_str(&format!(
        ",\"classTiebreak\":{},\"teamTiebreak\":{}",
        num(base.class_tiebreak as f64 / (sims * cfg.class_names.len() as f64), 3),
        num(base.team_tiebreak as f64 / sims, 3)
    ));
    out.push_str("},\"prizes\":{");
    out.push_str(&format!(
        "\"medalPlaces\":{},\"teamTrophies\":{},\"classes\":[",
        cfg.medal_places, cfg.team_trophies
    ));
    for (i, c) in cfg.class_names.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json_str(&mut out, c);
    }
    out.push_str("]},\"players\":[");

    for i in 0..n {
        let p = &cfg.players[i];
        if i > 0 {
            out.push(',');
        }
        let dist: Vec<i64> = (0..r2).map(|k| base.score_hist[i * r2 + k]).collect();
        let mut mode_idx = 0;
        for k in 1..r2 {
            if dist[k] > dist[mode_idx] {
                mode_idx = k;
            }
        }
        let avg = base.score_sum[i] / sims;
        let mut var = 0.0;
        for (k, &c) in dist.iter().enumerate() {
            let d = c as f64 / sims;
            let x = k as f64 / 2.0 - avg;
            var += d * x * x;
        }
        let sd = var.sqrt();

        out.push_str(&format!("{{\"i\":{},\"name\":", i));
        json_str(&mut out, &p.name);
        out.push_str(",\"team\":");
        if cfg.team_of[i] == usize::MAX {
            out.push_str("null");
        } else {
            json_str(&mut out, &cfg.team_names[cfg.team_of[i]]);
        }
        out.push_str(&format!(
            ",\"rating\":{},\"estimated\":{},\"uscf\":",
            num(p.rating, 0),
            if p.unrated { "true" } else { "false" }
        ));
        json_str(&mut out, &p.uscf);
        out.push_str(&format!(",\"proj\":{},", num(p.proj, 1)));
        out.push_str(&format!("\"halfByes\":{},\"halfByeRounds\":[", p.half_byes));
        for (z, &r) in p.half_bye_rounds.iter().enumerate() {
            if z > 0 {
                out.push(',');
            }
            out.push_str(&r.to_string());
        }
        out.push_str(&format!("],\"zeroRounds\":["));
        for (z, &r) in p.zero_rounds.iter().enumerate() {
            if z > 0 {
                out.push(',');
            }
            out.push_str(&r.to_string());
        }
        out.push_str(&format!(
            "],\"avg\":{},\"sd\":{},\"mode\":{},\"dist\":[",
            num(avg, 3),
            num(sd, 2),
            num(mode_idx as f64 / 2.0, 1)
        ));
        for (k, &c) in dist.iter().enumerate() {
            if k > 0 {
                out.push(',');
            }
            out.push_str(&c.to_string());
        }
        out.push_str(&format!(
            "],\"avgPlace\":{},\"pFirst\":{},\"pTop3\":{},\"avgByes\":{},\"lastYear\":",
            num(base.place_sum[i] / sims, 2),
            num(base.first_share[i] / sims, 4),
            num(base.top3_share[i] / sims, 4),
            num(base.bye_count[i] as f64 / sims, 2)
        ));
        match &cfg.prior[i] {
            None => out.push_str("null"),
            Some(ly) => {
                out.push_str("{\"section\":");
                json_str(&mut out, &ly.section);
                out.push_str(",\"rating\":");
                match ly.rating {
                    Some(r) => out.push_str(&num(r, 0)),
                    None => out.push_str("null"),
                }
                out.push_str(",\"pts\":");
                out.push_str(&num(ly.pts, 1));
                out.push_str(",\"place\":");
                match ly.place {
                    Some(pl) => out.push_str(&num(pl, 0)),
                    None => out.push_str("null"),
                }
                out.push('}');
            }
        }
        out.push_str(&format!(
            ",\"pClass\":{},\"pClassWin\":{},\"pMedal\":{},\"class\":",
            num(base.class_medal_count[i] as f64 / sims, 4),
            num(base.class_win_count[i] as f64 / sims, 4),
            num(base.medal_count[i] as f64 / sims, 4)
        ));
        if cfg.class_of[i] >= 0 {
            json_str(&mut out, &cfg.class_names[cfg.class_of[i] as usize]);
        } else {
            out.push_str("null");
        }

        // chance of a medal at each final score
        out.push_str(",\"need\":[");
        for k in 0..r2 {
            if k > 0 {
                out.push(',');
            }
            let all = base.detail_hist[i * r2 + k];
            if all > 0 {
                out.push_str(&num(base.score_medal[i * r2 + k] as f64 / all as f64, 4));
            } else {
                out.push_str("null");
            }
        }
        out.push_str("],\"needClass\":[");
        for k in 0..r2 {
            if k > 0 {
                out.push(',');
            }
            let all = base.detail_hist[i * r2 + k];
            if all > 0 {
                out.push_str(&num(base.score_class[i * r2 + k] as f64 / all as f64, 4));
            } else {
                out.push_str("null");
            }
        }
        out.push_str("],\"alt\":[");
        for (a, m) in alts.iter().enumerate() {
            if a > 0 {
                out.push(',');
            }
            out.push_str(&num(m.agg.score_sum[i] / sims, 3));
        }
        out.push_str("],\"altP\":[");
        for (a, m) in alts.iter().enumerate() {
            if a > 0 {
                out.push(',');
            }
            out.push_str(&num(m.agg.medal_count[i] as f64 / sims, 4));
        }
        out.push(']');

        // most likely opponents
        let mut opps: Vec<(usize, i32, f64, usize)> = opp_stats[i].clone();
        opps.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        out.push_str(",\"opps\":[");
        for (k, o) in opps.iter().take(TOP_OPPONENTS).enumerate() {
            if k > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                "{{\"i\":{},\"p\":{},\"e\":{},\"r\":{}}}",
                o.0,
                num(o.1 as f64 / detail_f, 4),
                num(o.2, 4),
                o.3
            ));
        }
        out.push(']');

        // most likely opponent in each round
        out.push_str(",\"rounds\":[");
        for r in 0..ROUNDS {
            if r > 0 {
                out.push(',');
            }
            out.push('[');
            let mut list: Vec<(usize, i32, f64, f64)> = Vec::new();
            for o in opp_stats[i].iter() {
                let key = if i < o.0 { i * n + o.0 } else { o.0 * n + i };
                let count = pair_round.unwrap()[r * nn + key];
                if count == 0 {
                    continue;
                }
                let white_low = pair_round_white.unwrap()[r * nn + key];
                let white_me = if i < o.0 { white_low } else { count - white_low };
                list.push((o.0, count, o.2, white_me as f64 / count as f64));
            }
            list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            for (k, o) in list.iter().take(TOP_PER_ROUND).enumerate() {
                if k > 0 {
                    out.push(',');
                }
                out.push_str(&format!(
                    "{{\"i\":{},\"p\":{},\"e\":{},\"c\":{}}}",
                    o.0,
                    num(o.1 as f64 / detail_f, 4),
                    num(o.2, 4),
                    num(o.3, 3)
                ));
            }
            out.push(']');
        }
        out.push_str("]}");
    }
    out.push_str("],\"teamPrizes\":[");

    let mut team_rows: Vec<usize> = (0..cfg.teams.len()).collect();
    team_rows.sort_by(|&a, &b| {
        (base.teams[b].sum / sims)
            .partial_cmp(&(base.teams[a].sum / sims))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for (k, &ti) in team_rows.iter().enumerate() {
        if k > 0 {
            out.push(',');
        }
        let t = &cfg.teams[ti];
        let a = &base.teams[ti];
        out.push_str("{\"name\":");
        json_str(&mut out, &t.name);
        out.push_str(&format!(
            ",\"n\":{},\"avg\":{},\"avgRank\":{},\"pFirst\":{},\"pTrophy\":{},\"dist\":[",
            t.idxs.len(),
            num(a.sum / sims, 3),
            num(a.rank_sum as f64 / sims, 2),
            num(a.firsts as f64 / sims, 4),
            num(a.trophies as f64 / sims, 4)
        ));
        for (q, &d) in a.dist.iter().enumerate() {
            if q > 0 {
                out.push(',');
            }
            out.push_str(&d.to_string());
        }
        out.push_str("],\"members\":[");
        for (m, &pi) in t.idxs.iter().enumerate() {
            if m > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                "{{\"i\":{},\"inTop3\":{},\"without\":{}}}",
                pi,
                num(a.in_top3[m] as f64 / sims, 4),
                num(a.what_if[m] as f64 / sims, 4)
            ));
        }
        out.push_str("],\"altAvg\":[");
        for (q, m) in alts.iter().enumerate() {
            if q > 0 {
                out.push(',');
            }
            out.push_str(&num(m.agg.teams[ti].sum / sims, 3));
        }
        out.push_str("],\"altTrophy\":[");
        for (q, m) in alts.iter().enumerate() {
            if q > 0 {
                out.push(',');
            }
            out.push_str(&num(m.agg.teams[ti].trophies as f64 / sims, 4));
        }
        out.push_str("]}");
    }
    out.push_str("],\"scoresB64\":");
    match base.scores_matrix.as_ref() {
        Some(m) => json_str(&mut out, &b64(m)),
        None => out.push_str("null"),
    }
    out.push_str(",\"roundsB64\":");
    match base.round_matrix.as_ref() {
        Some(m) => {
            let mut bytes = Vec::with_capacity(m.len() * 2);
            for v in m.iter() {
                bytes.push((v & 0xff) as u8);
                bytes.push((v >> 8) as u8);
            }
            json_str(&mut out, &b64(&bytes));
        }
        None => out.push_str("null"),
    }
    out.push('}');

    fs::write(&out_path, out).unwrap_or_else(|e| panic!("cannot write {}: {}", out_path, e));

    // console report
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        (base.score_sum[b] / sims)
            .partial_cmp(&(base.score_sum[a] / sims))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    println!("top expected scores:");
    for &i in order.iter().take(5) {
        println!(
            "  {:.2}  {} ({})  P1st {:.1}%",
            base.score_sum[i] / sims,
            cfg.players[i].name,
            cfg.players[i].rating.round(),
            base.first_share[i] / sims * 100.0
        );
    }
    let score_total: f64 = base.score_sum.iter().map(|s| s / sims).sum();
    println!(
        "score check: sum of expected points {:.1} ({} plus byes)",
        score_total,
        n * ROUNDS / 2
    );
    let mut sd_sum = 0.0;
    let mut peak_sum = 0.0;
    let mut sevens = 0;
    let mut lows = 0;
    for i in 0..n {
        let avg = base.score_sum[i] / sims;
        let mut var = 0.0;
        let mut peak = 0.0f64;
        for k in 0..r2 {
            let d = base.score_hist[i * r2 + k] as f64 / sims;
            var += d * (k as f64 / 2.0 - avg) * (k as f64 / 2.0 - avg);
            peak = peak.max(d);
        }
        sd_sum += var.sqrt();
        peak_sum += peak;
        if base.score_hist[i * r2 + r2 - 1] as f64 / sims > 0.001 {
            sevens += 1;
        }
        if (base.score_hist[i * r2] + base.score_hist[i * r2 + 1]) as f64 / sims > 0.001 {
            lows += 1;
        }
    }
    println!(
        "spread: mean score sd {:.2} points, mean peak chance {:.1}%, players who can reach 7.0: {}, who can finish at 0.5 or less: {}",
        sd_sum / n as f64,
        peak_sum / n as f64 * 100.0,
        sevens,
        lows
    );
    let medal_sum: f64 = base.medal_count.iter().map(|&c| c as f64 / sims).sum();
    let class_sum: f64 = base.class_medal_count.iter().map(|&c| c as f64 / sims).sum();
    let trophy_sum: f64 = base.teams.iter().map(|t| t.trophies as f64 / sims).sum();
    println!(
        "prize checks: medal places {:.1} (about {}), class medals {:.1} (12), team trophies {:.1} ({})",
        medal_sum, cfg.medal_places, class_sum, trophy_sum, cfg.team_trophies
    );
    println!(
        "tiebreak decided: class medals {:.1}% of class races, team trophies {:.1}% of events",
        base.class_tiebreak as f64 / (sims * 4.0) * 100.0,
        base.team_tiebreak as f64 / sims * 100.0
    );
    println!(
        "pairing: repeats {}, teammate pairs {}, three colors in a row {}",
        base.stats.forced_repeats, base.stats.teammate_pairs, base.stats.color_triples
    );
    let pair_count: usize = opp_stats.iter().map(|l| l.len()).sum::<usize>() / 2;
    println!("opponent pairs stored: {}, run time {:.1} s", pair_count, elapsed);
    println!(
        "data.json: {:.2} MB ({})",
        fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) as f64 / 1024.0 / 1024.0,
        out_path
    );
}

fn now_iso() -> String {
    // seconds since the epoch, formatted as an ISO 8601 UTC timestamp
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil date from days since 1970-01-01
    let z = days as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as i64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.000Z",
        y, m, d, h, mi, s
    )
}
