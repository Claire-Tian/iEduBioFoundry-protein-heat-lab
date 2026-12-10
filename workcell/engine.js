/* foundry_sim engine, JavaScript port of ../foundry_sim/*.py (same rules, same numbers).
 * test_sim.py runs this file under node and checks it against the Python core, so if you
 * change a rule here, change it in Python too (or the parity test fails).
 * Works in the browser (window.FoundrySim) and in node (require('./engine.js')).
 */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------- labware.py
  const ROWS = "ABCDEFGH";
  const COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const WELL_MAX_UL = 300, TIP_MAX_UL = 200, FILM_UL = 2;
  const STOCKS = ["red", "yellow", "blue", "fluorescein", "water", "media"];
  const INOCULUM_UL = 0.01, DOUBLING_MIN = 30, CAPACITY = 0.02;
  const DEFAULT_VOLUME_UL = 50; // ALMA's fallback for a worklist line with no volume
  const ARM_PHASES = ["travel", "reach", "grip", "lift", "carry", "lower", "release", "retract"]; // from ibf3d

  const allWells = () => ROWS.split("").flatMap(r => COLS.map(c => r + c));
  const tipOrder = () => COLS.flatMap(c => ROWS.split("").map(r => r + c));

  function parseWell(name) {
    name = String(name).trim().toUpperCase();
    const ok = name.length >= 2 && ROWS.includes(name[0]) && /^\d+$/.test(name.slice(1));
    if (!ok) throw new Error(`no well named '${name}'`);
    const col = parseInt(name.slice(1), 10);
    if (col < 1 || col > 12) throw new Error(`no well named '${name}' (columns are 1 to 12)`);
    return [ROWS.indexOf(name[0]), col - 1];
  }
  const total = l => Object.values(l).reduce((a, b) => a + b, 0);
  function add(a, b) {
    const out = Object.assign({}, a);
    for (const k in b) out[k] = (out[k] || 0) + b[k];
    for (const k in out) if (out[k] <= 1e-9) delete out[k];
    return out;
  }
  function take(l, vol) {
    const have = total(l);
    if (have <= 0 || vol <= 0) return [{}, Object.assign({}, l)];
    const f = Math.min(1, vol / have), portion = {}, rest = {};
    for (const k in l) { portion[k] = l[k] * f; if (l[k] - portion[k] > 1e-9) rest[k] = l[k] - portion[k]; }
    return [portion, rest];
  }
  const fmt = v => String(Math.round(v * 100) / 100);
  function describe(l) {
    const e = Object.entries(l).sort((a, b) => b[1] - a[1]);
    return e.length ? e.map(([k, v]) => `${fmt(v)} uL ${k}`).join(" + ") : "empty";
  }
  function newDeck() {
    const plate = {}; allWells().forEach(w => plate[w] = {});
    const reservoir = {}; STOCKS.forEach(s => reservoir[s] = 20000);
    return { plate, plate_at: "deck", sealed: false, tips_dropped: 0, tips_used: [], tip: null, reservoir, readings: [] };
  }

  // ---------------------------------------------------------------- protocol.py
  const VOL = "(?<vol>\\d+(?:\\.\\d+)?)\\s*(?:ul|µl)";
  const PATTERNS = [
    ["pick_up_tip", new RegExp("^pick up (?:a )?tip(?: at (?<tip>[a-h]\\d{1,2}))?$")],
    ["drop_tip", new RegExp("^drop (?:the )?tip$")],
    ["aspirate", new RegExp(`^aspirate(?: ${VOL})? from (?<src>[a-z]+\\d*)$`)],
    ["dispense", new RegExp(`^dispense(?: ${VOL})? into (?<dst>[a-z0-9 ,\\-]+)$`)],
    ["move_plate", new RegExp("^move (?:the )?plate to (?:the )?(?<station>reader|deck|sealer|peeler|thermocycler|picker)$")],
    ["seal_plate", new RegExp("^seal (?:the )?plate$")],
    ["pick_colonies", new RegExp("^pick (?:one )?colon(?:y|ies) into (?<dst>[a-z0-9 ,\\-]+)$")],
    ["peel_plate", new RegExp("^peel (?:the )?plate$")],
    ["incubate", new RegExp("^incubate (?:the )?plate at (?<temp>\\d+(?:\\.\\d+)?) ?c for (?<mins>\\d+(?:\\.\\d+)?) ?min$")],
    ["read_plate", new RegExp("^read (?:the )?plate (?<mode>absorbance|fluorescence)$")],
  ];
  function expandWells(text) {
    const out = [];
    for (const tok of text.trim().toUpperCase().split(/[ ,]+/)) {
      if (!tok || tok === "AND") continue;
      const m = /^([A-Z])(\d+)-([A-Z])(\d+)$/.exec(tok);
      if (!m) { out.push(tok); continue; }
      const r1 = m[1], c1 = +m[2], r2 = m[3], c2 = +m[4];
      if (r1 === r2) { const s = c2 >= c1 ? 1 : -1; for (let c = c1; c !== c2 + s; c += s) out.push(r1 + c); }
      else if (c1 === c2) { const a = r1.charCodeAt(0), b = r2.charCodeAt(0), s = b >= a ? 1 : -1;
        for (let r = a; r !== b + s; r += s) out.push(String.fromCharCode(r) + c1); }
      else out.push(tok);
    }
    return out;
  }
  function parseLine(lineNo, raw) {
    const text = raw.split("#")[0].trim();
    if (!text) return null;
    const low = text.toLowerCase().replace(/\s+/g, " ");
    for (const [action, pat] of PATTERNS) {
      const m = pat.exec(low);
      if (!m) continue;
      const g = m.groups || {}, step = { line: lineNo, text, action };
      if ("vol" in g) step.volume = g.vol ? parseFloat(g.vol) : null;
      if (g.src) step.source = g.src;
      if (g.dst) step.wells = expandWells(g.dst);
      if (g.tip) step.tip = g.tip.toUpperCase();
      if (g.station) step.station = g.station;
      if (g.mode) step.mode = g.mode;
      if (g.temp) { step.temp = parseFloat(g.temp); step.minutes = parseFloat(g.mins); }
      return step;
    }
    return { line: lineNo, text, action: "unknown" };
  }
  const parse = txt => txt.split(/\r?\n/).map((l, i) => parseLine(i + 1, l)).filter(Boolean);

  // ---------------------------------------------------------------- reader.py
  const WELL_FLOOR_MM2 = 36.3, BG_OD = 0.04, BG_RFU = 40, GAIN = 70000, DET_MAX = 65535;
  const EPS_600 = { red: 0.15, yellow: 0.02, blue: 4.0, fluorescein: 0.01, water: 0, media: 0.1, cells: 450 };
  const EPS_490 = { red: 6.0, yellow: 3.0, blue: 0.3, fluorescein: 0, water: 0, media: 0.3, cells: 0.5 };
  const pathCm = v => v / WELL_FLOOR_MM2 / 10;
  function readWell(l, mode) {
    const v = total(l);
    if (mode === "absorbance") {
      if (v <= 0) return BG_OD;
      let s = 0; for (const k in l) s += (EPS_600[k] || 0) * l[k] / v;
      return Math.round((BG_OD + pathCm(v) * s) * 1000) / 1000;
    }
    if (v <= 0) return BG_RFU;
    let a = 0; for (const k in l) a += (EPS_490[k] || 0) * l[k] / v;
    const rfu = BG_RFU + GAIN * ((l.fluorescein || 0) / v) * Math.pow(10, -pathCm(v) * a);
    return Math.round(Math.min(rfu, DET_MAX));
  }
  function readPlate(plate, mode) {
    const values = {}; for (const w in plate) values[w] = readWell(plate[w], mode);
    const saturated = Object.keys(values).filter(w => mode === "fluorescence" && values[w] >= DET_MAX);
    return { values, saturated };
  }

  // ---------------------------------------------------------------- executor.py
  class Halt extends Error { constructor(kind, msg) { super(msg); this.kind = kind; } }

  function run(protocolText) {
    const deck = newDeck(), events = [];
    const snap = () => {               // browser-only extra: state after each event, for the animation
      const p = {}; for (const w in deck.plate) if (total(deck.plate[w]) > 0) p[w] = Object.assign({}, deck.plate[w]);
      return { plate: p, tip: deck.tip ? { name: deck.tip.name, load: Object.assign({}, deck.tip.load) } : null,
               plate_at: deck.plate_at, tips_used: deck.tips_used.slice(), sealed: deck.sealed, tips_dropped: deck.tips_dropped };
    };
    const log = (step, kind, say, extra) => events.push(Object.assign(
      { line: step.line, text: step.text, action: step.action, kind, say }, extra || {}, { state: snap() }));
    const needTip = () => { if (!deck.tip) throw new Halt("NoTipError", "No tip is attached. A 'pick up tip' step is required first."); };
    const needDeck = () => {
      if (deck.plate_at !== "deck") throw new Halt("NoPlateError", `The plate is at the ${deck.plate_at}, not on the deck. A 'move plate to deck' step is required first.`);
      if (deck.sealed) throw new Halt("PlateSealedError", "The plate is sealed. A 'peel plate' step is required before pipetting.");
    };
    const needAt = st => { if (deck.plate_at !== st) throw new Halt("NoPlateError", `The plate is not in the ${st}. A 'move plate to ${st}' step is required first.`); };

    const H = {
      pick_up_tip(s) {
        if (deck.tip) throw new Halt("HasTipError", "A tip is already attached. A 'drop tip' step is required first.");
        const order = tipOrder();
        const name = s.tip || order.find(t => !deck.tips_used.includes(t));
        if (!name) throw new Halt("NoTipError", "The tip rack is empty.");
        if (!order.includes(name)) throw new Halt("NoTipError", `Tip position ${name} does not exist.`);
        if (deck.tips_used.includes(name)) throw new Halt("NoTipError", `Tip ${name} has already been used.`);
        deck.tips_used.push(name);
        deck.tip = { name, load: {}, wet: false };
        log(s, "ok", `Tip picked up from rack position ${name}.`, { target: "tips", where: name });
      },
      drop_tip(s) {
        needTip(); const name = deck.tip.name; deck.tip = null; deck.tips_dropped += 1;
        log(s, "ok", `Tip ${name} ejected to waste.`, { target: "trash", where: "trash" });
      },
      aspirate(s) {
        needTip();
        const tip = deck.tip; let vol = s.volume, kind = "ok"; const notes = [];
        if (vol === null) { vol = DEFAULT_VOLUME_UL; kind = "note";
          notes.push(`No volume specified; the default of ${DEFAULT_VOLUME_UL} uL was applied.`); }
        const wetting = tip.wet ? 0 : FILM_UL;
        if (total(tip.load) + vol + wetting > TIP_MAX_UL)
          throw new Halt("TooLittleVolumeError", `A ${TIP_MAX_UL} uL tip cannot hold ${fmt(total(tip.load) + vol + wetting)} uL.`);
        let src = s.source, portion, target, where;
        if (src in deck.reservoir) { deck.reservoir[src] -= vol + wetting; portion = { [src]: vol + wetting }; target = "reservoir"; where = src; }
        else {
          needDeck();
          try { parseWell(src); } catch (e) { throw new Halt("NoSuchSourceError", `No reservoir lane or well named '${src}' (${e.message}).`); }
          src = src.toUpperCase();
          const have = total(deck.plate[src]);
          [portion, deck.plate[src]] = take(deck.plate[src], vol + wetting);
          target = "plate"; where = src;
          if (have < vol + wetting) { kind = "note"; notes.push(`Well ${src} held only ${fmt(have)} uL; the remainder of the stroke was air.`); }
        }
        const residual = tip.load, foreign = Object.keys(residual).filter(k => !(k in portion));
        if (foreign.length) { kind = "note";
          notes.push(`Tip reused: ${fmt(total(residual))} uL residual (${describe(residual)}) mixed into this load.`); }
        tip.load = add(residual, portion); tip.wet = true;
        log(s, kind, `Aspirated ${fmt(vol)} uL from ${where}.`, { note: notes.join(" ") || null, target, where, volume: vol });
      },
      dispense(s) {
        needTip(); needDeck();
        const tip = deck.tip;
        for (const w of s.wells) { try { parseWell(w); } catch (e) {
          throw new Halt("NoSuchWellError", e.message[0].toUpperCase() + e.message.slice(1) + "."); } }
        for (const w of s.wells) {
          let asked = s.volume; const avail = Math.max(0, total(tip.load) - (tip.wet ? FILM_UL : 0)); let kind = "ok", note = null;
          if (asked === null) { asked = avail; kind = "note"; note = `No volume specified; all dispensable liquid (${fmt(avail)} uL) was dispensed.`; }
          const give = Math.min(asked, avail);
          if (give < asked - 1e-9) { kind = "note"; note = `Requested ${fmt(asked)} uL; only ${fmt(avail)} uL was available in the tip. The remainder was air.`; }
          let portion; [portion, tip.load] = take(tip.load, give);
          const nw = add(deck.plate[w], portion);
          if (total(nw) > WELL_MAX_UL) { kind = "note"; note = `Well ${w} exceeded its ${WELL_MAX_UL} uL working volume.`; }
          deck.plate[w] = nw;
          log(s, kind, `Dispensed ${fmt(give)} uL into ${w} (now ${describe(nw)}).`, { note, target: "plate", where: w, volume: give });
        }
      },
      move_plate(s) {
        const to = s.station;
        if (deck.plate_at === to) { log(s, "note", `Plate already at the ${to}; no transfer performed.`); return; }
        const frm = deck.plate_at; deck.plate_at = to;
        log(s, "ok", `Plate transferred from the ${frm} to the ${to}.`, { target: "arm", where: to, phases: ARM_PHASES, frm });
      },
      seal_plate(s) {
        needAt("sealer");
        if (deck.sealed) { log(s, "note", "Plate already sealed; no second seal applied.", { target: "sealer", where: "sealer" }); return; }
        deck.sealed = true; log(s, "ok", "Heat seal applied to the plate.", { target: "sealer", where: "sealer" });
      },
      peel_plate(s) {
        needAt("peeler");
        if (!deck.sealed) { log(s, "note", "Plate was not sealed; nothing removed.", { target: "peeler", where: "peeler" }); return; }
        deck.sealed = false; log(s, "ok", "Seal removed from the plate.", { target: "peeler", where: "peeler" });
      },
      pick_colonies(s) {
        needAt("picker");
        if (deck.sealed) throw new Halt("PlateSealedError", "The plate is sealed. A 'peel plate' step is required before picking.");
        for (const w of s.wells) { try { parseWell(w); } catch (e) {
          throw new Halt("NoSuchWellError", e.message[0].toUpperCase() + e.message.slice(1) + "."); } }
        s.wells.forEach((w, i) => {
          const dry = total(deck.plate[w]) <= 0;
          deck.plate[w] = add(deck.plate[w], { cells: INOCULUM_UL });
          log(s, dry ? "note" : "ok", `Colony ${i + 1} transferred into ${w}.`,
            { note: dry ? "The well holds no medium; the cells cannot grow." : null, target: "picker", where: w, n: i });
        });
      },
      incubate(s) {
        needAt("thermocycler");
        const rate = Math.log(2) / DOUBLING_MIN * Math.max(0, 1 - Math.abs(s.temp - 37) / 12);
        for (const w in deck.plate) {
          const l = deck.plate[w], c = l.cells || 0, m = l.media || 0, cap = CAPACITY * (c + m);
          if (c <= 0 || m <= 0 || cap <= c || rate <= 0) continue;
          const grown = cap / (1 + (cap / c - 1) * Math.exp(-rate * s.minutes)), d = Math.min(grown - c, m);
          const n = Object.assign({}, l, { cells: c + d, media: m - d });
          for (const k in n) if (n[k] <= 1e-12) delete n[k];
          deck.plate[w] = n;
        }
        const note = deck.sealed ? null : "Plate unsealed during incubation (evaporation is not modelled).";
        log(s, note ? "note" : "ok", `Incubated at ${fmt(s.temp)} C for ${fmt(s.minutes)} min.`,
          { note, target: "thermocycler", where: "thermocycler", temp: s.temp, minutes: s.minutes });
      },
      read_plate(s) {
        needAt("reader");
        const r = readPlate(deck.plate, s.mode);
        deck.readings.push({ mode: s.mode, values: r.values, saturated: r.saturated });
        let kind = "ok", note = null;
        if (r.saturated.length) { kind = "note"; note = `Detector saturated in ${r.saturated.join(", ")}: true fluorescence exceeds 65535 RFU.`; }
        const label = s.mode === "fluorescence" ? "fluorescence (RFU)" : "absorbance at 600 nm";
        log(s, kind, `Plate reader measured ${label} in all 96 wells.`, { note, target: "reader", where: s.mode });
      },
      unknown(s) {
        throw new Halt("SyntaxError", `Unrecognized instruction '${s.text}'. Volumes must be numeric with a unit (uL), wells written A1 to H12, and sources named as reservoir lanes.`);
      },
    };

    let halted = null;
    for (const step of parse(protocolText)) {
      try { H[step.action](step); }
      catch (e) {
        if (!(e instanceof Halt)) throw e;
        log(step, "error", `HALTED: ${e.message}`, { error: e.kind });
        halted = { line: step.line, error: e.kind, message: e.message };
        break;
      }
    }
    return { events, deck, halted };
  }

  function compare(meant, got, tol = 0.01) {
    const diff = {};
    for (const w of allWells()) {
      const a = meant.deck.plate[w], b = got.deck.plate[w];
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) if (Math.abs((a[k] || 0) - (b[k] || 0)) > tol) { diff[w] = [a, b]; break; }
    }
    return diff;
  }

  const api = { run, compare, parse, readPlate, readWell, describe, total, parseWell, allWells, tipOrder,
                ROWS, COLS, STOCKS, FILM_UL, INOCULUM_UL, TIP_MAX_UL, WELL_MAX_UL, DEFAULT_VOLUME_UL, ARM_PHASES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FoundrySim = api;
})(typeof window !== "undefined" ? window : this);
