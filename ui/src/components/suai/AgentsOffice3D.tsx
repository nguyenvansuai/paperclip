import { useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Agent, Issue } from "@paperclipai/shared";
import { issuesApi } from "../../api/issues";
import { agentRouteRef } from "../../lib/utils";

/**
 * Sự AI: 3D office view of the agent roster.
 *
 * Every agent sits at a workstation (the CEO in the director's office), with a
 * floating card above their head showing what they are working on. The scene
 * is procedural low-poly geometry, so it needs no model files.
 */

export interface Office3DLiveRun {
  agentId: string;
  status: string;
  issueId?: string | null;
  currentToolName?: string | null;
}

interface Props {
  companyId: string;
  agents: Agent[];
  runs?: Office3DLiveRun[];
}

interface Seat {
  agent: Agent;
  director: boolean;
}

interface CardData {
  agent: Agent;
  headline: string;
  detail: string;
  tone: "running" | "busy" | "waiting" | "idle" | "paused";
}

const ACTIVE_STATUSES = "in_progress,todo,in_review,blocked";

// ---------- helpers ----------

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pick<T>(list: readonly T[], seed: number, salt = 0): T {
  return list[(seed >>> salt) % list.length]!;
}

function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function std(color: number, roughness = 0.7, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function box(w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function cylinder(rTop: number, rBottom: number, h: number, material: THREE.Material, x = 0, y = 0, z = 0, segments = 20): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, segments), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function capsule(radius: number, length: number, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, 12), material);
  mesh.castShadow = true;
  return mesh;
}

// ---------- textures ----------

function screenTexture(seed: number): THREE.CanvasTexture {
  return canvasTexture(256, 160, (ctx) => {
    const variant = seed % 4;
    ctx.fillStyle = "#f7f9fc";
    ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = variant === 1 ? "#4b3f9e" : "#2f6fde";
    ctx.fillRect(0, 0, 40, 160);
    ctx.fillStyle = "#dfe6f3";
    for (let i = 0; i < 6; i += 1) ctx.fillRect(6, 14 + i * 20, 28, 6);
    if (variant === 0) {
      const colors = ["#2f6fde", "#58a6ff", "#3fb68b", "#2f6fde", "#58a6ff", "#3fb68b", "#2f6fde"];
      colors.forEach((c, i) => {
        const h = 30 + ((seed >> i) % 70);
        ctx.fillStyle = c;
        ctx.fillRect(60 + i * 24, 140 - h, 16, h);
      });
      ctx.strokeStyle = "#2f6fde";
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(220, 40, 20, 0, Math.PI * 1.4);
      ctx.stroke();
    } else if (variant === 1) {
      ctx.strokeStyle = "#7b6fd6";
      ctx.lineWidth = 3;
      for (let i = 0; i < 4; i += 1) {
        ctx.fillStyle = "#e8e4ff";
        ctx.fillRect(60 + i * 46, 60 + (i % 2) * 30, 36, 22);
        ctx.strokeRect(60 + i * 46, 60 + (i % 2) * 30, 36, 22);
      }
    } else if (variant === 2) {
      ctx.fillStyle = "#1e8e3e";
      ctx.fillRect(40, 0, 216, 14);
      for (let r = 0; r < 9; r += 1) {
        for (let c = 0; c < 6; c += 1) {
          ctx.fillStyle = (r + c) % 3 === 0 ? "#d5f0dd" : "#ffffff";
          ctx.fillRect(46 + c * 35, 20 + r * 15, 33, 13);
        }
      }
    } else {
      ctx.fillStyle = "#1f2430";
      ctx.fillRect(40, 0, 216, 160);
      const palette = ["#7ee787", "#79c0ff", "#ff7b72", "#d2a8ff"];
      for (let i = 0; i < 10; i += 1) {
        ctx.fillStyle = palette[i % palette.length]!;
        ctx.fillRect(52 + (i % 3) * 10, 12 + i * 14, 60 + ((seed >> i) % 120), 6);
      }
    }
  });
}

