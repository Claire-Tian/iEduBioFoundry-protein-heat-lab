/* Student design -> PRISM-format robot files.
 *
 * PRISM (github.com/ramanathanlab/PRISM, MIT) turns an experiment into
 *   - OT-2 Python protocols (Opentrons API 2.12), one per run of adjacent liquid handling, and
 *   - a MADSci workflow that moves the plate between the OT-2, PF400 arm, sealer,
 *     Biometra thermocycler, peeler and Hidex reader.
 * This file writes the same kinds of files for the heat-test lesson, following PRISM's
 * conventions (prompt_base.md, pcr_master_mix_and_sample_prep.py, workflow.yaml):
 * module and location names, exchange-station hops to rotate the plate, lid open/close
 * ordering, fresh tip per transfer, explicit well clearances, calibration offsets.
 *
 * Assumptions to confirm with the foundry (marked ASSUMED in the files):
 *   thermocycler program numbers, the Hidex assay name, the trough layout on slot 3.
 *
 * Works in the browser (window.PrismExport) and in node (module.exports).
 */
(function (root) {
  'use strict';

  const WELLS = { A: ['D3', 'D4', 'D5'], B: ['D8', 'D9', 'D10'] };
  const TROUGH = { hot: 'A1', pond: 'A2', buffer: 'A3', reagent: 'A4' };
  const PROTEIN_NAME = { hot: "hot-spring microbe's protein", pond: "pond microbe's protein" };
  const PROTEIN_UL = 10, FINAL_UL = 50, WAIT_MIN = 10;                  // glow reagent reacts for a fixed 10 min before reading
  const bufferUl = reagent => FINAL_UL - PROTEIN_UL - reagent;          // keeps every well at 50 uL
  const PROGRAM = { '25-5': 20, '25-15': 21, '70-5': 22, '70-15': 23 };   // ASSUMED stored Biometra programs, by temperature-minutes
  const program = p => PROGRAM[`${p.heat}-${p.heatMin}`];
  const ASSAY = 'Glow_Fluorescence_485_535';                             // ASSUMED Hidex assay name
  const P20_MAX = 20;
  const CHOICES = { protein: ['hot', 'pond'], heat: [25, 70], heatMin: [5, 15], reagent: [10, 20] };
  const FACTORS = Object.keys(CHOICES);

  const designKey = d => ['A', 'B'].map(s => FACTORS.map(f => d[s][f]).join('-')).join('|');
  function signature(files) {                                            // FNV-1a over every file, to spot a stale count table
    let h = 0x811c9dc5;
    const s = files.map(f => f.name + '\n' + f.text).join('\n\u0000\n');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  // A file is built as lines tagged with the student choices they come from, so the reveal can light them up.
  function doc() {
    const lines = [];
    const add = (text, tags = []) => { lines.push({ text, tags }); };
    return { lines, add };
  }
  const fmt = v => Number.isInteger(v) ? v.toFixed(1) : String(v);

  function plates(d) {
    // The thermocycler runs one program on a whole plate, so sides that need a different temperature or
    // heating time go on different plates.
    const one = s => ({ heat: d[s].heat, heatMin: d[s].heatMin });
    if (d.A.heat === d.B.heat && d.A.heatMin === d.B.heatMin) return [{ n: 1, sides: ['A', 'B'], ...one('A') }];
    return [{ n: 1, sides: ['A'], ...one('A') }, { n: 2, sides: ['B'], ...one('B') }];
  }

  function header(f, name, description, plate, total) {
    f.add('requirements = {"robotType": "OT-2"}');
    f.add('from opentrons import protocol_api');
    f.add('');
    f.add('metadata = {');
    f.add(`    "protocolName": "${name}${total > 1 ? ` (plate ${plate.n} of ${total})` : ''}",`);
    f.add('    "author": "Learning sandbox: student design, compiled in the PRISM format",');
    f.add(`    "description": "${description}",`);
    f.add('    "apiLevel": "2.12",');
    f.add('    "info": "Which protein still works after heating?",');
    f.add(`    "name": "${name}",`);
    f.add('    "version": "1.0",');
    f.add('}');
    f.add('');
    f.add('');
    f.add('def run(protocol: protocol_api.ProtocolContext):');
    f.add('    deck = {}');
    f.add('    pipettes = {}');
    f.add('');
    f.add('    ################');
    f.add('    # load labware #');
    f.add('    ################');
    f.add('');
    f.add('    # test_plate - the plate the PF400 arm collects from deck position 1');
    f.add('    deck["1"] = protocol.load_labware("nest_96_wellplate_100ul_pcr_full_skirt", "1")');
    f.add('    deck["1"].set_offset(x=0.9, y=-0.5, z=0.6)');
    f.add('');
    f.add('    # troughs - ASSUMED layout: A1 hot-spring protein, A2 pond protein, A3 buffer, A4 glow reagent');
    f.add('    deck["3"] = protocol.load_labware("nest_12_reservoir_15ml", "3")');
    f.add('');
    f.add('    # Tip rack');
    f.add('    deck["7"] = protocol.load_labware("opentrons_96_tiprack_20ul", "7")');
    f.add('    deck["7"].set_offset(x=0.2, y=1.6, z=-0.8)');
    f.add('');
    f.add('    # Pipette');
    f.add('    pipettes["left"] = protocol.load_instrument(');
    f.add('        "p20_single_gen2",');
    f.add('        "left",');
    f.add('        tip_racks=[deck["7"]],');
    f.add('    )');
    f.add('    pipettes["left"].flow_rate.aspirate = 7.56');
    f.add('    pipettes["left"].flow_rate.dispense = 7.56');
    f.add('    pipettes["left"].flow_rate.blow_out = 7.56');
  }
  function startTip(f, used) {
    if (!used) return;
    f.add('');
    f.add(`    # Tips 1-${used} of this rack were used by the earlier protocol, so start at the next clean one.`);
    f.add(`    pipettes["left"].starting_tip = deck["7"].wells()[${used}]`);
  }
  function commands(f) {
    f.add('');
    f.add('    ####################');
    f.add('    # execute commands #');
    f.add('    ####################');
  }
  // One PRISM-style transfer: fresh tip, set clearances, aspirate, dispense (split for the 20 uL pipette), mix, blow out, drop.
  function transfer(f, vol, src, well, mixUl, tags) {
    f.add('    pipettes["left"].pick_up_tip()', tags);
    let left = vol;
    while (left > 1e-9) {
      const v = Math.min(P20_MAX, left > P20_MAX ? left / Math.ceil(left / P20_MAX) : left);
      f.add('    pipettes["left"].well_bottom_clearance.aspirate = 1', tags);
      f.add(`    pipettes["left"].aspirate(${fmt(v)}, deck["3"]["${src}"])`, tags);
      f.add('    pipettes["left"].well_bottom_clearance.dispense = 1', tags);
      f.add(`    pipettes["left"].dispense(${fmt(v)}, deck["1"]["${well}"])`, tags);
      left -= v;
    }
    if (mixUl) f.add(`    pipettes["left"].mix(3, ${mixUl}, deck["1"]["${well}"])`, tags);
    f.add('    pipettes["left"].blow_out()', tags);
    f.add('    pipettes["left"].drop_tip()', tags);
    return 1;
  }

  function setupProtocol(d, plate, total, tipsBefore) {
    const f = doc();
    header(f, 'Heat test: buffer and protein', 'Adds buffer, then protein, to each test well', plate, total);
    startTip(f, tipsBefore);
    commands(f);
    let tips = 0;
    for (const s of plate.sides) {
      const buf = bufferUl(d[s].reagent);
      f.add('');
      f.add(`    # Side ${s}: ${fmt(buf)} uL buffer into ${WELLS[s].join(', ')} (fills each well to ${FINAL_UL} uL with the glow reagent)`);
      for (const w of WELLS[s]) { f.add(`    # ${w}`); tips += transfer(f, buf, TROUGH.buffer, w, 0); }
    }
    for (const s of plate.sides) {
      const p = d[s].protein;
      f.add('');
      f.add(`    # Side ${s}: ${PROTEIN_UL} uL ${PROTEIN_NAME[p]} from trough ${TROUGH[p]}`, [`${s}.protein`]);
      for (const w of WELLS[s]) { f.add(`    # ${TROUGH[p]}->${w}`, [`${s}.protein`]); tips += transfer(f, PROTEIN_UL, TROUGH[p], w, 10, [`${s}.protein`]); }
    }
    return { f, tips };
  }

  function reagentProtocol(d, plate, total, tipsBefore) {
    const f = doc();
    header(f, 'Heat test: glow reagent and wait', `Adds glow reagent to every test well, then waits ${WAIT_MIN} min for the glow to build up`, plate, total);
    startTip(f, tipsBefore);
    commands(f);
    let tips = 0;
    for (const s of plate.sides) {
      f.add('');
      f.add(`    # Side ${s}: ${d[s].reagent} uL glow reagent from trough ${TROUGH.reagent}`, [`${s}.reagent`]);
      for (const w of WELLS[s]) { f.add(`    # ${TROUGH.reagent}->${w}`, [`${s}.reagent`]); tips += transfer(f, d[s].reagent, TROUGH.reagent, w, 15, [`${s}.reagent`]); }
    }
    f.add('');
    f.add(`    protocol.delay(minutes=${WAIT_MIN}, msg="Waiting ${WAIT_MIN} min for the glow to build up")`);
    return { f, tips };
  }

  function transferStep(f, name, src, srcApproach, rot, dst, dstApproach, tags = []) {
    f.add(`- name: ${name}`, tags);
    f.add('  node: pf400', tags);
    f.add('  action: transfer', tags);
    f.add('  args:', tags);
    f.add(`    source_plate_rotation: ${rot}`, tags);
    f.add(`    target_plate_rotation: ${rot}`, tags);
    f.add('  locations:', tags);
    f.add(`    source: ${src}`, tags);
    f.add(`    source_approach: ${srcApproach}`, tags);
    f.add(`    target: ${dst}`, tags);
    f.add(`    target_approach: ${dstApproach}`, tags);
  }
  function simpleStep(f, name, node, action, args, tags = []) {
    f.add(`- name: ${name}`, tags);
    f.add(`  node: ${node}`, tags);
    f.add(`  action: ${action}`, tags);
    if (args === null) { f.add('  args: {}', tags); return; }
    f.add('  args:', tags);
    for (const [k, v] of Object.entries(args)) f.add(`    ${k}: ${v}`, tags);
  }
  const OT2 = ['ot2bioalpha_deck1_wide', 'safe_path_ot2bioalpha'], EXW = ['exchange_deck_high_wide', 'safe_path_exchange'],
    EXN = ['exchange_deck_high_narrow', 'safe_path_exchange'], SEAL = ['sealer_nest', 'safe_path_sealer'],
    TC = ['bio_biometra3_nest', 'safe_path_biometra3'], PEEL = ['peeler_nest', 'safe_path_peeler'], HIDEX = ['hidex_geraldine_high_nest', 'safe_path_hidex'];

  function workflow(d, plate, total, names) {
    const f = doc();
    let steps = 0;
    const step = (fn, ...a) => { fn(f, ...a); steps++; };
    const heatTags = plate.sides.flatMap(s => [`${s}.heat`, `${s}.heatMin`]);
    f.add(`name: Protein heat test${total > 1 ? ` - plate ${plate.n} of ${total}` : ''}`);
    f.add('metadata:');
    f.add('  author: Learning sandbox (student design, PRISM format)');
    f.add('  info: Buffer and protein, seal, heat, peel, glow reagent and wait, read glow');
    f.add("  version: '1.0'");
    f.add('parameters:');
    f.add('- key: setup_protocol_script');
    f.add('  parameter_type: file_input');
    f.add(`  description: ${names.setup}`);
    f.add('- key: reagent_protocol_script');
    f.add('  parameter_type: file_input');
    f.add(`  description: ${names.reagent}`);
    f.add('steps:');
    f.add('# Liquid handling 1: buffer and protein');
    f.add('- name: Add buffer and protein');
    f.add('  node: ot2');
    f.add('  action: run_protocol');
    f.add('  files:');
    f.add('    protocol: setup_protocol_script');
    steps++;
    f.add('# Seal');
    step(transferStep, 'Transfer plate from OT-2 to exchange station', ...OT2, 'wide', ...EXW);
    step(transferStep, 'Transfer plate from exchange to sealer', ...EXN, 'narrow', ...SEAL);
    step(simpleStep, 'Seal the plate before heating', 'sealer', 'seal', null);
    f.add('# Heat');
    step(simpleStep, 'Open thermocycler lid for plate loading', 'thermocycler', 'open', null);
    step(transferStep, 'Transfer plate from sealer to exchange station', ...SEAL, 'narrow', ...EXN);
    step(transferStep, 'Transfer plate from exchange to thermocycler', ...EXW, 'wide', ...TC);
    step(simpleStep, 'Close thermocycler lid', 'thermocycler', 'close', null);
    f.add(`# ASSUMED: program ${program(plate)} on the thermocycler holds ${plate.heat} C for ${plate.heatMin} min`, heatTags);
    step(simpleStep, `Heat the plate to ${plate.heat} C for ${plate.heatMin} min`, 'thermocycler', 'run_program', { program_number: program(plate) }, heatTags);
    step(simpleStep, 'Open thermocycler lid after heating', 'thermocycler', 'open', null);
    f.add('# Peel');
    step(transferStep, 'Transfer plate from thermocycler to exchange station', ...TC, 'wide', ...EXW);
    step(transferStep, 'Transfer plate from exchange to peeler', ...EXN, 'narrow', ...PEEL);
    step(simpleStep, 'Peel the seal off the plate', 'peeler', 'peel', null);
    f.add('# Liquid handling 2: glow reagent and wait');
    step(transferStep, 'Transfer plate from peeler to exchange station', ...PEEL, 'narrow', ...EXN);
    step(transferStep, 'Transfer plate from exchange to OT-2', ...EXW, 'wide', ...OT2);
    f.add('- name: Add glow reagent and wait');
    f.add('  node: ot2');
    f.add('  action: run_protocol');
    f.add('  files:');
    f.add('    protocol: reagent_protocol_script');
    steps++;
    f.add('# Read the glow');
    step(simpleStep, 'Open Hidex plate reader lid', 'hidex', 'open', null);
    step(transferStep, 'Transfer plate from OT-2 to exchange station', ...OT2, 'wide', ...EXW);
    step(transferStep, 'Transfer plate from exchange to Hidex plate reader', ...EXN, 'narrow', ...HIDEX);
    step(simpleStep, 'Close Hidex plate reader lid', 'hidex', 'close', null);
    f.add(`# ASSUMED: "${ASSAY}" is the Hidex assay for the glow (excite 485 nm, read 535 nm)`);
    step(simpleStep, 'Read the glow of every well', 'hidex', 'run_assay', { assay_name: `"${ASSAY}"` });
    step(simpleStep, 'Open Hidex plate reader lid after reading', 'hidex', 'open', null);
    f.add('# Bring the plate back to the OT-2 deck, where people can look at it');
    step(transferStep, 'Transfer plate from Hidex to exchange station', ...HIDEX, 'narrow', ...EXN);
    step(transferStep, 'Transfer plate from exchange to OT-2', ...EXW, 'wide', ...OT2);
    return { f, steps };
  }

  function validate(d) {
    for (const s of ['A', 'B']) for (const k of FACTORS)
      if (!d?.[s] || !CHOICES[k].includes(d[s][k])) throw new Error(`Side ${s}: choose ${k}.`);
  }

  function build(d) {
    validate(d);
    const ps = plates(d), files = [], marks = {};
    let tipsUsed = 0, workflowSteps = 0;
    const push = (name, kind, plate, f, role) => {
      const n = files.length;
      files.push({ name, kind, plate: plate.n, role, text: f.lines.map(l => l.text).join('\n') + '\n' });
      f.lines.forEach((l, i) => l.tags.forEach(t => { (marks[t] ||= []).push({ file: n, line: i + 1 }); }));
    };
    for (const p of ps) {
      const pre = ps.length > 1 ? `plate${p.n}_` : '';
      const names = { setup: `${pre}protein_setup.py`, reagent: `${pre}glow_reagent_and_wait.py`, workflow: `${pre}workflow.yaml` };
      const wf = workflow(d, p, ps.length, names);
      push(names.workflow, 'yaml', p, wf.f, 'workflow'); workflowSteps += wf.steps;
      const a = setupProtocol(d, p, ps.length, tipsUsed); tipsUsed += a.tips;
      push(names.setup, 'python', p, a.f, 'setup');
      const b = reagentProtocol(d, p, ps.length, tipsUsed); tipsUsed += b.tips;
      push(names.reagent, 'python', p, b.f, 'reagent');
    }
    return { key: designKey(d), plates: ps, files, marks, workflowSteps, tipsUsed, signature: signature(files) };
  }

  function allDesigns() {
    const sides = [];
    for (const protein of CHOICES.protein) for (const heat of CHOICES.heat) for (const heatMin of CHOICES.heatMin) for (const reagent of CHOICES.reagent)
      sides.push({ protein, heat, heatMin, reagent });
    const out = [];
    for (const A of sides) for (const B of sides) out.push({ A, B });
    return out;
  }

  const api = { WELLS, TROUGH, CHOICES, FACTORS, PROTEIN_UL, FINAL_UL, WAIT_MIN, PROGRAM, ASSAY, bufferUl, plates, build, designKey, signature, allDesigns, validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PrismExport = api;
})(typeof window !== 'undefined' ? window : globalThis);
