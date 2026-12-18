import type {
  DiagnosticIssue,
  SecretLeakPath,
  GazeReport,
} from '../core/types.js';
import { type FleshWebGLController, mountFleshWebGL } from './flesh-webgl.js';
import { HorrorAudioEngine } from './horror-audio.js';

export interface EyeballHoverInfo {
  screenX: number;
  screenY: number;
  title: string;
  detail: string;
  hint: string;
}

export interface HorrorStageCallbacks {
  onHoverEye: (info: EyeballHoverInfo | null) => void;
  onDestroyLeak: (leak: SecretLeakPath) => void;
  onDestroyIssue: (issue: DiagnosticIssue) => void;
  onInspectFile: (filePath: string) => void;
}

export interface HorrorStageController {
  updateReport: (report: GazeReport, lang: 'en' | 'zh', triggerOutbreak?: boolean) => void;
  retriggerOutbreak: () => void;
  setAudioEnabled: (enabled: boolean) => void;
  destroy: () => void;
}

interface PressedEyeball {
  id: string;
  groupKey: string;
  isParasiteBud: boolean;
  leak: SecretLeakPath | null;
  issue: DiagnosticIssue | null;
  /** Normalized screen position (0.10 .. 0.90) */
  u: number;
  v: number;
  baseRadius: number;
  /** Delayed spawn timestamp so eyes rip out of the flesh one after another! */
  spawnDelaySec: number;
  /** 0 = buried in flesh, 1 = slammed flat against monitor glass */
  emergence: number;
  slammedGlass: boolean;
  /** Current gaze offset (-1 .. 1) */
  lookX: number;
  lookY: number;
  targetLookX: number;
  targetLookY: number;
  saccadeTimer: number;
  rollAngle: number;
  rupturing: boolean;
  ruptureProgress: number;
}

interface GlassBloodDrip {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  trailLen: number;
  alpha: number;
  onGlass: boolean;
}

// Hand-composed claustrophobic foreground clusters so giant & satellite eyes crowd the entire glass!
const ALPHA_SLOTS = [
  { u: 0.50, v: 0.47, r: 126 },
  { u: 0.25, v: 0.39, r: 108 },
  { u: 0.75, v: 0.42, r: 112 },
  { u: 0.37, v: 0.74, r: 98 },
  { u: 0.66, v: 0.73, r: 96 },
];

const SECONDARY_SLOTS = [
  { u: 0.14, v: 0.65, r: 74 },
  { u: 0.86, v: 0.67, r: 76 },
  { u: 0.61, v: 0.21, r: 70 },
  { u: 0.35, v: 0.19, r: 66 },
  { u: 0.14, v: 0.23, r: 62 },
  { u: 0.86, v: 0.21, r: 64 },
  { u: 0.51, v: 0.82, r: 68 },
  { u: 0.24, v: 0.85, r: 58 },
  { u: 0.79, v: 0.85, r: 60 },
];