function frameArtTexture(seed: number): THREE.CanvasTexture {
  return canvasTexture(128, 160, (ctx) => {
    ctx.fillStyle = "#efe6cf";
    ctx.fillRect(0, 0, 128, 160);
    ctx.strokeStyle = "#5d7d3a";
    ctx.fillStyle = "#7c9a4d";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(64, 140);
    ctx.lineTo(64, 30);
    ctx.stroke();
    const leaves = 4 + (seed % 4);
    for (let i = 0; i < leaves; i += 1) {
      const y = 40 + i * (90 / leaves);
      const side = i % 2 === 0 ? 1 : -1;
      ctx.beginPath();
      ctx.ellipse(64 + side * 18, y, 18, 8, side * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (seed % 3 === 0) {
      ctx.fillStyle = "#c86b5a";
      ctx.beginPath();
      ctx.arc(64, 28, 10, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function floorTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(512, 512, (ctx) => {
    ctx.fillStyle = "#e9e5df";
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 2500; i += 1) {
      ctx.fillStyle = `rgba(150,140,130,${Math.random() * 0.08})`;
      ctx.fillRect(Math.random() * 512, Math.random() * 512, 3, 3);
    }
    ctx.strokeStyle = "rgba(170,160,150,0.55)";
    ctx.lineWidth = 2;
    for (let i = 0; i <= 512; i += 128) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function concreteTexture(): THREE.CanvasTexture {
  const texture = canvasTexture(512, 256, (ctx) => {
    ctx.fillStyle = "#cfcac4";
    ctx.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 4000; i += 1) {
      const shade = 170 + Math.random() * 50;
      ctx.fillStyle = `rgba(${shade},${shade - 4},${shade - 8},0.25)`;
      ctx.fillRect(Math.random() * 512, Math.random() * 256, 2 + Math.random() * 3, 2 + Math.random() * 3);
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

// ---------- props ----------

function plant(scale = 1): THREE.Group {
  const group = new THREE.Group();
  const pot = cylinder(0.22 * scale, 0.17 * scale, 0.36 * scale, std(0xf2efe9, 0.5), 0, 0.18 * scale, 0);
  group.add(pot);
  const leafMaterial = std(0x3f8f3a, 0.8);
  const darkLeaf = std(0x2f7230, 0.8);
  for (let i = 0; i < 9; i += 1) {
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.16 * scale, 8, 6), i % 2 ? leafMaterial : darkLeaf);
    leaf.scale.set(1, 0.5, 1.6);
    const angle = (i / 9) * Math.PI * 2;
    const height = 0.45 + (i % 3) * 0.22;
    leaf.position.set(Math.cos(angle) * 0.16 * scale, height * scale, Math.sin(angle) * 0.16 * scale);
    leaf.rotation.set(Math.random() * 0.8, angle, 0.6);
    leaf.castShadow = true;
    group.add(leaf);
  }
  return group;
}

function officeChair(seatColor: number, frameColor = 0x2b2f36): THREE.Group {
  const chair = new THREE.Group();
  const frame = std(frameColor, 0.6);
  chair.add(cylinder(0.04, 0.04, 0.38, std(0x9aa0a8, 0.3, 0.6), 0, 0.22, 0));
  for (let i = 0; i < 5; i += 1) {
    const leg = box(0.32, 0.04, 0.05, frame, 0, 0.05, 0);
    leg.rotation.y = (i / 5) * Math.PI * 2;
    leg.translateX(0.16);
    chair.add(leg);
  }
  chair.add(box(0.5, 0.08, 0.48, std(seatColor, 0.8), 0, 0.45, 0));
  const back = box(0.46, 0.55, 0.07, std(seatColor, 0.8), 0, 0.78, -0.24);
  back.rotation.x = -0.08;
  chair.add(back);
  chair.add(box(0.48, 0.6, 0.03, frame, 0, 0.78, -0.28));
  return chair;
}

function imac(seed: number): { group: THREE.Group; screen: THREE.MeshBasicMaterial } {
  const group = new THREE.Group();
  const silver = std(0xc9ccd1, 0.35, 0.6);
  group.add(box(0.22, 0.02, 0.16, silver, 0, 0.01, 0));
  const neck = box(0.06, 0.26, 0.03, silver, 0, 0.14, -0.03);
  neck.rotation.x = -0.15;
  group.add(neck);
  group.add(box(0.62, 0.42, 0.03, std(0xd5d8dc, 0.35, 0.5), 0, 0.42, 0));
  const screen = new THREE.MeshBasicMaterial({ map: screenTexture(seed), toneMapped: false });
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.32), screen);
  panel.position.set(0, 0.44, 0.017);
  group.add(panel);
  // keyboard + mouse
  group.add(box(0.4, 0.015, 0.13, std(0xe8e8e8, 0.5), 0, 0.008, 0.28));
  group.add(box(0.05, 0.02, 0.08, std(0xf2f2f2, 0.4), 0.3, 0.01, 0.28));
  return { group, screen };
}

function laptop(): THREE.Group {
  const group = new THREE.Group();
  const silver = std(0xb9bcc2, 0.3, 0.7);
  group.add(box(0.42, 0.02, 0.3, silver, 0, 0.01, 0.05));
  const lid = new THREE.Group();
  lid.position.set(0, 0.02, -0.1);
  lid.rotation.x = -0.25;
  lid.add(box(0.42, 0.28, 0.015, silver, 0, 0.14, 0));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.24), new THREE.MeshBasicMaterial({ map: screenTexture(7), toneMapped: false }));
  screen.position.set(0, 0.14, 0.009);
  lid.add(screen);
  group.add(lid);
  return group;
}

// ---------- people ----------

const SKIN = [0xf1c9a5, 0xe8b894, 0xf5d2b3, 0xdca883];
const HAIR = [0x1c1612, 0x2a1d15, 0x3a2a1e, 0x161616];
const SHIRTS = [0xbcd3ee, 0xffffff, 0xd9c9b0, 0xa9c4e6, 0xf3efe7, 0x2f3d5c];
const PANTS = [0x1f2633, 0x2a2f3a, 0x3b3f47, 0x161b26];

interface PersonRig {
  root: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  leftShoulder: THREE.Group;
  rightShoulder: THREE.Group;
  leftForearm: THREE.Group;
  rightForearm: THREE.Group;
  leftHip: THREE.Group;
  rightHip: THREE.Group;
  leftKnee: THREE.Group;
  rightKnee: THREE.Group;
  headAnchor: THREE.Object3D;
  seed: number;
}

const SEATED_HIP_Y = 0.55;
const STANDING_HIP_Y = 0.91;

function person(seed: number, director: boolean): PersonRig {
  const skin = std(pick(SKIN, seed), 0.6);
  const hairMaterial = std(pick(HAIR, seed, 3), 0.9);
  const shirt = std(director ? 0xf3f4f6 : pick(SHIRTS, seed, 5), 0.8);
  const jacket = director ? std(0x1e2a4a, 0.75) : seed % 5 === 0 ? std(0xd8c7ad, 0.8) : null;
  const pants = std(pick(PANTS, seed, 7), 0.85);
  const longHair = (seed >> 9) % 2 === 0;

  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.set(0, SEATED_HIP_Y, 0);
  root.add(hips);

  // Articulated legs: hip pivot -> thigh -> knee pivot -> shin -> shoe.
  const makeLeg = (side: number) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.11, 0, 0.02);
    hips.add(hip);
    const thigh = capsule(0.085, 0.26, pants);
    thigh.position.y = -0.21;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hip.add(knee);
    const shin = capsule(0.075, 0.3, pants);
    shin.position.y = -0.22;
    knee.add(shin);
    knee.add(box(0.11, 0.07, 0.24, std(0x141414, 0.5), 0, -0.45, 0.06));
    return { hip, knee };
  };
  const leftLeg = makeLeg(-1);
  const rightLeg = makeLeg(1);

  const torso = new THREE.Group();
  hips.add(torso);
  const body = capsule(0.19, 0.38, jacket ?? shirt);
  body.scale.set(1, 1, 0.72);
  body.position.y = 0.36;
  torso.add(body);
  if (jacket) {
    // shirt collar showing under the jacket
    const collar = box(0.1, 0.16, 0.04, shirt, 0, 0.62, 0.13);
    torso.add(collar);
  }

  const head = new THREE.Group();
  head.position.set(0, 0.86, 0);
  torso.add(head);
  head.add(cylinder(0.06, 0.07, 0.1, skin, 0, -0.06, 0));
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 16), skin);
  skull.scale.set(0.92, 1.08, 1);
  skull.position.y = 0.09;
  skull.castShadow = true;
  head.add(skull);
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.138, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMaterial);
  hair.position.set(0, 0.11, -0.012);
  hair.rotation.x = -0.25;
  hair.castShadow = true;
  head.add(hair);
  if (longHair) {
    const tail = box(0.22, 0.24, 0.08, hairMaterial, 0, -0.02, -0.1);
    head.add(tail);
  }
  if ((seed >> 4) % 3 === 0 || director) {
    const glasses = std(0x111111, 0.4);
    for (const side of [-1, 1]) {
      const lens = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.007, 6, 16), glasses);
      lens.position.set(side * 0.05, 0.1, 0.125);
      head.add(lens);
    }
  }
  const headAnchor = new THREE.Object3D();
  headAnchor.position.set(0, 0.42, 0);
  head.add(headAnchor);

  const makeArm = (side: number) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.24, 0.62, 0.02);
    shoulder.rotation.x = -0.55;
    torso.add(shoulder);
    const upper = capsule(0.065, 0.22, jacket ?? shirt);
    upper.position.y = -0.16;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -0.3;
    elbow.rotation.x = -1.0;
    shoulder.add(elbow);
    const fore = capsule(0.055, 0.2, jacket ?? shirt);
    fore.position.y = -0.14;
    elbow.add(fore);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), skin);
    hand.position.y = -0.29;
    elbow.add(hand);
    return { shoulder, elbow };
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  const rig: PersonRig = {
    root, hips, torso, head, headAnchor, seed,
    leftShoulder: leftArm.shoulder, rightShoulder: rightArm.shoulder,
    leftForearm: leftArm.elbow, rightForearm: rightArm.elbow,
    leftHip: leftLeg.hip, rightHip: rightLeg.hip,
    leftKnee: leftLeg.knee, rightKnee: rightLeg.knee,
  };
  poseLegs(rig, 0);
  return rig;
}

