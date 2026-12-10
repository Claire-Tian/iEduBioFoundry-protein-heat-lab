/* 3D workcell view for the Biofoundry Workcell Simulator.
 *
 * A standalone three.js port of OpenBioFoundry's robotic workcell
 * (frontend/src/robotics/RoboticScene.tsx + motion.ts, liquid/Gantry.tsx, robotics/deckGeometry.ts):
 *   - Opentrons OT-2 deck and rail, Hidex reader body and door, A4S sealer, XPeel peeler and Biometra
 *     thermocycler: OBF/PRISM GLBs, placed at OBF's manifest poses; doors, trays and lid move as in OBF.
 *   - Brooks PF400 arm: rebuilt from its URDF joint chain (models3d/pf400_chain.json), one GLB per link.
 *   - Arm motion: OBF's analytic solver (solveGrip / gripPoint) and its 12-stop pick-and-place sequence,
 *     generalised from OBF's two stations to the five plate nests in OBF's manifest.
 * Added here: tip rack, reservoir, waste chute (with the used tips), the 96-well plate and its seal,
 * the OT-2 gantry head, and a colony picker station (procedural; OBF has no colony picker model).
 *
 * World frame: Z up, metres, PF400 base at the origin, bench top at z = 0 (as in OBF).
 * Needs THREE r147 with examples/js GLTFLoader and OrbitControls loaded as globals.
 */
