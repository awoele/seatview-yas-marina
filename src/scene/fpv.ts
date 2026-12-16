import * as THREE from "three";
import { toThree } from "../data";

export const BASE_FOCAL_MM = 50; // 标准人眼约 50mm 等效焦距作为 1.0× 基准
export const MIN_FOCAL_MM = 20;  // 可缩小至 20mm 超广角看全景（0.4×）
export const MAX_FOCAL_MM = 180; // 可放大至 180mm 长焦看细节（3.6×）
export const DEFAULT_FOV = 26;

/** 由 35mm 全画幅等效焦距（横屏按 24mm 像高不裁顶底，竖屏按 24mm 像宽保持舒适横向视野）换算 vFOV（度）。 */
export function fovForFocalMm(mm: number, aspect: number): number {
  const a = Math.max(0.35, aspect || 1.6);
  const clampedMm = Math.max(MIN_FOCAL_MM, Math.min(MAX_FOCAL_MM, mm));
  const tanHalfV = a >= 1 ? 12.0 / clampedMm : 12.0 / (clampedMm * Math.max(0.45, a));
  return (Math.atan(tanHalfV) * 360) / Math.PI;
}

/** 由当前垂直视场角 vFOV 与画幅宽高比反算 35mm 等效焦距（mm）。 */
export function focalMmFromFov(fovDeg: number, aspect: number): number {
  const a = Math.max(0.35, aspect || 1.6);
  const tanHalfV = Math.tan((fovDeg * Math.PI) / 360);
  return a >= 1 ? 12.0 / Math.max(1e-4, tanHalfV) : 12.0 / Math.max(1e-4, tanHalfV * Math.max(0.45, a));
}

/** 第一人称：拖动转头，双指 / 滚轮改视场角（模拟手机变焦）。 */
export class FirstPersonLook {
  enabled = false;
  az = 0; // ENU 方位角（弧度，北为 0，顺时针）
  pitch = 0;
  fov = DEFAULT_FOV;
  eye: [number, number, number] = [0, 0, 0];
  onChange: (() => void) | null = null;
  onZoom: ((focalMm: number) => void) | null = null;
  lastManualDragMs = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch0 = 0;
  private fov0 = DEFAULT_FOV;

  constructor(private camera: THREE.PerspectiveCamera, private el: HTMLElement) {
    el.addEventListener("pointerdown", this.down);
    el.addEventListener("pointermove", this.move);
    el.addEventListener("pointerup", this.up);
    el.addEventListener("pointercancel", this.up);
    el.addEventListener("wheel", this.wheel, { passive: false });
  }

  defaultFov(): number {
    return fovForFocalMm(BASE_FOCAL_MM, this.camera.aspect || 1.6);
  }

  focalMm(): number {
    return focalMmFromFov(this.fov, this.camera.aspect || 1.6);
  }

  setFov(f: number): void {
    const aspect = this.camera.aspect || 1.6;
    const minFov = fovForFocalMm(MAX_FOCAL_MM, aspect);
    const maxFov = fovForFocalMm(MIN_FOCAL_MM, aspect);
    const prev = this.fov;
    this.fov = Math.min(maxFov, Math.max(minFov, f));
    this.apply();
    if (Math.abs(this.fov - prev) > 0.04) this.onZoom?.(this.focalMm());
  }

  /** 以 50mm 标准人眼视角为 1.0× 的等效变焦倍数。 */
  zoomFactor(): number {
    return this.focalMm() / BASE_FOCAL_MM;
  }

  direction(az = this.az, pitch = this.pitch): THREE.Vector3 {
    return toThree(Math.sin(az) * Math.cos(pitch), Math.cos(az) * Math.cos(pitch), Math.sin(pitch));
  }

  quaternionFor(eye: THREE.Vector3, az: number, pitch: number): THREE.Quaternion {
    const m = new THREE.Matrix4().lookAt(eye, eye.clone().add(this.direction(az, pitch)), new THREE.Vector3(0, 1, 0));
    return new THREE.Quaternion().setFromRotationMatrix(m);
  }

  apply(): void {
    if (!this.enabled) return;
    const e = toThree(this.eye[0], this.eye[1], this.eye[2]);
    this.camera.position.copy(e);
    this.camera.quaternion.copy(this.quaternionFor(e, this.az, this.pitch));
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
    this.onChange?.();
  }

  private down = (ev: PointerEvent) => {
    if (!this.enabled) return;
    this.el.setPointerCapture(ev.pointerId);
    this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch0 = Math.hypot(a.x - b.x, a.y - b.y);
      this.fov0 = this.fov;
    }
  };

  private move = (ev: PointerEvent) => {
    if (!this.enabled || !this.pointers.has(ev.pointerId)) return;
    const prev = this.pointers.get(ev.pointerId)!;
    const cur = { x: ev.clientX, y: ev.clientY };
    this.pointers.set(ev.pointerId, cur);
    if (this.pointers.size === 1) {
      this.lastManualDragMs = performance.now();
      const k = ((this.fov * Math.PI) / 180) / this.el.clientHeight;
      this.az -= (cur.x - prev.x) * k;
      this.pitch = Math.min(1.4, Math.max(-1.4, this.pitch + (cur.y - prev.y) * k));
      this.apply();
    } else if (this.pointers.size === 2 && this.pinch0 > 0) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      this.setFov(this.fov0 / (d / this.pinch0));
    }
  };

  private up = (ev: PointerEvent) => {
    this.pointers.delete(ev.pointerId);
    if (this.pointers.size < 2) this.pinch0 = 0;
  };

  private wheel = (ev: WheelEvent) => {
    if (!this.enabled) return;
    ev.preventDefault();
    this.setFov(this.fov * Math.exp(ev.deltaY * 0.0012));
  };
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export interface Flight {
  from: { pos: THREE.Vector3; quat: THREE.Quaternion; fov: number };
  to: { pos: THREE.Vector3; quat: THREE.Quaternion; fov: number };
  arc: number;
  t0: number;
  dur: number;
  done: () => void;
}

export function stepFlight(f: Flight, cam: THREE.PerspectiveCamera, now: number): boolean {
  const t = Math.min(1, (now - f.t0) / f.dur);
  const e = easeInOutCubic(t);
  cam.position.lerpVectors(f.from.pos, f.to.pos, e);
  cam.position.y += Math.sin(Math.PI * e) * f.arc;
  const qTo = f.from.quat.dot(f.to.quat) < 0
    ? new THREE.Quaternion(-f.to.quat.x, -f.to.quat.y, -f.to.quat.z, -f.to.quat.w)
    : f.to.quat;
  cam.quaternion.slerpQuaternions(f.from.quat, qTo, e);
  cam.fov = f.from.fov + (f.to.fov - f.from.fov) * e;
  cam.updateProjectionMatrix();
  if (t >= 1) { f.done(); return false; }
  return true;
}