/** Blend the legs between seated (0) and standing (1). */
function poseLegs(rig: PersonRig, stand: number) {
  rig.hips.position.y = THREE.MathUtils.lerp(SEATED_HIP_Y, STANDING_HIP_Y, stand);
  const hipAngle = THREE.MathUtils.lerp(-Math.PI / 2, 0, stand);
  const kneeAngle = THREE.MathUtils.lerp(Math.PI / 2, 0, stand);
  rig.leftHip.rotation.x = hipAngle;
  rig.rightHip.rotation.x = hipAngle;
  rig.leftKnee.rotation.x = kneeAngle;
  rig.rightKnee.rotation.x = kneeAngle;
}

function setArms(rig: PersonRig, shoulder: number, elbow: number) {
  rig.leftShoulder.rotation.x = shoulder;
  rig.rightShoulder.rotation.x = shoulder;
  rig.leftForearm.rotation.x = elbow;
  rig.rightForearm.rotation.x = elbow;
}

/** Walk cycle on straight legs; `cycle` advances with distance walked. */
function walkPose(rig: PersonRig, cycle: number) {
  poseLegs(rig, 1);
  const swing = Math.sin(cycle);
  rig.leftHip.rotation.x = -swing * 0.5;
  rig.rightHip.rotation.x = swing * 0.5;
  rig.leftKnee.rotation.x = Math.max(0, Math.sin(cycle + 0.6)) * 0.7;
  rig.rightKnee.rotation.x = Math.max(0, Math.sin(cycle + 0.6 + Math.PI)) * 0.7;
  rig.leftShoulder.rotation.x = swing * 0.4;
  rig.rightShoulder.rotation.x = -swing * 0.4;
  rig.leftForearm.rotation.x = -0.3;
  rig.rightForearm.rotation.x = -0.3;
  rig.hips.position.y = STANDING_HIP_Y - 0.015 + Math.abs(Math.cos(cycle)) * 0.03;
  rig.torso.rotation.x = 0.05;
  rig.head.rotation.x = 0;
}

function idleStandPose(rig: PersonRig, t: number, phase: number) {
  poseLegs(rig, 1);
  setArms(rig, 0.05, -0.15);
  rig.torso.rotation.x = 0;
  rig.head.rotation.x = Math.sin(t * 0.9 + phase) * 0.05;
  rig.head.rotation.y = Math.sin(t * 0.6 + phase) * 0.5;
}

// ---------- scene ----------

type WalkPhase = "seated" | "standing" | "walking" | "pausing" | "returning" | "sitting";