(function () {
  "use strict";

  function create(el, deps) {
    const { S, tw, getDisp, getLight, liquidRGB, glowLevel, css, onPick, getPick, base = "models3d/" } = deps;
    const T = window.THREE;
    const V = (x, y, z) => new T.Vector3(x, y, z);
    const ss = t => t * t * (3 - 2 * t);
    const lerp = (a, b, t) => a + (b - a) * t;
    const clamp01 = t => Math.max(0, Math.min(1, t));

    /* ---------------------------------------------------------------- renderer, scene, camera */
    const renderer = new T.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    el.prepend(renderer.domElement);
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(36, 16 / 9, 0.01, 60);
    camera.up.set(0, 0, 1);
    const controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.addEventListener("change", () => render());
    const hemi = new T.HemisphereLight(0xe5f5fc, 0x355064, 0.55);
    const amb = new T.AmbientLight(0xffffff, 0.3);
    const sun = new T.DirectionalLight(0xffffff, 0.95); sun.position.set(-3, -4, 7);
    const fill = new T.DirectionalLight(0xffffff, 0.3); fill.position.set(4, 2, 3);
    scene.add(hemi, amb, sun, fill);

    const CAMS = {
      cell: { pos: [0.38, -2.05, 2.0], target: [0.08, -0.02, 0.12] },
      lh: { pos: [0.83, -1.13, 0.62], target: [0.8, -0.5, 0.17] },
      top: { pos: [0.68, -0.475, 0.74], target: [0.68, -0.465, 0.16] },
      pipette: { follow: true },
      reader: { pos: [-0.2, -0.2, 0.55], target: [-0.4, 0.3, 0.18] },
      arm: { pos: [0.75, -1.1, 1.05], target: [0.05, 0, 0.35] },
      sealer: { pos: [0.3, 0.12, 0.66], target: [0.06, -0.36, 0.18] },
      peeler: { pos: [-0.1, 0.15, 0.66], target: [-0.29, -0.26, 0.18] },
      thermo: { pos: [0.4, 0.0, 0.6], target: [0.16, 0.42, 0.15] },
      picker: { pos: [1.02, 0.2, 0.74], target: [0.8, 0.47, 0.17] },
      plate: { pos: [0.8, -0.56, 0.42], target: [0.8, -0.4, 0.17] },
    };
    let camMode = "cell", fly = null;
    function setCam(name, instant) {
      const c = CAMS[name] || CAMS.cell; camMode = name;
      controls.enabled = !c.follow;
      if (c.follow) { render(); return; }
      if (instant) { camera.position.set(...c.pos); controls.target.set(...c.target); controls.update(); render(); return; }
      fly = { t0: performance.now(), p0: camera.position.clone(), q0: controls.target.clone(), p1: V(...c.pos), q1: V(...c.target) };
      requestAnimationFrame(stepFly);
    }
    function stepFly(now) {
      if (!fly) return;
      const t = clamp01((now - fly.t0) / 650), s = ss(t);
      camera.position.lerpVectors(fly.p0, fly.p1, s); controls.target.lerpVectors(fly.q0, fly.q1, s); controls.update(); render();
      if (t < 1) requestAnimationFrame(stepFly); else fly = null;
    }

    /* ---------------------------------------------------------------- materials and helpers */
    const mat = (color, o = {}) => new T.MeshStandardMaterial(Object.assign({ color, roughness: 0.55, metalness: 0.12 }, o));
    function box(size, at, m, parent) {
      const b = new T.Mesh(new T.BoxGeometry(...size), typeof m === "object" ? m : mat(m));
      b.position.set(...at); (parent || scene).add(b); return b;
    }
    function cyl(r, h, at, m, parent, seg = 24) {
      const c = new T.Mesh(new T.CylinderGeometry(r, r, h, seg), typeof m === "object" ? m : mat(m));
      c.rotation.x = Math.PI / 2; c.position.set(...at); (parent || scene).add(c); return c;
    }
    const tag = (obj, device) => { obj.userData.device = device; return obj; };
    const loader = new T.GLTFLoader();
    const B = window.BENCH3D_ASSETS;
    const loadGlb = (file, tint) => new Promise((res, rej) => {
      const done = g => { const m = mat(tint, { roughness: 0.5, metalness: 0.18 });
        g.scene.traverse(o => { if (o.isMesh) o.material = m; }); res(g.scene); };
      if (B && B.glb[file]) {
        const s = atob(B.glb[file]), u = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
        loader.parse(u.buffer, "", done, rej);
      } else loader.load(base + file, done, undefined, rej);
    });
    const loadJson = f => B && B.json[f] ? Promise.resolve(B.json[f])
      : fetch(base + f).then(r => { if (!r.ok) throw new Error(f + " " + r.status); return r.json(); });

    /* ---------------------------------------------------------------- bench (sized to the cell) */
    box([2.3, 1.85, 0.06], [0.03, -0.08, -0.03], "#a9b8bf");
    for (const x of [-1.1, 1.13]) for (const y of [-0.95, 0.79]) box([0.06, 0.06, 0.7], [x, y, -0.41], "#617f8c");

    /* ---------------------------------------------------------------- layout (from OBF manifest) */
    let L = null, chain = null, D = null;
    const LIFT = 0.030, GPY = Math.PI / 2;
    const SX = 0.233101, SY = -0.0196, HAND_Z = 0.143623, GX = 0.147, GY = -0.00032, GZ = 0.0256, L1 = 0.302, L2 = 0.289;
    const OPEN = 0.070, CLOSED = 0.0694095;
    const NEST_KEY = { deck: "ot2bioalpha_deck1_wide", reader: "hidex_geraldine_high_nest", sealer: "sealer_nest", peeler: "peeler_nest", thermocycler: "bio_biometra3_nest" };
    const TRAY = { reader: { dir: +1, dist: 0.146 }, sealer: { dir: -1, dist: 0.18 }, peeler: { dir: -1, dist: 0.16 } };
    // Risers: the PF400 lift (J1 >= 0.002 m in the URDF) puts the lowest grip at 0.171 m, so, as OBF does for the OT-2
    // and Hidex, the other devices stand on bases that bring each plate nest above that height.
    const RISER = { a4s_sealer: 0.06, xpeel: 0.045, biometra: 0.025 };
    const PLATE_Z = { sealer: 0.113 + 0.06, peeler: 0.142 + 0.045, thermocycler: 0.165 + 0.025 };   // support-mesh top + riser
    const open = { reader: 0, sealer: 0, peeler: 0 };
    let lidOpen = 1;

    function stationPoint(st, o) {
      if (st === "picker") return [PK.at[0] + PK.plate[0], PK.at[1] + PK.plate[1], PK.at[2] + PK.plate[2]];
      if (st === "deck") { const p = L.ot2_transfer.dest_plate_pos; return [p[0], p[1], p[2] + LIFT]; }
      if (st === "reader") { const p = L.hidex_nest; return [p[0], p[1] + TRAY.reader.dist * (1 - (o ?? open.reader)), p[2] + LIFT]; }
      const p = D.nests[NEST_KEY[st]], tr = TRAY[st];
      return [p[0], p[1] + (tr ? tr.dir * tr.dist * (1 - (o ?? open[st])) : 0), PLATE_Z[st]];
    }
    function stationYaw(st) {
      if (st === "picker") return Math.PI / 2;   // gripper approaches from the rail side; plate sits rotated 180 deg
      const q = L.nest_orientations[NEST_KEY[st]];
      const y = 2 * Math.atan2(q[3], q[0]); return Math.atan2(Math.sin(y), Math.cos(y));
    }
    function gripPoint(j) {
      const yaw = j.J2 + j.J3 + j.J4;
      return [SX + j.J6 + L1 * Math.cos(j.J2) + L2 * Math.cos(j.J2 + j.J3) + GX * Math.cos(yaw) - GY * Math.sin(yaw),
              SY + L1 * Math.sin(j.J2) + L2 * Math.sin(j.J2 + j.J3) + GX * Math.sin(yaw) + GY * Math.cos(yaw),
              HAND_Z + j.J1 + GZ];
    }
    function solveGrip(p, grip, yaw) {
      const J6 = Math.max(-1, Math.min(1, p[0] - GX * Math.cos(yaw) + GY * Math.sin(yaw) - SX - 0.35));
      const dx = p[0] - GX * Math.cos(yaw) + GY * Math.sin(yaw) - SX - J6, dy = p[1] - GX * Math.sin(yaw) - GY * Math.cos(yaw) - SY;
      const c = Math.max(-1, Math.min(1, (dx * dx + dy * dy - L1 * L1 - L2 * L2) / (2 * L1 * L2)));
      const J3 = Math.acos(c), J2 = Math.atan2(dy, dx) - Math.atan2(L2 * Math.sin(J3), L1 + L2 * Math.cos(J3));
      return { J6, J1: p[2] - HAND_Z - GZ, J2, J3, J4: yaw - J2 - J3, J5: grip };
    }
    const raised = j => Object.assign({}, j, { J1: 0.62 - HAND_Z - GZ });
    const fold = j => Object.assign(raised(j), { J2: 0, J3: 2.8, J4: -2.8 });
    const mixJ = (a, b, t) => { const o = {}; for (const k in a) o[k] = lerp(a[k], b[k], ss(t)); return o; };
    const pickPose = st => solveGrip(stationPoint(st, 1), OPEN, stationYaw(st));

    /* ---------------------------------------------------------------- PF400 from its URDF chain */
    const linkObj = {}, jointMove = {};
    let armJ = null;
    function setArm(j) {
      armJ = j;
      if (!chain) return;
      for (const jt of chain.joints) {
        const g = jointMove[jt.name]; if (!g) continue;
        const v = jt.name === "J5_mirror" ? j.J5 : j[jt.name];
        if (v === undefined) continue;
        const ax = V(...jt.axis);
        if (jt.type === "prismatic") g.position.copy(ax.multiplyScalar(v));
        else if (jt.type === "revolute") g.quaternion.setFromAxisAngle(ax, v);
      }
    }

    /* ---------------------------------------------------------------- OT-2 and labware */
    const ot2 = tag(new T.Group(), "lh"); scene.add(ot2);
    const head = { p: [0, 0.05, 0.22] };
    const parts = {};
    const SLOT_Z = 0.07746, NOZZLE_TRAVEL = 0.215, TIP_LEN = 0.05;
    let plate = null, seal = null, wellMats = [], liquidMeshes = [], tipMeshes = {}, wasteTips = [], trayGroup = null;
    const dev = {};   // device groups and moving parts
    let plateOwner = "deck", dispSeen = null, lightSeen = null, scanning = 0, heating = 0, armPhase = "parked", thermoText = "idle";

    function buildPlate() {
      const g = tag(new T.Group(), "plate");
      box([0.12776, 0.08548, 0.01435], [0, 0, 0.007175], mat("#eef2f4", { roughness: 0.35 }), g);
      const holeGeo = new T.CylinderGeometry(0.0034, 0.0034, 0.0006, 20), liqGeo = new T.CylinderGeometry(1, 1, 0.0008, 20);
      for (let r = 0; r < 8; r++) for (let c = 0; c < 12; c++) {
        const x = (c - 5.5) * 0.009, y = (3.5 - r) * 0.009;
        const hole = new T.Mesh(holeGeo, mat("#9aa7b0", { roughness: 0.8 })); hole.rotation.x = Math.PI / 2; hole.position.set(x, y, 0.0145); g.add(hole);
        const m = mat("#ffffff", { roughness: 0.3 });
        const liq = new T.Mesh(liqGeo, m); liq.rotation.x = Math.PI / 2; liq.position.set(x, y, 0.0151); liq.visible = false; g.add(liq);
        wellMats.push(m); liquidMeshes.push(liq);
      }
      seal = box([0.124, 0.082, 0.0008], [0, 0, 0.0152], mat("#cfd6dc", { metalness: 0.6, roughness: 0.25, transparent: true, opacity: 0.82 }), g);
      seal.visible = false;
      scene.add(g); return g;
    }
    function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
    function buildDeckLabware() {
      const tipSlot = L.tip_rack_slot, resSlot = L.reservoir_slot, waste = L.waste_slot;
      const rack = new T.Group(); rack.position.set(...tipSlot); ot2.add(rack);
      box([0.128, 0.085, 0.06], [0, 0, 0.03], "#55879b", rack);
      const tipGeo = new T.CylinderGeometry(0.0028, 0.0028, 0.012, 10), tipMat = mat("#d4e9ed");
      for (const t of S.tipOrder()) {
        const [r, c] = S.parseWell(t);
        const m = new T.Mesh(tipGeo, tipMat); m.rotation.x = Math.PI / 2;
        m.position.set((c - 5.5) * 0.009, (3.5 - r) * 0.009, 0.066); rack.add(m); tipMeshes[t] = m;
      }
      const res = new T.Group(); res.position.set(...resSlot); ot2.add(res);
      box([0.128, 0.085, 0.004], [0, 0, 0.002], "#dfe6ea", res);
      const lanes = S.STOCKS, cols = { red: "#d8312b", yellow: "#f2c418", blue: "#2153cf", fluorescein: "#d3e536", water: "#cfe3f2", media: "#e8d9a8" };
      parts.lanes = {};
      const lw = 0.124 / lanes.length;
      lanes.forEach((n, i) => {
        const x = (i - (lanes.length - 1) / 2) * lw;
        box([lw - 0.002, 0.08, 0.03], [x, 0, 0.019], mat("#f4f7f9", { transparent: true, opacity: 0.35 }), res);
        parts.lanes[n] = box([lw - 0.005, 0.076, 0.022], [x, 0, 0.015], mat(cols[n] || "#e8d9a8", { roughness: 0.25 }), res);
      });
      // waste chute with the ejected tips
      const w = new T.Group(); w.position.set(...waste); ot2.add(w);
      box([0.11, 0.08, 0.004], [0, 0, 0.002], "#6f828b", w);
      for (const [sx, sy, wx, wy] of [[0.11, 0.003, 0, 0.0385], [0.11, 0.003, 0, -0.0385], [0.003, 0.08, 0.0535, 0], [0.003, 0.08, -0.0535, 0]])
        box([sx, sy, 0.07], [wx, wy, 0.035], mat("#8fa3ad", { transparent: true, opacity: 0.32 }), w);
      const wTip = new T.ConeGeometry(0.0034, 0.05, 10), wMat = mat("#e3eef1", { transparent: true, opacity: 0.9 }), R = rng(7);
      for (let i = 0; i < 96; i++) {
        const m = new T.Mesh(wTip, wMat); const layer = Math.floor(i / 14);
        m.position.set((R() - 0.5) * 0.085, (R() - 0.5) * 0.055, 0.008 + layer * 0.006);
        m.rotation.set(Math.PI / 2 + (R() - 0.5) * 0.5, 0, R() * Math.PI * 2); m.rotateX(Math.PI / 2);
        m.visible = false; w.add(m); wasteTips.push(m);
      }
      // gantry (OBF liquid/Gantry.tsx), OT-2 frame
      for (const side of [-0.30, 0.30]) { box([0.018, 0.42, 0.021], [side, 0, 0.31], "#426678", ot2); for (const e of [-0.2, 0.2]) box([0.018, 0.018, 0.34], [side, e, 0.13], "#8da5ac", ot2); }
      parts.beam = box([0.624, 0.027, 0.026], [0, 0, 0.31], "#426678", ot2);
      parts.carriage = box([0.043, 0.049, 0.03], [0, 0, 0.293], "#b6cbd0", ot2);
      parts.rod = box([0.013, 0.021, 1], [0, 0, 0.2], "#637e8a", ot2);
      parts.pipette = box([0.036, 0.027, 0.056], [0, 0, 0.2], "#c1d4d9", ot2);
      parts.nozzle = new T.Mesh(new T.CylinderGeometry(0.0022, 0.003, 0.012, 12), mat("#5d6f79")); parts.nozzle.rotation.x = Math.PI / 2; ot2.add(parts.nozzle);
      parts.tipMat = mat("#e8f2f5", { transparent: true, opacity: 0.85, roughness: 0.2 });
      parts.tip = new T.Mesh(new T.ConeGeometry(0.003, TIP_LEN, 14), parts.tipMat); parts.tip.rotation.x = -Math.PI / 2; ot2.add(parts.tip);
      parts.tipLiq = new T.Mesh(new T.ConeGeometry(0.0022, TIP_LEN * 0.5, 12), mat("#ffffff")); parts.tipLiq.rotation.x = -Math.PI / 2; ot2.add(parts.tipLiq);
    }
    function placeHead() {
      const [x, y, z] = head.p;
      parts.beam.position.y = y; parts.carriage.position.set(x, y, 0.293);
      const top = 0.29, bottom = z + 0.062;
      parts.rod.scale.z = Math.max(0.01, top - bottom); parts.rod.position.set(x, y, (top + bottom) / 2);
      parts.pipette.position.set(x, y, z + 0.034); parts.nozzle.position.set(x, y, z + 0.004);
      const has = !!getDisp().tip;
      parts.tip.visible = has; parts.tip.position.set(x, y, z - TIP_LEN / 2);
      const col = has ? liquidRGB(getDisp().tip.load) : null;
      parts.tipLiq.visible = !!col;
      if (col) { parts.tipLiq.material.color.setRGB(col[0] / 255, col[1] / 255, col[2] / 255); parts.tipLiq.position.set(x, y, z - TIP_LEN * 0.72); }
    }

    /* ---------------------------------------------------------------- colony picker (procedural) */
    const PK = { at: [0.8, 0.47, 0.12], dish: [-0.085, 0, 0.066], plate: [0.1, 0, 0.06], travel: 0.2 };   // picker on a 0.12 m base
    const pk = { head: [-0.085, 0.1, 0.2], flash: 0, dishMesh: null, picking: 0 };
    function buildPicker() {
      const g = tag(new T.Group(), "picker"); g.position.set(...PK.at); scene.add(g); dev.picker = g;
      tag(box([0.42, 0.34, PK.at[2]], [PK.at[0], PK.at[1], PK.at[2] / 2], "#627e88"), "picker");
      box([0.42, 0.34, 0.05], [0, 0, 0.025], "#5d717b", g);
      box([0.4, 0.32, 0.01], [0, 0, 0.055], "#c9d3d8", g);
      pk.light = box([0.13, 0.13, 0.004], [PK.dish[0], 0, 0.062], mat("#f4f7fb", { emissive: 0x9fb4c8, emissiveIntensity: 0.35 }), g);
      cyl(0.047, 0.012, [PK.dish[0], 0, 0.07], mat("#e6eef2", { transparent: true, opacity: 0.45 }), g, 48);
      pk.agar = cyl(0.045, 0.008, [PK.dish[0], 0, 0.068], mat("#e9c98a", { roughness: 0.6 }), g, 48);
      // nest for the run's plate (the arm places it here)
      box([0.136, 0.094, 0.003], [PK.plate[0], 0, 0.0585], "#8fa3ad", g);
      // XYZ gantry: two rails along x, a beam along y, a head with one picking pin
      // cantilever gantry: one rail at the back, so the arm can reach the plate nest from the front
      box([0.4, 0.016, 0.016], [0, 0.155, 0.27], "#3f5866", g); for (const x of [-0.19, 0.19]) box([0.016, 0.016, 0.22], [x, 0.155, 0.16], "#8da5ac", g);
      pk.beam = box([0.022, 0.33, 0.02], [0, 0, 0.27], "#3f5866", g);
      pk.carriage = box([0.04, 0.04, 0.03], [0, 0, 0.252], "#b6cbd0", g);
      pk.rod = box([0.008, 0.008, 1], [0, 0, 0.2], "#637e8a", g);
      pk.pin = cyl(0.0012, 0.03, [0, 0, 0.1], "#2f3a44", g, 8); pk.pin.rotation.x = 0;
      pk.carry = new T.Mesh(new T.SphereGeometry(0.0034, 14, 10), mat("#f6efdc", { emissive: 0x3a3424, roughness: 0.4 })); pk.carry.visible = false; g.add(pk.carry);
      pk.pin.geometry.rotateX(Math.PI / 2);
      // camera above the dish, on its own post
      box([0.012, 0.012, 0.3], [PK.dish[0] - 0.07, 0.13, 0.15], "#8da5ac", g);
      box([0.09, 0.012, 0.012], [PK.dish[0] - 0.03, 0.13, 0.3], "#8da5ac", g);
      pk.cam = box([0.04, 0.04, 0.05], [PK.dish[0], 0.11, 0.3], "#25313a", g);
      pk.lens = cyl(0.012, 0.012, [PK.dish[0], 0.11, 0.27], mat("#0d141a", { emissive: 0x000000 }), g, 20);
      // enclosure posts and roof frame
      for (const x of [-0.205, 0.205]) box([0.01, 0.01, 0.32], [x, 0.165, 0.21], "#a4bcc4", g);
      placePicker();
    }
    function placePicker() {
      if (!pk.beam) return;
      const [x, y, z] = pk.head;
      pk.beam.position.x = x; pk.carriage.position.set(x, y, 0.252);
      const top = 0.24, bottom = z + 0.03;
      pk.rod.scale.z = Math.max(0.01, top - bottom); pk.rod.position.set(x, y, (top + bottom) / 2);
      pk.pin.position.set(x, y, z + 0.015);
      if (pk.carry) { pk.carry.visible = !!pk.carrying; pk.carry.position.set(x, y, z - 0.0005); }
      pk.lens.material.emissive.setRGB(pk.flash, pk.flash, pk.flash);
      pk.light.material.emissiveIntensity = 0.35 + 0.8 * pk.flash;
    }
    function setDishImage(canvas, geo) {   // geo: {mmW, mmH, cxMm, cyMm} of the image relative to the dish centre
      if (!pk.agar) return;
      if (pk.dishMesh) pk.dishMesh.parent.remove(pk.dishMesh);
      const tex = new T.CanvasTexture(canvas);
      pk.dishCanvas = canvas; pk.dishTex = tex; pk.geo = geo;
      pk.dishOrig = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const m = new T.Mesh(new T.CircleGeometry(0.045, 64), new T.MeshBasicMaterial({ map: tex }));
      // CircleGeometry UVs span the circle's bounding square; scale them to the dish inside the image
      const uv = m.geometry.attributes.uv, pos = m.geometry.attributes.position;
      for (let i = 0; i < uv.count; i++) {
        const xm = pos.getX(i) * 1000, ym = pos.getY(i) * 1000;
        uv.setXY(i, (geo.cxPx + xm * geo.pxPerMm) / geo.w, 1 - (geo.cyPx - ym * geo.pxPerMm) / geo.h);
      }
      uv.needsUpdate = true;
      m.position.set(PK.dish[0], 0, 0.0725); dev.picker.add(m); pk.dishMesh = m;
      pk.agar.visible = false; render();
    }
    function markPicked(p) {      // the pin takes the colony: leave a small hole in the agar where it was
      if (!pk.dishCanvas || !p || p.px == null) return;
      const c = pk.dishCanvas.getContext("2d"), r = Math.max(2, (p.rMm || 1) * pk.geo.pxPerMm + 1);
      c.fillStyle = "rgba(196,158,92,1)"; c.beginPath(); c.arc(p.px, p.py, r, 0, 2 * Math.PI); c.fill();
      c.strokeStyle = "rgba(120,90,45,0.9)"; c.lineWidth = 1; c.stroke(); pk.dishTex.needsUpdate = true;
    }
    function restoreDish(picked) {
      if (!pk.dishCanvas) return;
      pk.dishCanvas.getContext("2d").putImageData(pk.dishOrig, 0, 0);
      for (let i = 0; i < picked; i++) markPicked(getPick(i));
      pk.dishTex.needsUpdate = true;
    }
    function pickerMove(x, y, z, dur) { let a; tw(dur, t => { if (!a) a = pk.head.slice(); const s = ss(t); pk.head = [lerp(a[0], x, s), lerp(a[1], y, s), lerp(a[2], z, s)]; }); }
    function wellAtPicker(w) {    // well centre in the picker's frame; the plate sits rotated by stationYaw + GPY
      const [r, c] = S.parseWell(w), yaw = stationYaw("picker") + GPY, x = (c - 5.5) * 0.009, y = (3.5 - r) * 0.009;
      return [PK.plate[0] + x * Math.cos(yaw) - y * Math.sin(yaw), PK.plate[1] + x * Math.sin(yaw) + y * Math.cos(yaw)];
    }
    // one pick: image the dish on the first pick, pin to the colony, then into the destination well
    function pickOne(ev, apply, fin) {
      const p = getPick ? getPick(ev.n) : null, [wx, wy] = wellAtPicker(ev.where), hi = PK.travel * 0.55;
      if (ev.n === 0) { pickerMove(PK.dish[0], 0.1, PK.travel, 300);
        tw(700, t => { pk.flash = Math.sin(Math.PI * t) * 0.9; }, () => { pk.flash = 0; }); }
      tw(1, () => {}, () => { pk.picking = ev.n + 1; });
      if (p) { const x = PK.dish[0] + p.xMm / 1000, y = p.yMm / 1000;
        pickerMove(x, y, hi, 380); pickerMove(x, y, 0.077, 180);
        tw(120, () => {}, () => { pk.carrying = true; markPicked(p); });
        pickerMove(x, y, hi, 160); }
      pickerMove(wx, wy, hi, 420); pickerMove(wx, wy, 0.074, 180);
      tw(120, () => {}, () => { pk.carrying = false; apply(); });
      pickerMove(wx, wy, hi, 100);
      tw(1, () => {}, () => { pk.picking = 0; fin(); });
    }

    /* ---------------------------------------------------------------- load everything */
    const ready = (async () => {
      [L, chain, D] = await Promise.all(["layout.json", "pf400_chain.json", "devices.json"].map(loadJson));
      const o = L.ot2.position; ot2.position.set(o[0], o[1], o[2] + LIFT);
      tag(box([0.6, 0.55, 0.08 + LIFT], [0.67, -0.55, (0.08 + LIFT) / 2], "#627e88"), "lh");
      tag(box([0.24, 0.54, 0.08 + LIFT], [-0.4, 0.53, (0.08 + LIFT) / 2], "#627e88"), "reader");
      for (const x of [-0.304, 0.304]) for (const y of [-0.277, 0.277]) box([0.014, 0.014, 0.64], [x, y, 0.32], "#a4bcc4", ot2);
      box([0.624, 0.018, 0.035], [0, -0.277, 0.625], "#a4bcc4", ot2); box([0.624, 0.018, 0.035], [0, 0.277, 0.625], "#a4bcc4", ot2);
      buildDeckLabware();
      plate = buildPlate();
      trayGroup = tag(new T.Group(), "reader"); scene.add(trayGroup);
      box([0.146, 0.104, 0.006], [0, 0, -0.003], "#405969", trayGroup);
      for (const s of [-1, 1]) box([0.003, 0.102, 0.009], [s * 0.0715, 0, 0.0015], "#83a7ad", trayGroup);
      buildPicker();
      const files = [
        ["ot2_deck.glb", "#c9d2d8"], ["ot2_rail.glb", "#8796a0"], ["hidex_body.glb", "#abc8d5"], ["hidex_door.glb", "#7f9fb0"],
        ["sealer_frame.glb", "#b9c6cc"], ["sealer_tray.glb", "#6c7e88"], ["sealer_door.glb", "#87a0ad"],
        ["xpeel_frame.glb", "#c3cfd4"], ["xpeel_tray.glb", "#6c7e88"], ["biometra_base.glb", "#d3dbe0"], ["biometra_lid.glb", "#9eb2bd"],
        ...Object.values(chain.links).map(f => [f, /column|carriage|rail_base/.test(f) ? "#4f5b66" : /finger/.test(f) ? "#2f3a44" : "#dde3e7"]),
      ];
      const glbs = {};
      await Promise.all(files.map(([f, c]) => loadGlb(f, c).then(s => { glbs[f] = s; })));
      ot2.add(glbs["ot2_deck.glb"], glbs["ot2_rail.glb"]);
      const devGroup = (key, name, lift) => {
        const d = L.hidex && key === "hidex_reader" ? L.hidex : D.devices[key];
        const g = tag(new T.Group(), name); g.position.set(d.position[0], d.position[1], d.position[2] + (lift || 0));
        const q = d.quaternion_wxyz; g.quaternion.set(q[1], q[2], q[3], q[0]); scene.add(g); dev[name] = g; return [g, d];
      };
      const hinge = (part, spec) => { const grp = new T.Group(); grp.add(part); grp.userData.hinge = spec; return grp; };
      let [g, d] = devGroup("hidex_reader", "reader", LIFT);
      g.add(glbs["hidex_body.glb"]); dev.readerDoor = hinge(glbs["hidex_door.glb"], d.door); g.add(dev.readerDoor);
      dev.led = box([0.012, 0.004, 0.006], [0.07, -0.27, 0.11], mat("#1b2a33", { emissive: 0x000000 }), g);
      const riser = (key, name, w, dpt, cx, cy) => tag(box([w, dpt, RISER[key]], [D.devices[key].position[0] + cx, D.devices[key].position[1] + cy, RISER[key] / 2], "#627e88"), name);
      riser("a4s_sealer", "sealer", 0.25, 0.65, 0.006, -0.042); riser("xpeel", "peeler", 0.39, 0.66, 0.003, 0.053); riser("biometra", "thermo", 0.22, 0.28, 0, 0.002);
      [g, d] = devGroup("a4s_sealer", "sealer", RISER.a4s_sealer);
      g.add(glbs["sealer_frame.glb"]); dev.sealerTray = new T.Group(); dev.sealerTray.add(glbs["sealer_tray.glb"]); g.add(dev.sealerTray);
      dev.sealerDoor = hinge(glbs["sealer_door.glb"], d.door); g.add(dev.sealerDoor);
      dev.sealerHeat = box([0.1, 0.07, 0.004], [0, -0.12, 0.17], mat("#3a2020", { emissive: 0x000000 }), g);
      [g, d] = devGroup("xpeel", "peeler", RISER.xpeel);
      g.add(glbs["xpeel_frame.glb"]); dev.peelerTray = new T.Group(); dev.peelerTray.add(glbs["xpeel_tray.glb"]); g.add(dev.peelerTray);
      [g, d] = devGroup("biometra", "thermo", RISER.biometra);
      g.add(glbs["biometra_base.glb"]); dev.thermoLid = hinge(glbs["biometra_lid.glb"], d.lid); g.add(dev.thermoLid);
      dev.thermoLed = box([0.03, 0.004, 0.012], [0, -0.135, 0.12], mat("#1b2a33", { emissive: 0x000000 }), g);
      for (const [name, f] of Object.entries(chain.links)) { linkObj[name] = new T.Group(); linkObj[name].add(glbs[f]); }
      for (const jt of chain.joints) {
        const fixed = new T.Group(); fixed.position.set(...jt.xyz); fixed.rotation.set(jt.rpy[0], jt.rpy[1], jt.rpy[2], "ZYX");
        const move = new T.Group(); fixed.add(move); move.add(linkObj[jt.child]);
        linkObj[jt.parent].add(fixed); jointMove[jt.name] = move;
      }
      scene.add(tag(linkObj[chain.root], "arm"));
      snap();
    })();

    /* ---------------------------------------------------------------- state -> scene */
    function setHinge(grp, open) {
      if (!grp) return;
      const d = grp.userData.hinge, q = new T.Quaternion().setFromAxisAngle(V(...d.axis), d.openAngleDeg * Math.PI / 180 * open);
      const pivot = V(...d.pivot); grp.quaternion.copy(q); grp.position.copy(pivot.clone().sub(pivot.clone().applyQuaternion(q)));
    }
    function placeDevices() {
      if (!plate) return;
      let p, yaw;
      if (plateOwner === "gripper") { p = gripPoint(armJ); yaw = armJ.J2 + armJ.J3 + armJ.J4 + GPY; }
      else { p = stationPoint(plateOwner); yaw = stationYaw(plateOwner) + GPY; }
      plate.position.set(...p); plate.rotation.set(0, 0, yaw);
      trayGroup.position.set(...stationPoint("reader")); trayGroup.rotation.set(0, 0, stationYaw("reader") + GPY);
      setHinge(dev.readerDoor, open.reader);
      if (dev.sealerTray) { dev.sealerTray.position.set(0, TRAY.sealer.dist * open.sealer, 0); setHinge(dev.sealerDoor, open.sealer); }
      if (dev.peelerTray) dev.peelerTray.position.set(0, TRAY.peeler.dist * open.peeler, 0);
      setHinge(dev.thermoLid, lidOpen);
    }
    function paintWells() {
      const d = getDisp(), night = getLight() === "blue";
      S.allWells().forEach((w, i) => {
        const l = d.plate[w], m = wellMats[i], mesh = liquidMeshes[i];
        const v = l ? S.total(l) : 0;
        mesh.visible = v > 0;
        if (!v) return;
        const r = 0.0033 * Math.sqrt(Math.min(v, 100) / 100); mesh.scale.set(Math.max(r, 0.0012), 1, Math.max(r, 0.0012));
        if (night) { const g = glowLevel(l); m.color.setRGB(0.05, 0.08, 0.1); m.emissive.setRGB(0.25 * g + 0.02, g, 0.35 * g + 0.02); }
        else { const c = liquidRGB(l); m.color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255); m.emissive.setRGB(0, 0, 0); }
      });
      const used = new Set(d.tips_used);
      for (const t in tipMeshes) tipMeshes[t].visible = !used.has(t);
      const dropped = d.tips_dropped || 0;
      wasteTips.forEach((m, i) => { m.visible = i < dropped; });
      seal.visible = !!d.sealed;
      if (parts.lanes) parts.lanes.fluorescein.material.emissive.setRGB(night ? 0.3 : 0, night ? 1 : 0, night ? 0.4 : 0);
    }
    function applyTheme() {
      const night = getLight() === "blue";
      scene.background = new T.Color(night ? "#060b12" : (css("--stage") || css("--bg") || "#eef1f3"));
      amb.intensity = night ? 0.08 : 0.3; hemi.intensity = night ? 0.1 : 0.55; sun.intensity = night ? 0.18 : 0.95; fill.intensity = night ? 0.06 : 0.3;
    }
    function followCam() {
      const w = V(...head.p).add(ot2.position);
      camera.position.set(w.x + 0.02, w.y - 0.17, w.z + 0.12); camera.lookAt(w.x, w.y + 0.04, w.z - 0.16);
    }
    function render() {
      if (!L) { renderer.render(scene, camera); return; }
      const d = getDisp(), light = getLight();
      if (d !== dispSeen || light !== lightSeen) { dispSeen = d; lightSeen = light; paintWells(); applyTheme(); }
      if (chain && armJ) setArm(armJ);
      placeHead(); placeDevices(); placePicker();
      if (camMode === "pipette") followCam();
      if (dev.led) dev.led.material.emissive.setRGB(scanning ? 0.2 : 0, scanning ? 0.5 + 0.5 * Math.sin(scanning * 40) : 0, scanning ? 1 : 0);
      if (dev.sealerHeat) dev.sealerHeat.material.emissive.setRGB(heating, heating * 0.25, 0);
      if (dev.thermoLed) dev.thermoLed.material.emissive.setRGB(thermoText === "idle" ? 0 : 1, thermoText === "idle" ? 0 : 0.45, 0);
      renderer.render(scene, camera);
      labels();
    }
    function snap() {
      if (!L) return;
      const d = getDisp();
      plateOwner = d.plate_at;
      for (const k in open) open[k] = d.plate_at === k ? 1 : 0;
      lidOpen = 1; scanning = 0; heating = 0; armPhase = "parked"; thermoText = "idle";
      setArm(fold(pickPose(plateOwner)));
      head.p = [0, 0.05, NOZZLE_TRAVEL];
      pk.carrying = false; pk.picking = 0; pk.head = [PK.dish[0], 0.1, PK.travel];
      if (getPick) restoreDish(Object.values(d.plate).filter(l => l.cells > 0).length);
      dispSeen = null; render();
    }

    /* ---------------------------------------------------------------- labels (click to inspect) */
    const lab = {};
    let activeDev = null, hoverDev = null;    // labels: only the working instrument and the one under the pointer
    const DEV_OF = { tips: "lh", reservoir: "lh", plate: "lh", trash: "lh", arm: "arm", picker: "picker", sealer: "sealer", peeler: "peeler", thermocycler: "thermo", reader: "reader" };
    const LABELS = () => ({
      lh: [[0.67, -0.86, 0.14], "OT-2 liquid handler"],
      arm: [[0.02, -0.06, 1.42], `PF400 arm · ${armPhase}`],
      reader: [[-0.4, 0.86, 0.36], `Hidex reader · ${scanning ? "measuring" : open.reader > 0.05 ? "tray open" : "idle"}`],
      sealer: [[0.06, -0.98, 0.45], `Sealer · ${heating ? "sealing" : open.sealer > 0.05 ? "tray open" : "idle"}`],
      peeler: [[-0.4, -0.93, 0.4], `Peeler · ${open.peeler > 0.05 ? "tray open" : "idle"}`],
      thermo: [[0.16, 0.6, 0.25], `Thermocycler · ${thermoText}`],
      picker: [[0.8, 0.68, 0.48], `Colony picker · ${pk.picking ? "picking " + pk.picking : "idle"}`],
    });
    function labels() {
      const bx = el.getBoundingClientRect(), items = LABELS();
      for (const k in items) {
        if (!lab[k]) {
          lab[k] = document.createElement("button"); lab[k].type = "button"; lab[k].className = "lab3d"; el.appendChild(lab[k]);
          lab[k].addEventListener("click", () => onPick && onPick(k));
        }
        const p = V(...items[k][0]).project(camera);
        const vis = (k === activeDev || k === hoverDev) && p.z < 1 && Math.abs(p.x) < 1.02 && Math.abs(p.y) < 1.02 && camMode !== "pipette";
        lab[k].hidden = !vis; lab[k].textContent = items[k][1];
        lab[k].style.left = ((p.x + 1) / 2 * bx.width) + "px"; lab[k].style.top = ((1 - p.y) / 2 * bx.height) + "px";
      }
    }

    /* ---------------------------------------------------------------- click to inspect */
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    let down = null;
    renderer.domElement.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; });
    let hoverT = 0;
    renderer.domElement.addEventListener("pointermove", e => {
      const now = performance.now(); if (now - hoverT < 90) return; hoverT = now;
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      ray.setFromCamera(ndc, camera);
      let found = null;
      for (const hit of ray.intersectObjects(scene.children, true)) { let o = hit.object; while (o && !o.userData.device) o = o.parent; if (o) { found = o.userData.device; break; } }
      renderer.domElement.style.cursor = found ? "pointer" : "";
      if (found !== hoverDev) { hoverDev = found === "plate" ? null : found; render(); }
    });
    renderer.domElement.addEventListener("pointerleave", () => { hoverDev = null; render(); });
    renderer.domElement.addEventListener("pointerup", e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      ray.setFromCamera(ndc, camera);
      for (const hit of ray.intersectObjects(scene.children, true)) {
        let o = hit.object; while (o && !o.userData.device) o = o.parent;
        if (o) { onPick && onPick(o.userData.device); return; }
      }
    });

    /* ---------------------------------------------------------------- event animations */
    function headTo(x, y, z, dur) {
      let a; tw(dur, t => { if (!a) a = head.p.slice(); const s = ss(t); head.p = [lerp(a[0], x, s), lerp(a[1], y, s), lerp(a[2], z, s)]; });
    }
    function travelTo(x, y, zDown, apply, fin) {
      headTo(head.p[0], head.p[1], NOZZLE_TRAVEL, 160);
      headTo(x, y, NOZZLE_TRAVEL, 520);
      headTo(x, y, zDown, 260);
      tw(140, () => {}, apply);
      headTo(x, y, NOZZLE_TRAVEL, 220);
      tw(1, () => {}, fin);
    }
    function wellLocal(w) {   // plate at the deck nest, yaw 0 there (stationYaw + GPY = 0)
      const [r, c] = S.parseWell(w), p = stationPoint("deck"), o = L.ot2.position;
      return [p[0] - o[0] + (c - 5.5) * 0.009, p[1] - o[1] + (3.5 - r) * 0.009];
    }
    function trayCycle(st, workMs, during, apply, fin) {
      const k = st;
      tw(450, t => { open[k] = 1 - ss(t); });
      tw(workMs, during, apply);
      tw(450, t => { open[k] = ss(t); }, fin);
    }
    function queueEvent(ev, apply, fin) {
      if (!L) { apply(); fin(); return; }
      if (DEV_OF[ev.target]) activeDev = DEV_OF[ev.target];
      if (ev.kind === "error") { tw(900, t => { parts.pipette.material.emissive.setRGB(0.8 * (1 - t), 0, 0); }, () => { parts.pipette.material.emissive.setRGB(0, 0, 0); fin(); }); return; }
      if (ev.target === "tips") { const [r, c] = S.parseWell(ev.where);
        return travelTo(L.tip_rack_slot[0] + (c - 5.5) * 0.009, L.tip_rack_slot[1] + (3.5 - r) * 0.009, SLOT_Z + 0.072, apply, fin); }
      if (ev.target === "reservoir") { const i = S.STOCKS.indexOf(ev.where), n = S.STOCKS.length;
        return travelTo(L.reservoir_slot[0] + (i - (n - 1) / 2) * 0.124 / n, L.reservoir_slot[1], SLOT_Z + 0.008 + TIP_LEN, apply, fin); }
      if (ev.target === "plate") { const [x, y] = wellLocal(ev.where); return travelTo(x, y, stationPoint("deck")[2] - ot2.position.z + 0.006 + TIP_LEN, apply, fin); }
      if (ev.target === "trash") return travelTo(L.waste_slot[0], L.waste_slot[1], SLOT_Z + 0.075 + TIP_LEN, apply, fin);
      if (ev.target === "arm") return armMove(ev.frm, ev.where, apply, fin);
      if (ev.target === "reader") return trayCycle("reader", 1100, t => { scanning = t || 0.001; }, () => { scanning = 0; apply(); }, fin);
      if (ev.target === "sealer") return trayCycle("sealer", 1000, t => { heating = Math.sin(Math.PI * t); }, () => { heating = 0; apply(); }, fin);
      if (ev.target === "peeler") return trayCycle("peeler", 800, () => {}, apply, fin);
      if (ev.target === "picker") return pickOne(ev, apply, fin);
      if (ev.target === "arm" && ev.where === "picker" && getPick) restoreDish(0);
      if (ev.target === "thermocycler") {
        tw(500, t => { lidOpen = 1 - ss(t); });
        tw(1600, t => { const temp = t < 0.25 ? lerp(25, ev.temp, t / 0.25) : t > 0.85 ? lerp(ev.temp, 25, (t - 0.85) / 0.15) : ev.temp;
          thermoText = `${Math.round(temp)} °C`; }, () => { thermoText = "idle"; apply(); });
        tw(500, t => { lidOpen = ss(t); }, fin);
        return;
      }
      tw(400, () => {}, () => { apply(); fin(); });
    }
    // OBF motion.ts robotFrame(): 12 stops, plate owner switches at 0.27 and 0.84; trays close after a pick
    function armMove(src, dst, apply, fin) {
      headTo(0, -0.12, NOZZLE_TRAVEL, 300);          // park the gantry
      if (src === "picker" || dst === "picker") pickerMove(PK.dish[0], 0.1, PK.travel, 300);   // park the picker head over the dish
      const a = pickPose(src), b = pickPose(dst), cA = Object.assign({}, a, { J5: CLOSED }), cB = Object.assign({}, b, { J5: CLOSED });
      const stops = [[0, fold(a), "open access"], [0.12, raised(a), "approach source"], [0.22, a, "lower to plate"], [0.27, cA, "close gripper"],
        [0.38, raised(cA), "lift plate"], [0.47, fold(cA), "fold arm"], [0.62, fold(cB), "move along rail"], [0.73, raised(cB), "extend to destination"],
        [0.84, cB, "lower plate"], [0.89, b, "release plate"], [0.96, raised(b), "retract"], [1, fold(b), "park arm"]];
      const start = Object.assign({}, armJ), o0 = Object.assign({}, open);
      if (o0[src] !== undefined) o0[src] = 1;
      tw(500, t => { setArm(mixJ(start, fold(a), t)); armPhase = "travel"; if (open[src] !== undefined) open[src] = Math.max(open[src], ss(t)); });
      tw(4600, t => {
        let i = stops.findIndex(s => s[0] > t); if (i < 0) i = stops.length - 1;
        const cur = stops[i], prev = stops[Math.max(0, i - 1)];
        setArm(mixJ(prev[1], cur[1], cur[0] === prev[0] ? 1 : (t - prev[0]) / (cur[0] - prev[0])));
        armPhase = cur[2];
        plateOwner = t < 0.27 ? src : t < 0.84 ? "gripper" : dst;
        if (open[src] !== undefined) open[src] = 1 - ss(clamp01((t - 0.47) / 0.15));
        if (open[dst] !== undefined) open[dst] = Math.max(o0[dst] || 0, ss(clamp01((t - 0.5) / 0.2)));
      }, () => { apply(); });
      tw(1, () => { armPhase = "parked"; }, fin);
    }

    function resize() {
      const w = el.clientWidth || 800, h = el.clientHeight || 450;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
    }
    setCam("cell", true);
    return {
      ready, queueEvent, snap, render, resize, setCam, refresh: () => { dispSeen = null; render(); },
      armState: () => ({ joints: armJ, phase: armPhase }),
      camPose: (pos, target) => { camMode = 'custom'; controls.enabled = true; camera.position.set(...pos); controls.target.set(...target); controls.update(); render(); },
      picker: { setDishImage },
      debug: { stationPoint, wellLocal, ot2, get plate() { return plate; }, gripPoint, pickPose },
    };
  }
  window.Bench3D = { create };
})();