export function mountEldritchHorrorStage(
  webglCanvas: HTMLCanvasElement,
  fgCanvas: HTMLCanvasElement,
  initialReport: GazeReport,
  initialLang: 'en' | 'zh',
  callbacks: HorrorStageCallbacks
): HorrorStageController {
  let report = initialReport;
  let lang = initialLang;
  let destroyed = false;
  let rafId = 0;

  const audio = new HorrorAudioEngine();
  const webgl: FleshWebGLController | null = mountFleshWebGL(
    webglCanvas,
    './assets/eldritch-scene.jpg',
    './assets/eldritch-flesh.jpg'
  );

  const ctx = fgCanvas.getContext('2d')!;
  const eyeImg = new Image();
  let eyeLoaded = false;
  eyeImg.onload = () => {
    eyeLoaded = true;
  };
  eyeImg.src = './assets/eldritch-eyeball.jpg';

  // Fallback bg if WebGL unavailable
  const fallbackSceneImg = new Image();
  fallbackSceneImg.src = './assets/eldritch-scene.jpg';

  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  let scaleFactor = 1;

  function resizeAll() {
    viewW = window.innerWidth;
    viewH = window.innerHeight;
    scaleFactor = Math.min(1.32, Math.max(0.72, Math.min(viewW, viewH) / 900));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fgCanvas.width = Math.max(1, Math.floor(viewW * dpr));
    fgCanvas.height = Math.max(1, Math.floor(viewH * dpr));
    fgCanvas.style.width = `${viewW}px`;
    fgCanvas.style.height = `${viewH}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    webgl?.resize();
  }
  resizeAll();
  window.addEventListener('resize', resizeAll);

  // Horror Timing & Infestation Physics
  let timeSec = 0;
  let outbreakElapsed = 0;
  let calmDelaySec = 0.85; // 0.85s deceptive calm oil painting before sudden violent eruption!
  let outbreakRoarPlayed = false;
  let pendingFirstGestureRoar = false;

  let currentInfestation = 0;
  let targetInfestation = 0;
  let shock = 0;
  let prevBeatGate = false;

  let eyeballs: PressedEyeball[] = [];
  const drips: GlassBloodDrip[] = [];
  const slashTrail: Array<{ x: number; y: number; life: number }> = [];

  // Mouse & Fourth-Wall Stare Tracking
  let mouseX = viewW * 0.5;
  let mouseY = viewH * 0.5;
  let prevMouseX = mouseX;
  let prevMouseY = mouseY;
  let lastMouseMoveTime = -10;
  let isSlashing = false;
  let downPos = { x: 0, y: 0 };

  function computeTargetInfestation(rep: GazeReport): number {
    const leakN = rep.leaks.length;
    const otherIssuesN = countUniqueNonLeakVars(rep);
    if (leakN === 0 && otherIssuesN === 0) return 0;
    // Whenever ANY secret leak occurs, writhing crimson flesh engulfs the ENTIRE screen!
    if (leakN >= 2) return 1.0;
    if (leakN === 1) return 0.94;
    return Math.min(0.88, 0.58 + otherIssuesN * 0.12);
  }

  function countUniqueNonLeakVars(rep: GazeReport): number {
    const s = new Set<string>();
    for (const i of rep.issues) {
      if (
        i.code !== 'CLIENT_SECRET_LEAK' &&
        i.code !== 'PUBLIC_PREFIX_SECRET' &&
        i.code !== 'SERVER_ONLY_VIOLATION'
      ) {
        s.add(i.envName);
      }
    }
    return s.size;
  }

  function buildEyeballsFromReport(rep: GazeReport, staggered: boolean) {
    const nextEyes: PressedEyeball[] = [];
    const oldMap = new Map(
      eyeballs.filter((e) => !e.rupturing).map((e) => [e.id, e])
    );

    let spawnOrder = 0;

    // 1. Giant Alpha Eyeballs (+ Clustered Parasitic Bud Eyes!) for every Client Secret Leak!
    rep.leaks.forEach((lk, idx) => {
      const slot = ALPHA_SLOTS[idx % ALPHA_SLOTS.length]!;
      const groupKey = `leak:${lk.id}:${lk.envName}`;
      const mainId = `${groupKey}:main`;
      const existing = oldMap.get(mainId);

      if (existing && !staggered) {
        existing.leak = lk;
        nextEyes.push(existing);
      } else {
        nextEyes.push({
          id: mainId,
          groupKey,
          isParasiteBud: false,
          leak: lk,
          issue: null,
          u: slot.u,
          v: slot.v,
          baseRadius: slot.r,
          spawnDelaySec: staggered ? 0.32 + spawnOrder * 0.16 : 0.05,
          emergence: staggered ? 0 : 1,
          slammedGlass: !staggered,
          lookX: 0,
          lookY: 0,
          targetLookX: 0,
          targetLookY: 0,
          saccadeTimer: Math.random() * 20,
          rollAngle: (idx - 1) * 0.12,
          rupturing: false,
          ruptureProgress: 0,
        });
        spawnOrder++;
      }

      // Add tight parasitic eye-buds sprouting around each Alpha socket (even 1 leak spawns a horrifying swarm!)
      const budOffsets =
        rep.leaks.length === 1
          ? [
              { du: -0.095, dv: 0.072, rScale: 0.48 },
              { du: 0.098, dv: -0.068, rScale: 0.44 },
              { du: -0.22, dv: -0.14, rScale: 0.62 },
              { du: 0.23, dv: 0.15, rScale: 0.58 },
            ]
          : [
              { du: -0.088, dv: 0.072, rScale: 0.46 },
              { du: 0.092, dv: -0.066, rScale: 0.40 },
              { du: 0.078, dv: 0.086, rScale: 0.34 },
            ];
      budOffsets.forEach((bo, bIdx) => {
        const budId = `${groupKey}:bud:${bIdx}`;
        const prevBud = oldMap.get(budId);
        if (prevBud && !staggered) {
          prevBud.leak = lk;
          nextEyes.push(prevBud);
        } else {
          nextEyes.push({
            id: budId,
            groupKey,
            isParasiteBud: true,
            leak: lk,
            issue: null,
            u: Math.min(0.92, Math.max(0.08, slot.u + bo.du)),
            v: Math.min(0.90, Math.max(0.10, slot.v + bo.dv)),
            baseRadius: slot.r * bo.rScale,
            spawnDelaySec: staggered ? 0.48 + spawnOrder * 0.12 : 0.08,
            emergence: staggered ? 0 : 1,
            slammedGlass: !staggered,
            lookX: 0,
            lookY: 0,
            targetLookX: 0,
            targetLookY: 0,
            saccadeTimer: Math.random() * 25,
            rollAngle: (bIdx === 0 ? -0.35 : 0.42),
            rupturing: false,
            ruptureProgress: 0,
          });
          spawnOrder++;
        }
      });
    });

    // 2. Medium Foreground Eyeballs for every Unique Drift / Typo / Zombie Issue!
    const nonLeakIssues = rep.issues.filter(
      (i) =>
        i.code !== 'CLIENT_SECRET_LEAK' &&
        i.code !== 'PUBLIC_PREFIX_SECRET' &&
        i.code !== 'SERVER_ONLY_VIOLATION'
    );
    const seenIssueVars = new Set<string>();
    let secIdx = 0;

    for (const iss of nonLeakIssues) {
      if (seenIssueVars.has(iss.envName)) continue;
      seenIssueVars.add(iss.envName);
      const slot = SECONDARY_SLOTS[secIdx % SECONDARY_SLOTS.length]!;
      secIdx++;

      const groupKey = `iss:${iss.envName}`;
      const eyeId = `${groupKey}:main`;
      const prev = oldMap.get(eyeId);
      if (prev && !staggered) {
        prev.issue = iss;
        nextEyes.push(prev);
      } else {
        nextEyes.push({
          id: eyeId,
          groupKey,
          isParasiteBud: false,
          leak: null,
          issue: iss,
          u: slot.u,
          v: slot.v,
          baseRadius: slot.r,
          spawnDelaySec: staggered ? 0.45 + spawnOrder * 0.13 : 0.06,
          emergence: staggered ? 0 : 1,
          slammedGlass: !staggered,
          lookX: 0,
          lookY: 0,
          targetLookX: 0,
          targetLookY: 0,
          saccadeTimer: Math.random() * 24,
          rollAngle: (secIdx % 3 - 1) * 0.18,
          rupturing: false,
          ruptureProgress: 0,
        });
        spawnOrder++;
      }
    }

    // Keep any currently rupturing eyeballs alive until their burst animation finishes
    for (const e of eyeballs) {
      if (e.rupturing) nextEyes.push(e);
    }

    eyeballs = nextEyes;
    targetInfestation = computeTargetInfestation(rep);
  }

  function triggerFullOutbreakSequence() {
    outbreakElapsed = 0;
    calmDelaySec = 0.78;
    currentInfestation = 0;
    outbreakRoarPlayed = false;
    buildEyeballsFromReport(report, true);
  }

  // Start with dramatic sudden outbreak if initial report has problems!
  if (computeTargetInfestation(report) > 0) {
    triggerFullOutbreakSequence();
  } else {
    buildEyeballsFromReport(report, false);
  }

  function spawnBloodSplatterOnGlass(x: number, y: number, count: number) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 9.5;
      const sticksToGlass = i % 3 === 0;
      drips.push({
        x: x + (Math.random() - 0.5) * 26,
        y: y + (Math.random() - 0.5) * 26,
        vx: sticksToGlass ? (Math.random() - 0.5) * 0.6 : Math.cos(ang) * spd,
        vy: sticksToGlass ? 0.35 + Math.random() * 0.9 : Math.sin(ang) * spd,
        r: sticksToGlass ? 3.5 + Math.random() * 7.5 : 2 + Math.random() * 4.5,
        trailLen: 0,
        alpha: 0.94,
        onGlass: sticksToGlass,
      });
    }
  }

  // ==========================================================================
  // Foreground Tangled Muscle Sinews & Pressed-Against-Glass Eyeball Rendering
  // ==========================================================================

  function drawEntangledForegroundSinews(heartbeat: number) {
    if (currentInfestation < 0.08) return;

    const activeEyes = eyeballs.filter((e) => e.emergence > 0.08 && !e.rupturing);
    ctx.save();

    // 1. Thick pulsing arterial cords anchoring every eyeball to screen edges & each other!
    for (let i = 0; i < activeEyes.length; i++) {
      const a = activeEyes[i]!;
      const ax = a.u * viewW;
      const ay = a.v * viewH;

      // Anchor 2 taut fleshy tendons from each main eyeball outward to nearest screen border
      if (!a.isParasiteBud) {
        const edgeX = a.u < 0.5 ? -30 : viewW + 30;
        const edgeY = a.v < 0.5 ? -30 : viewH + 30;
        drawWetFleshTendon(ax, ay, edgeX, ay + (a.v - 0.5) * 180, 14 * scaleFactor * a.emergence, heartbeat, i);
        drawWetFleshTendon(ax, ay, ax + (a.u - 0.5) * 190, edgeY, 11 * scaleFactor * a.emergence, heartbeat, i + 7);
      }

      // Connect neighboring eyeballs with stretched glistening viscous strands!
      for (let j = i + 1; j < activeEyes.length; j++) {
        const b = activeEyes[j]!;
        const bx = b.u * viewW;
        const by = b.v * viewH;
        const dist = Math.hypot(bx - ax, by - ay);
        if (dist < 340 * scaleFactor) {
          const strength = Math.min(a.emergence, b.emergence) * (1 - dist / (340 * scaleFactor));
          drawWetFleshTendon(
            ax,
            ay,
            bx,
            by,
            (4 + strength * 12) * scaleFactor,
            heartbeat,
            i * 13 + j
          );
        }
      }
    }

    ctx.restore();
  }

  function drawWetFleshTendon(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    thickness: number,
    heartbeat: number,
    seed: number
  ) {
    if (thickness < 0.8) return;
    const midX = (x1 + x2) * 0.5;
    const midY = (y1 + y2) * 0.5;
    // Writhing violent spasm offset
    const spasm =
      Math.sin(timeSec * 8.5 + seed) * (10 + shock * 28) +
      Math.cos(timeSec * 14.0 + seed * 1.7) * 4;
    const sagY = 22 + heartbeat * 10;

    const cx = midX + spasm;
    const cy = midY + sagY;

    // Dark oxblood base cord
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.strokeStyle = 'rgba(34, 5, 6, 0.88)';
    ctx.lineWidth = thickness * (1 + heartbeat * 0.14);
    ctx.lineCap = 'round';
    ctx.stroke();

    // Wet arterial crimson core
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.strokeStyle = 'rgba(118, 18, 20, 0.82)';
    ctx.lineWidth = thickness * 0.58;
    ctx.stroke();

    // Glistening wet mucus specular highlight thread
    ctx.beginPath();
    ctx.moveTo(x1, y1 - thickness * 0.15);
    ctx.quadraticCurveTo(cx, cy - thickness * 0.18, x2, y2 - thickness * 0.15);
    ctx.strokeStyle = `rgba(226, 152, 146, ${(0.28 + heartbeat * 0.25).toFixed(2)})`;
    ctx.lineWidth = Math.max(1, thickness * 0.16);
    ctx.stroke();
  }

  function updateAndDrawPressedEyeballs(heartbeat: number) {
    const staringStraightAtUser = timeSec - lastMouseMoveTime > 0.45;

    // Sort smaller parasite buds behind giant alpha eyeballs
    const ordered = eyeballs
      .slice()
      .sort((a, b) => a.baseRadius - b.baseRadius);

    for (const eye of ordered) {
      if (eye.rupturing) {
        eye.ruptureProgress += 0.075;
        if (eye.ruptureProgress >= 1) {
          const idx = eyeballs.indexOf(eye);
          if (idx >= 0) eyeballs.splice(idx, 1);
          continue;
        }
      } else {
        const activeTime = outbreakElapsed - calmDelaySec - eye.spawnDelaySec;
        if (activeTime <= 0) continue;

        // Violent elastic overshoot as the eyeball rips out of the meat and SLAMS flat against the glass!
        const prevEm = eye.emergence;
        const raw = Math.min(1, activeTime / 0.26);
        // Overshoot curve peaking at 1.18 before squishing to 1.0 against the glass!
        eye.emergence =
          raw < 0.7
            ? (raw / 0.7) * 1.16
            : 1.16 - ((raw - 0.7) / 0.3) * 0.16;

        if (!eye.slammedGlass && prevEm < 0.85 && eye.emergence >= 0.85) {
          eye.slammedGlass = true;
          shock = Math.min(1, shock + (eye.isParasiteBud ? 0.16 : 0.38));
          audio.playEyeballSlam();
          spawnBloodSplatterOnGlass(
            eye.u * viewW,
            eye.v * viewH,
            eye.isParasiteBud ? 5 : 12
          );
        }
      }

      const ex =
        eye.u * viewW +
        (Math.random() - 0.5) * (shock * 18 + heartbeat * 2.8);
      const ey =
        eye.v * viewH +
        (Math.random() - 0.5) * (shock * 18 + heartbeat * 2.8);

      const distMouse = Math.hypot(mouseX - ex, mouseY - ey);
      const baseR = eye.baseRadius * scaleFactor;
      const hoverBulge =
        !eye.rupturing && distMouse < baseR * 1.35
          ? 1 + (1 - distMouse / (baseR * 1.35)) * 0.16
          : 1;

      const collapseScale = eye.rupturing ? 1 - eye.ruptureProgress : 1;
      const r = baseR * eye.emergence * hoverBulge * collapseScale;
      if (r < 3) continue;

      // Manic biological saccade gaze targeting!
      eye.saccadeTimer--;
      if (eye.saccadeTimer <= 0) {
        eye.saccadeTimer = staringStraightAtUser
          ? 14 + Math.random() * 35
          : 4 + Math.random() * 11;

        const twitchX = (Math.random() - 0.5) * 0.09;
        const twitchY = (Math.random() - 0.5) * 0.09;

        if (staringStraightAtUser) {
          // FOURTH-WALL HORROR: Lock DEAD-CENTER straight out of the monitor at the human user's face!
          eye.targetLookX = twitchX * 0.6;
          eye.targetLookY = twitchY * 0.6;
        } else {
          const dx = mouseX - ex;
          const dy = mouseY - ey;
          const d = Math.max(1, Math.hypot(dx, dy));
          const intensity = Math.min(0.46, d / (viewW * 0.42));
          eye.targetLookX = (dx / d) * intensity + twitchX;
          eye.targetLookY = (dy / d) * intensity + twitchY;
        }
      }

      // Fast, jerky eyeball snap interpolation
      eye.lookX += (eye.targetLookX - eye.lookX) * 0.34;
      eye.lookY += (eye.targetLookY - eye.lookY) * 0.34;

      ctx.save();
      ctx.translate(ex, ey);

      // 1. Torn Wet Muscular Flesh Socket Ring gripping the protruding eyeball!
      const socketR = r * 1.24;
      const socketGrad = ctx.createRadialGradient(0, 0, r * 0.78, 0, 0, socketR * 1.15);
      socketGrad.addColorStop(0, '#0a0102');
      socketGrad.addColorStop(0.55, '#47090b');
      socketGrad.addColorStop(0.82, 'rgba(92, 14, 16, 0.85)');
      socketGrad.addColorStop(1, 'rgba(20, 2, 3, 0)');

      ctx.beginPath();
      // Jagged organic fleshy socket lobes
      const lobes = 18;
      for (let l = 0; l <= lobes; l++) {
        const ang = (Math.PI * 2 * l) / lobes;
        const wobble =
          1 +
          Math.sin(ang * 5 + timeSec * 6 + eye.rollAngle * 10) * 0.08 +
          heartbeat * 0.04;
        const px = Math.cos(ang) * socketR * wobble;
        const py = Math.sin(ang) * socketR * wobble;
        if (l === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = socketGrad;
      ctx.fill();

      // Wet glistening torn muscle rim around socket
      ctx.strokeStyle = `rgba(186, 56, 52, ${(0.52 + heartbeat * 0.25).toFixed(2)})`;
      ctx.lineWidth = Math.max(1.5, r * 0.055);
      ctx.stroke();

      // 2. Clip to Spherical Eyeball Cavity & Draw Nano Banana Macro Painted Horror Eyeball!
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();

      ctx.fillStyle = '#140505';
      ctx.fillRect(-r, -r, r * 2, r * 2);

      if (eyeLoaded) {
        const shiftX = eye.lookX * r * 0.72;
        const shiftY = eye.lookY * r * 0.72;
        ctx.save();
        ctx.translate(shiftX, shiftY);
        ctx.rotate(eye.rollAngle + Math.sin(timeSec * 19 + r) * 0.015);
        // Foreshorten slightly when looking at extreme angles for true 3D sphere illusion!
        const gazeMag = Math.hypot(eye.lookX, eye.lookY);
        const squash = 1 - gazeMag * 0.18;
        const gazeAng = Math.atan2(eye.lookY, eye.lookX);
        ctx.rotate(gazeAng);
        ctx.scale(squash, 1);
        ctx.rotate(-gazeAng);

        const drawSize = r * 2.38;
        ctx.drawImage(
          eyeImg,
          -drawSize * 0.5,
          -drawSize * 0.5,
          drawSize,
          drawSize
        );
        ctx.restore();
      }

      // 3D Spherical blood-rimmed eyeball depth shadow inside socket
      const innerShadow = ctx.createRadialGradient(
        eye.lookX * r * 0.2,
        eye.lookY * r * 0.2,
        r * 0.52,
        0,
        0,
        r * 1.02
      );
      innerShadow.addColorStop(0, 'rgba(0, 0, 0, 0)');
      innerShadow.addColorStop(0.74, 'rgba(58, 6, 8, 0.36)');
      innerShadow.addColorStop(1, 'rgba(8, 1, 2, 0.92)');
      ctx.fillStyle = innerShadow;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();

      // 3. FOURTH-WALL PRESSED-AGAINST-THE-MONITOR-GLASS MENISCUS & WET SMEAR!!
      // Where the bulging wet cornea squishes flat against the inside of the user's screen!
      if (eye.emergence > 0.84 && !eye.rupturing) {
        const gx = eye.lookX * r * 0.38;
        const gy = eye.lookY * r * 0.38;
        const pressR = r * (0.56 + heartbeat * 0.048);

        // Cold glass condensation / moist breath fog smear around flattened eyeball
        const fog = ctx.createRadialGradient(gx, gy, pressR * 0.18, gx, gy, pressR * 1.85);
        fog.addColorStop(0, 'rgba(242, 214, 206, 0.16)');
        fog.addColorStop(0.58, 'rgba(215, 178, 172, 0.09)');
        fog.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = fog;
        ctx.beginPath();
        ctx.arc(gx, gy, pressR * 1.85, 0, Math.PI * 2);
        ctx.fill();

        // Outer bloody mucus suction halo where wet sclera flattens against the glass pane
        ctx.beginPath();
        ctx.ellipse(
          gx,
          gy,
          pressR * 1.08,
          pressR * 0.98,
          eye.rollAngle,
          0,
          Math.PI * 2
        );
        ctx.strokeStyle = `rgba(175, 38, 36, ${(0.32 + heartbeat * 0.16).toFixed(2)})`;
        ctx.lineWidth = Math.max(1.8, r * 0.042);
        ctx.stroke();

        // Crisp squished fluid meniscus ring right on the glass surface!
        ctx.beginPath();
        ctx.ellipse(
          gx,
          gy,
          pressR,
          pressR * 0.91,
          eye.rollAngle,
          0,
          Math.PI * 2
        );
        ctx.strokeStyle = 'rgba(255, 236, 228, 0.36)';
        ctx.lineWidth = Math.max(1.4, r * 0.028);
        ctx.stroke();

        // Tiny trapped mucus/air micro-bubbles along the squished glass contact rim
        for (let b = 0; b < 5; b++) {
          const bAng = eye.rollAngle + b * 1.25 + 0.4;
          const bx = gx + Math.cos(bAng) * pressR * 0.98;
          const by = gy + Math.sin(bAng) * pressR * 0.90;
          ctx.beginPath();
          ctx.arc(bx, by, Math.max(1.1, r * 0.022), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255, 240, 235, 0.38)';
          ctx.fill();
        }

        // Sharp monitor-glass specular reflection highlight
        ctx.beginPath();
        ctx.ellipse(
          gx - pressR * 0.34,
          gy - pressR * 0.32,
          pressR * 0.24,
          pressR * 0.10,
          -0.55,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = 'rgba(255, 250, 246, 0.48)';
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function updateAndDrawGlassSplatterAndSlash() {
    // 1. Arterial blood droplets & streaks sliding down the inside of the monitor glass
    for (let i = drips.length - 1; i >= 0; i--) {
      const d = drips[i]!;
      if (d.onGlass) {
        d.y += d.vy;
        d.trailLen = Math.min(75, d.trailLen + d.vy);
        d.alpha -= 0.0045;
      } else {
        d.x += d.vx;
        d.y += d.vy;
        d.vx *= 0.92;
        d.vy = d.vy * 0.92 + 0.22;
        d.alpha -= 0.026;
      }

      if (d.alpha <= 0.02 || d.y > viewH + 90) {
        drips.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = d.alpha;
      if (d.onGlass && d.trailLen > 2) {
        const grad = ctx.createLinearGradient(d.x, d.y - d.trailLen, d.x, d.y);
        grad.addColorStop(0, 'rgba(65, 4, 6, 0)');
        grad.addColorStop(1, 'rgba(125, 10, 14, 0.88)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = d.r * 1.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(d.x, d.y - d.trailLen);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fillStyle = '#6e090d';
      ctx.fill();
      ctx.restore();
    }

    // 2. Razor blade slash trail across the glass
    if (slashTrail.length > 0) {
      for (let i = slashTrail.length - 1; i >= 0; i--) {
        slashTrail[i]!.life -= 0.09;
        if (slashTrail[i]!.life <= 0) slashTrail.splice(i, 1);
      }
      if (slashTrail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < slashTrail.length; i++) {
          const a = slashTrail[i - 1]!;
          const b = slashTrail[i]!;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = `rgba(255, 232, 214, ${(b.life * 0.92).toFixed(2)})`;
          ctx.shadowColor = '#ff3b30';
          ctx.shadowBlur = 14;
          ctx.lineWidth = b.life * 4.2;
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  // ==========================================================================
  // Slashing / Gouging Eyeballs -> Real AST & Config Code Exorcism!
  // ==========================================================================

  function findHoveredEyeball(sx: number, sy: number): PressedEyeball | null {
    // Check biggest/topmost active eyeballs first
    const candidates = eyeballs
      .filter((e) => !e.rupturing && e.emergence > 0.35)
      .sort((a, b) => b.baseRadius - a.baseRadius);

    for (const e of candidates) {
      const ex = e.u * viewW;
      const ey = e.v * viewH;
      const r = e.baseRadius * scaleFactor * e.emergence;
      if (Math.hypot(sx - ex, sy - ey) <= r * 1.08) {
        return e;
      }
    }
    return null;
  }

  function ruptureEyeballGroup(hitEye: PressedEyeball) {
    if (hitEye.rupturing) return;

    // Burst this eyeball AND all parasitic twin buds sharing its `groupKey`!
    for (const e of eyeballs) {
      if (e.groupKey === hitEye.groupKey && !e.rupturing) {
        e.rupturing = true;
        spawnBloodSplatterOnGlass(
          e.u * viewW,
          e.v * viewH,
          e.isParasiteBud ? 14 : 36
        );
      }
    }

    shock = 0.92;
    audio.playEyeballSlashShriek();
    callbacks.onHoverEye(null);

    const leakToFix = hitEye.leak;
    const issueToFix = hitEye.issue;

    window.setTimeout(() => {
      if (destroyed) return;
      if (leakToFix) {
        callbacks.onDestroyLeak(leakToFix);
      } else if (issueToFix) {
        callbacks.onDestroyIssue(issueToFix);
      }
    }, 150);
  }

  function checkSlashHitsEyeballs(x1: number, y1: number, x2: number, y2: number) {
    if (Math.hypot(x2 - x1, y2 - y1) < 8) return;
    for (const e of eyeballs) {
      if (e.rupturing || e.emergence < 0.35) continue;
      const ex = e.u * viewW;
      const ey = e.v * viewH;
      const r = e.baseRadius * scaleFactor * e.emergence * 0.95;
      if (distPointToSegment(ex, ey, x1, y1, x2, y2) <= r) {
        ruptureEyeballGroup(e);
        return;
      }
    }
  }

  function distPointToSegment(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): number {
    const l2 = (bx - ax) * (bx - ax) + (by - ay) * (by - ay);
    if (l2 === 0) return Math.hypot(px - ax, py - ay);
    const t = Math.max(
      0,
      Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2)
    );
    return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
  }

  const onMouseDown = (ev: MouseEvent) => {
    const wasLocked = !audio.isUnlocked();
    audio.unlock();
    if (wasLocked && pendingFirstGestureRoar && currentInfestation > 0.2) {
      pendingFirstGestureRoar = false;
      audio.playOutbreakRoar();
    }

    isSlashing = true;
    mouseX = ev.clientX;
    mouseY = ev.clientY;
    prevMouseX = mouseX;
    prevMouseY = mouseY;
    downPos = { x: mouseX, y: mouseY };
    slashTrail.push({ x: mouseX, y: mouseY, life: 1 });
  };

  const onMouseMove = (ev: MouseEvent) => {
    prevMouseX = mouseX;
    prevMouseY = mouseY;
    mouseX = ev.clientX;
    mouseY = ev.clientY;
    lastMouseMoveTime = timeSec;

    if (isSlashing) {
      slashTrail.push({ x: mouseX, y: mouseY, life: 1 });
      checkSlashHitsEyeballs(prevMouseX, prevMouseY, mouseX, mouseY);
      return;
    }

    const hit = findHoveredEyeball(mouseX, mouseY);
    fgCanvas.style.cursor = hit ? 'crosshair' : 'default';

    if (!hit) {
      callbacks.onHoverEye(null);
      return;
    }

    const isZh = lang === 'zh';
    if (hit.leak) {
      const chain = hit.leak.chain.map((h) => `${h.file}:${h.line}`).join(' → ');
      callbacks.onHoverEye({
        screenX: mouseX,
        screenY: mouseY,
        title: `☣ ${hit.leak.envName}`,
        detail: chain,
        hint: isZh
          ? '挥刀划破或点击刺穿此巨眼 ── 强行斩断前端密钥泄漏并重构真实 TS 源码！'
          : 'Slash across or click to gouge out — severs client leak & refactors real TS code!',
      });
    } else if (hit.issue) {
      callbacks.onHoverEye({
        screenX: mouseX,
        screenY: mouseY,
        title: `⚠ ${hit.issue.envName}`,
        detail: isZh ? hit.issue.titleZh : hit.issue.title,
        hint: isZh
          ? '挥刀划破或点击碾碎此眼球 ── 现场补齐真实配置文件 / 修正拼写错误！'
          : 'Slash across or click to crush — patches real config file / fixes typo!',
      });
    }
  };

  const onMouseUp = () => {
    if (isSlashing) {
      isSlashing = false;
      // Direct click on an eyeball also pierces/gouges it immediately!
      if (Math.hypot(mouseX - downPos.x, mouseY - downPos.y) < 10) {
        const hit = findHoveredEyeball(mouseX, mouseY);
        if (hit) ruptureEyeballGroup(hit);
      }
    }
  };

  const onDblClick = (ev: MouseEvent) => {
    const hit = findHoveredEyeball(ev.clientX, ev.clientY);
    if (hit?.leak) {
      callbacks.onInspectFile(hit.leak.clientEntryFile);
    } else if (hit?.issue?.file) {
      callbacks.onInspectFile(hit.issue.file);
    }
  };

  const onContextMenu = (ev: MouseEvent) => ev.preventDefault();

  fgCanvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  fgCanvas.addEventListener('dblclick', onDblClick);
  fgCanvas.addEventListener('contextmenu', onContextMenu);

  // ==========================================================================
  // Main 60fps Horror Loop
  // ==========================================================================
  function tick() {
    if (destroyed) return;
    const dt = 0.016;
    timeSec += dt;
    outbreakElapsed += dt;

    // Trigger violent eruption right after deceptive calmDelaySec!
    if (targetInfestation > 0 && outbreakElapsed >= calmDelaySec) {
      if (!outbreakRoarPlayed) {
        outbreakRoarPlayed = true;
        shock = 1.0;
        if (audio.isUnlocked()) {
          audio.playOutbreakRoar();
        } else {
          audio.playOutbreakRoar();
          pendingFirstGestureRoar = true;
        }
      }
      // Rapid aggressive flesh crawl over the screen!
      currentInfestation += (targetInfestation - currentInfestation) * 0.068;
    } else if (targetInfestation === 0) {
      // Shriveling flesh retreat when all eyeballs are exorcised!
      currentInfestation += (0 - currentInfestation) * 0.075;
      if (currentInfestation < 0.003) currentInfestation = 0;
    }

    shock = Math.max(0, shock - 0.028);

    // Visceral double-beat cardiac rhythm (LUB-dub... LUB-dub...)
    const beatFreq = 1.45 + currentInfestation * 0.75;
    const phase = (timeSec * beatFreq) % 1;
    const lub = Math.exp(-Math.pow((phase - 0.12) * 16, 2));
    const dub = Math.exp(-Math.pow((phase - 0.29) * 18, 2)) * 0.72;
    const heartbeat = Math.min(1, lub + dub);

    const beatGate = phase >= 0.10 && phase <= 0.16;
    if (beatGate && !prevBeatGate && currentInfestation > 0.25) {
      audio.playHeartbeatThump(currentInfestation);
    }
    prevBeatGate = beatGate;

    // 1. Render Full-Screen Convulsing WebGL Flesh Shader
    if (webgl) {
      webgl.renderFrame(timeSec, {
        infestation: currentInfestation,
        shock,
        heartbeat,
        mouseU: mouseX / Math.max(1, viewW),
        mouseV: mouseY / Math.max(1, viewH),
      });
    } else if (fallbackSceneImg.complete) {
      ctx.drawImage(fallbackSceneImg, 0, 0, viewW, viewH);
    }

    // 2. Render Foreground Entangled Sinews, Pressed-Against-Glass Eyeballs & Splatter
    if (webgl) {
      ctx.clearRect(0, 0, viewW, viewH);
    }

    drawEntangledForegroundSinews(heartbeat);
    updateAndDrawPressedEyeballs(heartbeat);
    updateAndDrawGlassSplatterAndSlash();

    rafId = window.requestAnimationFrame(tick);
  }

  rafId = window.requestAnimationFrame(tick);

  return {
    updateReport(nextReport, nextLang, forceOutbreak = false) {
      const prevTarget = targetInfestation;
      report = nextReport;
      lang = nextLang;
      const nextTarget = computeTargetInfestation(nextReport);

      // If transitioning from clean (0) -> infected (>0), or explicitly forced, unleash full violent outbreak!
      if (forceOutbreak || (prevTarget <= 0.02 && nextTarget > 0.1)) {
        outbreakElapsed = 0;
        calmDelaySec = forceOutbreak ? 0.45 : 0.05;
        outbreakRoarPlayed = false;
        buildEyeballsFromReport(nextReport, true);
      } else {
        buildEyeballsFromReport(nextReport, false);
      }
    },
    retriggerOutbreak() {
      triggerFullOutbreakSequence();
    },
    setAudioEnabled(en) {
      audio.enabled = en;
      if (en) audio.unlock();
    },
    destroy() {
      destroyed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resizeAll);
      fgCanvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      fgCanvas.removeEventListener('dblclick', onDblClick);
      fgCanvas.removeEventListener('contextmenu', onContextMenu);
      webgl?.destroy();
    },
  };
}