interface Station {
  rig: PersonRig;
  screen: THREE.MeshBasicMaterial | null;
  agentId: string;
  director: boolean;
  /** Group the person and chair belong to while seated. */
  home: THREE.Object3D;
  homeYaw: number;
  seatLocal: THREE.Vector3;
  seatYaw: number;
  standLocal: THREE.Vector3;
  chair: THREE.Object3D;
  chairSeatLocal: THREE.Vector3;
  chairAwayLocal: THREE.Vector3;
  /** Desk people: the corridor (world z) behind their seat. */
  corridorZ: number;
  walk: {
    phase: WalkPhase;
    phaseStart: number;
    nextWalkAt: number;
    path: THREE.Vector3[];
    returnPath: THREE.Vector3[];
    pathIndex: number;
    pauseUntil: number;
    faceYaw: number;
    yaw: number;
    stride: number;
  };
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function newWalkState(now: number): Station["walk"] {
  return {
    phase: "seated", phaseStart: now, nextWalkAt: now + randomBetween(6, 30),
    path: [], returnPath: [], pathIndex: 0, pauseUntil: 0, faceYaw: 0, yaw: 0, stride: 0,
  };
}

/** Shortest signed angle from a to b. */
function angleDelta(a: number, b: number): number {
  let delta = (b - a) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function layoutSeats(agents: Agent[]): Seat[] {
  const sorted = [...agents].sort((a, b) => a.name.localeCompare(b.name));
  const ceoIndex = sorted.findIndex((agent) => agent.role === "ceo");
  const seats: Seat[] = [];
  if (ceoIndex >= 0) seats.push({ agent: sorted[ceoIndex]!, director: true });
  sorted.forEach((agent, index) => {
    if (index !== ceoIndex) seats.push({ agent, director: false });
  });
  return seats;
}

function cardFor(agent: Agent, issues: Issue[], run: Office3DLiveRun | undefined): CardData {
  const mine = issues.filter((issue) => issue.assigneeAgentId === agent.id);
  const runIssue = run?.issueId ? issues.find((issue) => issue.id === run.issueId) : undefined;
  const working = runIssue ?? mine.find((issue) => issue.status === "in_progress");
  if (agent.status === "paused" || agent.status === "terminated") {
    return { agent, headline: "Tạm nghỉ", detail: mine.length ? `${mine.length} việc đang chờ` : "", tone: "paused" };
  }
  if (run) {
    return {
      agent,
      headline: working ? working.title : "Đang xử lý…",
      detail: run.currentToolName ? `⚙ ${run.currentToolName}` : "Đang làm việc",
      tone: "running",
    };
  }
  if (working) {
    return { agent, headline: working.title, detail: working.identifier ?? "Đang làm", tone: "busy" };
  }
  const waiting = mine.find((issue) => issue.status === "todo" || issue.status === "in_review" || issue.status === "blocked");
  if (waiting) {
    const label = waiting.status === "blocked" ? "Bị chặn" : waiting.status === "in_review" ? "Chờ duyệt" : "Chờ làm";
    return { agent, headline: waiting.title, detail: `${label} · ${mine.length} việc`, tone: "waiting" };
  }
  return { agent, headline: "Đang rảnh", detail: "Chưa có việc", tone: "idle" };
}

const TONE_DOT: Record<CardData["tone"], string> = {
  running: "bg-primary animate-pulse",
  busy: "bg-primary",
  waiting: "bg-muted-foreground",
  idle: "bg-muted-foreground/40",
  paused: "bg-destructive",
};

export default function AgentsOffice3D({ companyId, agents, runs }: Props) {
  const navigate = useNavigate();
  const mountRef = useRef<HTMLDivElement>(null);
  const labelLayerRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef(new Map<string, HTMLDivElement>());

  const { data: issues, error } = useQuery({
    queryKey: ["suai", "office3d", "issues", companyId],
    queryFn: () => issuesApi.list(companyId, { status: ACTIVE_STATUSES, limit: 200 }),
    refetchInterval: 20_000,
  });

  const seats = useMemo(() => layoutSeats(agents), [agents]);
  const liveRunByAgent = useMemo(() => {
    const map = new Map<string, Office3DLiveRun>();
    for (const run of runs ?? []) {
      if (run.status === "running" || run.status === "queued") {
        if (!map.has(run.agentId)) map.set(run.agentId, run);
      }
    }
    return map;
  }, [runs]);
  const cards = useMemo(
    () => seats.map((seat) => cardFor(seat.agent, issues ?? [], liveRunByAgent.get(seat.agent.id))),
    [seats, issues, liveRunByAgent],
  );
  const activityRef = useRef(new Map<string, CardData["tone"]>());
  activityRef.current = new Map(cards.map((card) => [card.agent.id, card.tone]));

  const seatKey = seats.map((seat) => `${seat.agent.id}:${seat.director ? 1 : 0}`).join("|");

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf4f1ec);

    const deskSeats = seats.filter((seat) => !seat.director);
    const director = seats.find((seat) => seat.director);
    const columns = 5;
    const perCluster = columns * 2;
    const clusters = Math.max(1, Math.ceil(deskSeats.length / perCluster));
    const roomDepth = Math.max(9.5, 4.8 + clusters * 3.8);
    const roomWidth = 17;
    const backZ = -5.5;
    const frontZ = backZ + roomDepth;

    // floor
    const floorTex = floorTexture();
    floorTex.repeat.set(roomWidth / 2, roomDepth / 2);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(roomWidth, roomDepth), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, backZ + roomDepth / 2);
    floor.receiveShadow = true;
    scene.add(floor);

    // walls
    const concrete = concreteTexture();
    concrete.repeat.set(3, 1);
    const wallMat = new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.95 });
    const backWall = box(10, 3.6, 0.2, wallMat, -3.5, 1.8, backZ - 0.1);
    scene.add(backWall);
    const leftWall = box(0.2, 3.6, roomDepth, wallMat, -roomWidth / 2 - 0.1, 1.8, backZ + roomDepth / 2);
    scene.add(leftWall);

    // window
    const glass = new THREE.MeshStandardMaterial({ color: 0xbfe0c8, emissive: 0x9bd3a8, emissiveIntensity: 0.55, roughness: 0.1 });
    scene.add(box(3.2, 3.2, 0.06, glass, 3.1, 1.8, backZ - 0.05));
    const mullion = std(0x3a3f46, 0.4, 0.4);
    for (let i = 0; i < 4; i += 1) scene.add(box(0.06, 3.2, 0.1, mullion, 1.5 + i * 1.07, 1.8, backZ));
    for (let i = 0; i < 18; i += 1) scene.add(box(3.2, 0.025, 0.04, std(0xdedede, 0.6), 3.1, 2.1 + i * 0.075, backZ + 0.05));

    // bookshelf with warm lights
    const walnut = std(0x5a3a24, 0.6);
    scene.add(box(3.6, 3.6, 0.45, walnut, 6.6, 1.8, backZ + 0.15));
    const bookColors = [0xe9e4da, 0xf5f2ea, 0x2f3542, 0x8b6d4b, 0xdedede];
    for (let shelf = 0; shelf < 4; shelf += 1) {
      const y = 0.75 + shelf * 0.75;
      scene.add(box(3.4, 0.04, 0.42, std(0x6b4a30, 0.5), 6.6, y, backZ + 0.18));
      const strip = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.02, 0.02), new THREE.MeshBasicMaterial({ color: 0xffc56b }));
      strip.position.set(6.6, y + 0.62, backZ + 0.35);
      scene.add(strip);
      for (let b = 0; b < 9; b += 1) {
        if ((b + shelf) % 4 === 3) continue;
        const h = 0.38 + ((b * 7 + shelf) % 4) * 0.05;
        scene.add(box(0.07, h, 0.28, std(bookColors[(b + shelf) % bookColors.length]!, 0.8), 5.1 + b * 0.33, y + h / 2 + 0.02, backZ + 0.2));
      }
      const trophy = cylinder(0.05, 0.08, 0.25, std(0xd4a63c, 0.25, 0.9), 7.9, y + 0.15, backZ + 0.2);
      scene.add(trophy);
      const shelfLight = new THREE.PointLight(0xffb85c, 0.6, 2.2, 2);
      shelfLight.position.set(6.6, y + 0.5, backZ + 0.6);
      scene.add(shelfLight);
    }

    // picture frames
    const frameWood = [std(0x8a5a2b, 0.6), std(0x1d1d1d, 0.5), std(0xe7e2d8, 0.6)];
    for (let i = 0; i < 8; i += 1) {
      const w = 0.6 + (i % 3) * 0.15;
      const h = 0.75 - (i % 2) * 0.2;
      const x = -7.6 + i * 1.12;
      const y = 2.1 + (i % 2) * 0.75;
      scene.add(box(w + 0.08, h + 0.08, 0.04, frameWood[i % 3]!, x, y, backZ + 0.02));
      const art = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.06, h - 0.06), new THREE.MeshStandardMaterial({ map: frameArtTexture(i * 37), roughness: 0.9 }));
      art.position.set(x, y, backZ + 0.05);
      scene.add(art);
    }

    // plants around the room
    const plants: Array<[number, number, number]> = [
      [-7.6, backZ + 0.6, 1.1], [-7.6, backZ + 2.2, 0.8], [4.8, backZ + 0.7, 1.6], [7.6, frontZ - 1, 1.3], [-7.4, frontZ - 1.2, 1.2],
    ];
    // water cooler by the left wall: a place to walk to
    const cooler = new THREE.Group();
    cooler.add(box(0.36, 0.9, 0.36, std(0xf4f4f4, 0.4), 0, 0.45, 0));
    cooler.add(cylinder(0.15, 0.15, 0.42, new THREE.MeshStandardMaterial({ color: 0x8fc7ff, transparent: true, opacity: 0.75, roughness: 0.1 }), 0, 1.12, 0));
    cooler.position.set(-8.05, 0, backZ + 1.45);
    scene.add(cooler);

    for (const [x, z, s] of plants) {
      const p = plant(s);
      p.position.set(x, 0, z);
      scene.add(p);
    }

    // lights
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d0c4, 0.95));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.6);
    sun.position.set(6, 12, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -12;
    sun.shadow.camera.right = 12;
    sun.shadow.camera.top = 12;
    sun.shadow.camera.bottom = -12;
    sun.shadow.bias = -0.0005;
    scene.add(sun);
    const windowLight = new THREE.PointLight(0xe8fff0, 1.2, 9, 2);
    windowLight.position.set(3, 2.2, backZ + 1);
    scene.add(windowLight);

    const stations: Station[] = [];
    const deskWood = std(0xe8cf9f, 0.55);
    const divider = std(0xe2cfa6, 0.7);
    const drawer = std(0xdcc394, 0.6);

    // open-plan workstations: clusters of facing desk pairs
    deskSeats.forEach((seat, index) => {
      const cluster = Math.floor(index / perCluster);
      const inCluster = index % perCluster;
      const column = inCluster % columns;
      const facingCamera = inCluster < columns; // back row of the pair faces the camera
      const seed = hashString(seat.agent.id);
      const x = -6.6 + column * 1.95;
      const clusterZ = backZ + 3.6 + cluster * 3.8;
      const deskZ = clusterZ + (facingCamera ? -0.42 : 0.42);
      const station = new THREE.Group();
      station.position.set(x, 0, deskZ);
      // Built facing -z (towards the desk); turn the back row round to face the camera.
      station.rotation.y = facingCamera ? Math.PI : 0;
      scene.add(station);

      station.add(box(1.5, 0.05, 0.8, deskWood, 0, 0.75, 0));
      station.add(box(0.05, 0.72, 0.75, deskWood, -0.72, 0.37, 0));
      station.add(box(0.42, 0.6, 0.7, drawer, 0.5, 0.31, 0));
      station.add(box(1.5, 0.35, 0.04, divider, 0, 0.95, -0.4));
      const computer = imac(seed);
      computer.group.position.set(0, 0.775, -0.18);
      station.add(computer.group);
      const mug = cylinder(0.04, 0.04, 0.1, std(seed % 2 ? 0x8f8f8f : 0xffffff, 0.5), -0.5, 0.825, 0.05);
      station.add(mug);
      if (seed % 3 === 0) {
        const p = plant(0.45);
        p.position.set(-0.6, 0.775, -0.25);
        station.add(p);
      }

      const chairGroup = officeChair(0x2848a8);
      chairGroup.position.set(0, 0, 0.62);
      chairGroup.rotation.y = Math.PI;
      station.add(chairGroup);

      const rig = person(seed, false);
      rig.root.position.set(0, 0, 0.72);
      rig.root.rotation.y = Math.PI; // people are built facing +z; turn to face the desk
      station.add(rig.root);
      stations.push({
        rig, screen: computer.screen, agentId: seat.agent.id, director: false,
        home: station, homeYaw: station.rotation.y,
        seatLocal: new THREE.Vector3(0, 0, 0.72), seatYaw: Math.PI,
        standLocal: new THREE.Vector3(0, 0, 1.12),
        chair: chairGroup, chairSeatLocal: new THREE.Vector3(0, 0, 0.62), chairAwayLocal: new THREE.Vector3(0.5, 0, 0.9),
        corridorZ: clusterZ + (facingCamera ? -1.9 : 1.9),
        walk: newWalkState(0),
      });
    });

    // director's office
    if (director) {
      const seed = hashString(director.agent.id);
      const office = new THREE.Group();
      office.position.set(5.9, 0, backZ + 3.2);
      office.rotation.y = -0.35;
      scene.add(office);
      const rug = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.4), new THREE.MeshStandardMaterial({ color: 0xcdbfa8, roughness: 1 }));
      rug.rotation.x = -Math.PI / 2;
      rug.position.set(0, 0.005, 0.6);
      rug.receiveShadow = true;
      office.add(rug);
      const darkWood = std(0x5b3a25, 0.45);
      office.add(box(2.4, 0.07, 1.0, darkWood, 0, 0.78, 0));
      office.add(box(2.3, 0.74, 0.9, std(0x3b3d42, 0.6), 0, 0.37, 0.02));
      const glow = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.02, 0.02), new THREE.MeshBasicMaterial({ color: 0xffc56b }));
      glow.position.set(0, 0.7, 0.48);
      office.add(glow);
      const lap = laptop();
      lap.position.set(0, 0.815, 0.05);
      lap.rotation.y = Math.PI;
      office.add(lap);
      const lamp = new THREE.Group();
      lamp.add(cylinder(0.08, 0.1, 0.03, std(0xd4a63c, 0.3, 0.9), 0, 0.83, 0));
      lamp.add(cylinder(0.012, 0.012, 0.45, std(0xd4a63c, 0.3, 0.9), 0, 1.05, 0));
      lamp.add(cylinder(0.05, 0.12, 0.12, std(0xd4a63c, 0.3, 0.9), 0.05, 1.27, 0));
      lamp.position.set(-0.9, 0, -0.2);
      office.add(lamp);
      const lampLight = new THREE.PointLight(0xffd28a, 0.9, 3, 2);
      lampLight.position.set(-0.85, 1.2, -0.1);
      office.add(lampLight);
      const executive = officeChair(0x6b3f25, 0x4a2c1a);
      executive.scale.set(1.15, 1.2, 1.15);
      executive.position.set(0, 0, -0.75);
      office.add(executive);
      for (const side of [-0.6, 0.6]) {
        const guest = officeChair(0x7a4a2c, 0x9aa0a8);
        guest.position.set(side, 0, 1.1);
        guest.rotation.y = Math.PI;
        office.add(guest);
      }
      const p = plant(0.55);
      p.position.set(1.0, 0.815, -0.2);
      office.add(p);

      const rig = person(seed, true);
      rig.root.position.set(0, 0, -0.62);
      office.add(rig.root);
      stations.push({
        rig, screen: null, agentId: director.agent.id, director: true,
        home: office, homeYaw: office.rotation.y,
        seatLocal: new THREE.Vector3(0, 0, -0.62), seatYaw: 0,
        standLocal: new THREE.Vector3(0, 0, -1.05),
        chair: executive, chairSeatLocal: new THREE.Vector3(0, 0, -0.75), chairAwayLocal: new THREE.Vector3(0.6, 0, -1.05),
        corridorZ: backZ + 1.7,
        walk: newWalkState(0),
      });
    }

    // camera
    // ---- walking: corridors between desk clusters, connected at both ends ----
    const backCorridor = backZ + 1.7;
    const frontCorridor = backZ + 3.6 + (clusters - 1) * 3.8 + 1.9;
    const deskStations = stations.filter((station) => !station.director);
    const maxWalkers = Math.max(1, Math.ceil(stations.length / 4));
    const flat = (x: number, z: number) => new THREE.Vector3(x, 0, z);
    const corridorRoute = (from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3[] => {
      if (Math.abs(from.z - to.z) < 0.05) return [to];
      const connectorX = (from.x + to.x) / 2 < -3 ? -7.75 : 2.9;
      return [flat(connectorX, from.z), flat(connectorX, to.z), to];
    };
    interface Spot { entry: THREE.Vector3; point: THREE.Vector3; yaw: number }
    const pickSpot = (self: Station): Spot => {
      if (self.director) {
        return Math.random() < 0.5
          ? { entry: flat(6.2, backZ + 1.0), point: flat(6.2, backZ + 1.0), yaw: Math.PI }
          : { entry: flat(3.9, backZ + 1.1), point: flat(3.9, backZ + 1.1), yaw: Math.PI };
      }
      const spots: Spot[] = [
        { entry: flat(3.0, backCorridor), point: flat(3.0, backZ + 1.05), yaw: Math.PI }, // window
        { entry: flat(-7.3, backCorridor), point: flat(-7.55, backZ + 1.45), yaw: -Math.PI / 2 }, // water cooler
        { entry: flat(4.6, backCorridor), point: flat(4.8, backZ + 1.0), yaw: Math.PI }, // bookshelf
      ];
      const frontX = randomBetween(-6.4, 1.4);
      spots.push({ entry: flat(frontX, frontCorridor), point: flat(frontX, frontCorridor), yaw: randomBetween(-Math.PI, Math.PI) });
      const colleagues = deskStations.filter((other) => other !== self);
      if (colleagues.length > 0) {
        const other = colleagues[Math.floor(Math.random() * colleagues.length)]!;
        const seatWorld = other.home.localToWorld(other.seatLocal.clone());
        const entry = flat(seatWorld.x + 0.45, other.corridorZ);
        const visit = { entry, point: entry, yaw: Math.atan2(seatWorld.x - entry.x, seatWorld.z - entry.z) };
        spots.push(visit, visit); // visiting a colleague is the most common walk
      }
      return spots[Math.floor(Math.random() * spots.length)]!;
    };
    const leaveSeat = (station: Station) => {
      const { rig, walk } = station;
      const standWorld = station.home.localToWorld(station.standLocal.clone());
      scene.attach(rig.root);
      rig.root.position.copy(standWorld);
      walk.yaw = station.homeYaw + station.seatYaw;
      rig.root.rotation.set(0, walk.yaw, 0);
      const spot = pickSpot(station);
      if (station.director) {
        walk.path = [spot.point];
        walk.returnPath = [standWorld];
      } else {
        const aisle = flat(standWorld.x, station.corridorZ);
        const outbound = [aisle, ...corridorRoute(aisle, spot.entry)];
        walk.path = [...outbound, spot.point];
        walk.returnPath = [...outbound].reverse().concat(standWorld);
      }
      walk.faceYaw = spot.yaw;
      walk.pathIndex = 0;
    };
    const updateWalk = (station: Station, t: number, dt: number, tone: CardData["tone"], phase: number, walkers: { active: number }) => {
      const { rig, walk } = station;
      const transition = 0.9;
      switch (walk.phase) {
        case "seated": {
          if (t < walk.nextWalkAt) return;
          if (tone === "running" || walkers.active >= maxWalkers) {
            walk.nextWalkAt = t + randomBetween(8, 20);
            return;
          }
          walk.phase = "standing";
          walk.phaseStart = t;
          walkers.active += 1;
          return;
        }
        case "standing":
        case "sitting": {
          const k = Math.min(1, (t - walk.phaseStart) / transition);
          const eased = k * k * (3 - 2 * k);
          const stand = walk.phase === "standing" ? eased : 1 - eased;
          poseLegs(rig, stand);
          rig.root.position.lerpVectors(station.seatLocal, station.standLocal, stand);
          station.chair.position.lerpVectors(station.chairSeatLocal, station.chairAwayLocal, stand);
          setArms(rig, THREE.MathUtils.lerp(-0.55, 0.05, stand), THREE.MathUtils.lerp(-1.0, -0.15, stand));
          rig.torso.rotation.x = Math.sin(k * Math.PI) * 0.35; // lean forward while getting up or down
          rig.head.rotation.set(0, 0, 0);
          if (k < 1) return;
          if (walk.phase === "standing") {
            leaveSeat(station);
            walk.phase = "walking";
          } else {
            poseLegs(rig, 0);
            walk.phase = "seated";
            walk.nextWalkAt = t + randomBetween(25, 70);
          }
          walk.phaseStart = t;
          return;
        }
        case "walking":
        case "returning": {
          const target = walk.path[walk.pathIndex];
          if (!target) {
            if (walk.phase === "walking") {
              walk.phase = "pausing";
              walk.pauseUntil = t + randomBetween(3, 7);
              return;
            }
            // back at the desk: turn to the seat, then sit down
            const seatYaw = station.homeYaw + station.seatYaw;
            const delta = angleDelta(walk.yaw, seatYaw);
            walk.yaw += delta * Math.min(1, dt * 6);
            rig.root.rotation.set(0, walk.yaw, 0);
            idleStandPose(rig, t, phase);
            if (Math.abs(delta) > 0.05) return;
            station.home.attach(rig.root);
            rig.root.position.copy(station.standLocal);
            rig.root.rotation.set(0, station.seatYaw, 0);
            walk.phase = "sitting";
            walk.phaseStart = t;
            return;
          }
          const dx = target.x - rig.root.position.x;
          const dz = target.z - rig.root.position.z;
          const distance = Math.hypot(dx, dz);
          if (distance < 0.04) {
            walk.pathIndex += 1;
            return;
          }
          walk.yaw += angleDelta(walk.yaw, Math.atan2(dx, dz)) * Math.min(1, dt * 8);
          rig.root.rotation.set(0, walk.yaw, 0);
          const step = Math.min(distance, 0.95 * dt);
          rig.root.position.x += (dx / distance) * step;
          rig.root.position.z += (dz / distance) * step;
          walk.stride += step * 7.5;
          walkPose(rig, walk.stride);
          rig.head.rotation.y = Math.sin(t * 0.8 + phase) * 0.15;
          return;
        }
        case "pausing": {
          walk.yaw += angleDelta(walk.yaw, walk.faceYaw) * Math.min(1, dt * 4);
          rig.root.rotation.set(0, walk.yaw, 0);
          idleStandPose(rig, t, phase);
          if (t < walk.pauseUntil) return;
          walk.phase = "returning";
          walk.path = walk.returnPath;
          walk.pathIndex = 0;
          return;
        }
      }
    };

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
    // Frame every desk and the director's office, whatever the roster size.
    scene.updateMatrixWorld(true);
    const content = new THREE.Box3();
    for (const station of stations) content.expandByObject(station.rig.root);
    content.expandByPoint(new THREE.Vector3(-7.4, 0, backZ + 1));
    content.expandByPoint(new THREE.Vector3(7.6, 0, backZ + 1));
    content.expandByPoint(new THREE.Vector3(0, 0, backZ + 1.6 + clusters * 3.8));
    const center = content.getCenter(new THREE.Vector3());
    center.y = 0.6;
    const span = content.getSize(new THREE.Vector3());
    const viewDirection = new THREE.Vector3(0.12, 0.62, 0.78).normalize();
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 5;
    controls.maxDistance = 45;
    controls.maxPolarAngle = Math.PI / 2.25;
    controls.minAzimuthAngle = -Math.PI / 2.2;
    controls.maxAzimuthAngle = Math.PI / 2.2;

    const fitCamera = () => {
      const verticalHalf = THREE.MathUtils.degToRad(camera.fov / 2);
      const horizontalHalf = Math.atan(Math.tan(verticalHalf) * camera.aspect);
      const byWidth = (span.x / 2) / Math.tan(horizontalHalf);
      const byDepth = (span.z * 0.5) / Math.tan(verticalHalf);
      const distance = Math.max(byWidth, byDepth) * 1.05 + 2;
      camera.position.copy(center).addScaledVector(viewDirection, distance);
      controls.target.copy(center);
      controls.update();
    };

    const resize = () => {
      const width = mount.clientWidth;
      const height = mount.clientHeight;
      renderer.setSize(width, height);
      camera.aspect = width / Math.max(1, height);
      camera.updateProjectionMatrix();
      fitCamera();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    const clock = new THREE.Clock();
    const projected = new THREE.Vector3();
    let frame = 0;
    let lastTime = 0;
    const liftById = new Map<string, number>();
    const animate = () => {
      frame = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const dt = Math.min(0.05, Math.max(0, t - lastTime));
      lastTime = t;
      const walkers = { active: stations.reduce((count, station) => count + (station.walk.phase === "seated" ? 0 : 1), 0) };
      controls.update();
      const anchors: Array<{ id: string; x: number; y: number; depth: number }> = [];

      for (const station of stations) {
        const { rig } = station;
        const tone = activityRef.current.get(station.agentId) ?? "idle";
        const phase = (rig.seed % 1000) / 159;
        const working = tone === "running" || tone === "busy";
        const typing = tone === "running" ? 18 : working ? 9 : 0;
        const breath = Math.sin(t * 1.6 + phase) * 0.012;
        rig.torso.scale.y = 1 + breath;
        updateWalk(station, t, dt, tone, phase, walkers);
        if (station.walk.phase !== "seated") {
          // standing, walking or chatting: updateWalk owns the pose
        } else if (typing > 0) {
          rig.leftShoulder.rotation.x = -0.55;
          rig.rightShoulder.rotation.x = -0.55;
          rig.leftForearm.rotation.x = -1.0 + Math.sin(t * typing + phase) * 0.12;
          rig.rightForearm.rotation.x = -1.0 + Math.sin(t * typing + phase + 1.7) * 0.12;
          rig.torso.rotation.x = 0.08 + Math.sin(t * 0.7 + phase) * 0.02;
          rig.head.rotation.y = Math.sin(t * 0.5 + phase) * 0.12;
          rig.head.rotation.x = 0.12 + Math.sin(t * 2.4 + phase) * 0.03;
        } else {
          rig.leftShoulder.rotation.x = -0.55;
          rig.rightShoulder.rotation.x = -0.55;
          rig.leftForearm.rotation.x = -0.75;
          rig.rightForearm.rotation.x = -0.75;
          rig.torso.rotation.x = -0.1 + Math.sin(t * 0.4 + phase) * 0.03;
          rig.head.rotation.y = Math.sin(t * 0.35 + phase) * 0.45;
          rig.head.rotation.x = -0.05;
        }
        if (station.screen) {
          const flicker = tone === "running" ? 0.85 + Math.abs(Math.sin(t * 6 + phase)) * 0.15 : tone === "paused" ? 0.35 : 1;
          station.screen.color.setScalar(flicker);
        }

        rig.headAnchor.getWorldPosition(projected);
        projected.y += Math.sin(t * 1.8 + phase) * 0.03;
        projected.project(camera);
        anchors.push({
          id: station.agentId,
          x: (projected.x * 0.5 + 0.5) * mount.clientWidth,
          y: (-projected.y * 0.5 + 0.5) * mount.clientHeight,
          depth: projected.z,
        });
      }

      // Declutter: nearer cards keep their spot, farther ones lift up on a stem.
      anchors.sort((a, b) => a.depth - b.depth);
      const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
      for (const anchor of anchors) {
        const label = labelRefs.current.get(anchor.id);
        if (!label) continue;
        const cardElement = label.firstElementChild as HTMLElement | null;
        const width = cardElement?.offsetWidth || 176;
        const height = cardElement?.offsetHeight || 48;
        let lift = 10;
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const rect = { left: anchor.x - width / 2, right: anchor.x + width / 2, top: anchor.y - lift - height, bottom: anchor.y - lift };
          const hit = placed.find((other) => rect.left < other.right + 4 && rect.right > other.left - 4 && rect.top < other.bottom + 4 && rect.bottom > other.top - 4);
          if (!hit) break;
          lift += rect.bottom - hit.top + 6;
        }
        const previous = liftById.get(anchor.id) ?? lift;
        const smoothed = previous + (lift - previous) * 0.15;
        liftById.set(anchor.id, smoothed);
        placed.push({ left: anchor.x - width / 2, right: anchor.x + width / 2, top: anchor.y - smoothed - height, bottom: anchor.y - smoothed });
        label.style.transform = `translate(-50%, -100%) translate(${anchor.x.toFixed(1)}px, ${anchor.y.toFixed(1)}px)`;
        label.style.opacity = anchor.depth < 1 ? "1" : "0";
        label.style.zIndex = String(Math.round((1 - anchor.depth) * 10000));
        const stem = label.querySelector<HTMLElement>("[data-stem]");
        if (stem) stem.style.height = `${smoothed.toFixed(1)}px`;
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        const materials = Array.isArray(material) ? material : material ? [material] : [];
        for (const m of materials) {
          const map = (m as THREE.MeshStandardMaterial).map;
          if (map) map.dispose();
          m.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
    // The scene is rebuilt only when the seating changes; live data flows through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seatKey]);

  return (
    <div className="relative flex min-h-[560px] flex-1 overflow-hidden rounded-lg border border-border">
      <div ref={mountRef} className="absolute inset-0" />
      <div ref={labelLayerRef} className="pointer-events-none absolute inset-0">
        {cards.map((card) => (
          <div
            key={card.agent.id}
            ref={(node) => {
              if (node) labelRefs.current.set(card.agent.id, node);
              else labelRefs.current.delete(card.agent.id);
            }}
            className="absolute left-0 top-0 flex flex-col items-center"
            style={{ opacity: 0 }}
          >
            <button
              type="button"
              className="pointer-events-auto w-44 cursor-pointer rounded-lg border border-border bg-background/90 px-2 py-1 text-left shadow-sm backdrop-blur hover:bg-background"
              onClick={() => navigate(`/agents/${agentRouteRef(card.agent)}`)}
              title={`${card.agent.name}: ${card.headline}`}
            >
              <span className="flex items-center gap-1.5">
                <span className={`size-2 shrink-0 rounded-full ${TONE_DOT[card.tone]}`} />
                <span className="truncate text-xs font-semibold text-foreground">{card.agent.name}</span>
              </span>
              <span className="block truncate text-[11px] leading-snug text-foreground/90">{card.headline}</span>
              {card.detail ? <span className="block truncate text-[10px] text-muted-foreground">{card.detail}</span> : null}
            </button>
            <span data-stem className="w-px bg-border" style={{ height: 10 }} />
          </div>
        ))}
      </div>
      <div className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-muted-foreground">
        Kéo để xoay · cuộn để phóng to · bấm vào thẻ để mở agent
      </div>
      {error ? (
        <div className="absolute right-3 top-3 rounded-md border border-border bg-background px-2 py-1 text-xs text-destructive">
          Không tải được danh sách việc.
        </div>
      ) : null}
    </div>
  );
}
