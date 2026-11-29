import * as THREE from 'three';
import type { ImpactSurfaceType } from '../audio/PhysicsAudioEngine.ts';

/**
 * Minimal structural TypeScript definitions for dynamically imported `cannon-es`
 * (loaded at runtime from https://esm.sh/cannon-es).
 */
interface CannonVec3 {
  x: number;
  y: number;
  z: number;
  set(x: number, y: number, z: number): CannonVec3;
  copy(v: { x: number; y: number; z: number }): CannonVec3;
}

interface CannonQuaternion {
  x: number;
  y: number;
  z: number;
  w: number;
  set(x: number, y: number, z: number, w: number): CannonQuaternion;
  copy(q: { x: number; y: number; z: number; w: number }): CannonQuaternion;
}

interface CannonContactEquation {
  getImpactVelocityAlongNormal(): number;
}

interface CannonCollideEvent {
  body: CannonBody;
  contact?: CannonContactEquation;
}

interface CannonBody {
  id: number;
  type: number;
  mass: number;
  position: CannonVec3;
  quaternion: CannonQuaternion;
  velocity: CannonVec3;
  angularVelocity: CannonVec3;
  linearDamping: number;
  angularDamping: number;
  collisionResponse: boolean;
  allowSleep: boolean;
  sleepSpeedLimit: number;
  sleepTimeLimit: number;
  addShape(shape: unknown, offset?: CannonVec3, orientation?: CannonQuaternion): CannonBody;
  updateMassProperties(): void;
  wakeUp(): void;
  sleep(): void;
  addEventListener(type: 'collide', listener: (e: CannonCollideEvent) => void): void;
  removeEventListener(type: 'collide', listener: (e: CannonCollideEvent) => void): void;
}

interface CannonWorld {
  gravity: CannonVec3;
  broadphase: unknown;
  allowSleep: boolean;
  defaultContactMaterial: {
    friction: number;
    restitution: number;
  };
  addBody(body: CannonBody): void;
  removeBody(body: CannonBody): void;
  addContactMaterial(cm: unknown): void;
  step(fixedTimeStep: number, deltaTime?: number, maxSubSteps?: number): void;
}

interface CannonModule {
  World: new (opts?: { gravity?: CannonVec3 }) => CannonWorld;
  Body: {
    new (opts?: {
      mass?: number;
      type?: number;
      material?: unknown;
      shape?: unknown;
      position?: CannonVec3;
      linearDamping?: number;
      angularDamping?: number;
      allowSleep?: boolean;
      sleepSpeedLimit?: number;
      sleepTimeLimit?: number;
    }): CannonBody;
    DYNAMIC: number;
    STATIC: number;
    KINEMATIC: number;
  };
  Box: new (halfExtents: CannonVec3) => unknown;
  Vec3: new (x?: number, y?: number, z?: number) => CannonVec3;
  Quaternion: new (x?: number, y?: number, z?: number, w?: number) => CannonQuaternion;
  Material: new (name?: string) => unknown;
  ContactMaterial: new (
    m1: unknown,
    m2: unknown,
    opts?: { friction?: number; restitution?: number },
  ) => unknown;
  SAPBroadphase: new (world: CannonWorld) => unknown;
}

export interface LocalBoxColliderSpec {
  offset: THREE.Vector3;
  halfExtents: THREE.Vector3;
}

export interface PhysicsImpactEvent {
  surface: ImpactSurfaceType;
  speed: number;
  angularSpeed: number;
  worldPosition: THREE.Vector3;
}

export interface CartridgePhysicsBodyHandle {
  readonly id: string;
  setKinematic(
    worldPos: THREE.Vector3,
    worldQuat: THREE.Quaternion,
    collideable?: boolean,
  ): void;
  launchDynamic(
    worldPos: THREE.Vector3,
    worldQuat: THREE.Quaternion,
    linearVelocity: THREE.Vector3,
    angularVelocity: THREE.Vector3,
  ): void;
  readWorldTransform(posOut: THREE.Vector3, quatOut: THREE.Quaternion): boolean;
  isDynamic(): boolean;
  dispose(): void;
}

interface ManagedCartridgeBody {
  id: string;
  halfExtents: THREE.Vector3;
  onImpact: (event: PhysicsImpactEvent) => void;
  dynamic: boolean;
  collideable: boolean;
  lastImpactMs: number;
  cannonBody: CannonBody | null;
  collideListener: ((e: CannonCollideEvent) => void) | null;
  // Fallback Newtonian state used seamlessly until cannon-es resolves (or if offline)
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  linVel: THREE.Vector3;
  angVel: THREE.Vector3;
  sleeping: boolean;
}

interface ManagedStaticBox {
  spec: LocalBoxColliderSpec;
  surface: ImpactSurfaceType;
  cannonBody: CannonBody | null;
  worldCenter: THREE.Vector3;
  worldQuat: THREE.Quaternion;
  halfExtents: THREE.Vector3;
}

interface ManagedPlaneCollider {
  key: object;
  cannonBody: CannonBody | null;
  halfW: number;
  halfD: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

const FIXED_TIME_STEP = 1 / 90;
const MAX_SUB_STEPS = 3;
const CARTRIDGE_MASS = 0.18;
const MAX_LINEAR_SPEED = 11.5;
const MAX_ANGULAR_SPEED = 18.0;
const IMPACT_COOLDOWN_MS = 40;
const MIN_IMPACT_SPEED = 0.18;

const _matWorld = new THREE.Matrix4();
const _worldPos = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _worldScale = new THREE.Vector3();
const _offsetWorld = new THREE.Vector3();
const _spinAxis = new THREE.Vector3();
const _spinQuat = new THREE.Quaternion();
const _localPt = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();
const _planeSize = new THREE.Vector3();
const _planeCenter = new THREE.Vector3();
const _bbox = new THREE.Box3();
const _impactWorldPos = new THREE.Vector3();

/**
 * Lightweight 90Hz rigid-body physics world powered by dynamically imported
 * `cannon-es` (`https://esm.sh/cannon-es`), with static/kinematic colliders for:
 *  - Room Floor (y = 0)
 *  - Main Console Desk + Console Deck housing (synced as the desk moves)
 *  - Standalone Cartridge Bookshelf shelves & frame (synced as the shelf moves)
 *  - Detected WebXR Room Planes (`XRPlane` meshes in Passthrough / Simulator)
 *
 * Includes a seamless zero-dependency fallback integrator while the CDN module
 * loads (or when completely offline) and upgrades all active bodies in place
 * the moment `cannon-es` initializes.
 */
export class CartridgePhysicsWorld {
  private cannon: CannonModule | null = null;
  private world: CannonWorld | null = null;
  private plasticMat: unknown = null;
  private surfaceMat: unknown = null;
  private floorBody: CannonBody | null = null;

  private readonly dynamicBodies = new Map<string, ManagedCartridgeBody>();
  private readonly bodyIdToSurface = new Map<number, ImpactSurfaceType>();
  private readonly deskBoxes: ManagedStaticBox[] = [];
  private readonly bookshelfBoxes: ManagedStaticBox[] = [];
  private readonly avTowerBoxes: ManagedStaticBox[] = [];
  private readonly xrPlaneColliders = new Map<object, ManagedPlaneCollider>();

  private planeSyncAccum = 0;
  private disposed = false;

  async init(): Promise<void> {
    if (this.cannon || this.disposed) return;

    try {
      const esmUrl = 'https://esm.sh/cannon-es';
      const mod = (await import(/* @vite-ignore */ esmUrl)) as unknown as CannonModule;
      if (this.disposed) return;
      this.setupCannonWorld(mod);
    } catch (error) {
      console.warn(
        '[RetroDock] cannon-es CDN unavailable; using built-in rigid-body fallback:',
        error,
      );
    }
  }

  private setupCannonWorld(CANNON: CannonModule): void {
    this.cannon = CANNON;
    const world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.81, 0),
    });
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.allowSleep = true;
    world.defaultContactMaterial.friction = 0.42;
    world.defaultContactMaterial.restitution = 0.34;

    this.plasticMat = new CANNON.Material('cartridgePlastic');
    this.surfaceMat = new CANNON.Material('roomSurface');

    world.addContactMaterial(
      new CANNON.ContactMaterial(this.plasticMat, this.surfaceMat, {
        friction: 0.44,
        restitution: 0.36,
      }),
    );
    world.addContactMaterial(
      new CANNON.ContactMaterial(this.plasticMat, this.plasticMat, {
        friction: 0.38,
        restitution: 0.32,
      }),
    );

    // Room floor slab (top surface strictly at y = 0, thick enough to prevent tunneling)
    const floorBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.surfaceMat,
      shape: new CANNON.Box(new CANNON.Vec3(18, 0.12, 18)),
      position: new CANNON.Vec3(0, -0.12, 0),
    });
    world.addBody(floorBody);
    this.floorBody = floorBody;
    this.bodyIdToSurface.set(floorBody.id, 'floor');
    this.world = world;

    // Upgrade any static boxes already configured before cannon-es finished loading
    for (const box of this.deskBoxes) {
      this.attachCannonStaticBox(box);
    }
    for (const box of this.bookshelfBoxes) {
      this.attachCannonStaticBox(box);
    }
    for (const box of this.avTowerBoxes) {
      this.attachCannonStaticBox(box);
    }
    for (const plane of this.xrPlaneColliders.values()) {
      this.attachCannonPlaneBox(plane);
    }
    // Upgrade all registered cartridge bodies seamlessly
    for (const managed of this.dynamicBodies.values()) {
      this.attachCannonCartridgeBody(managed);
    }
  }

  private attachCannonStaticBox(box: ManagedStaticBox): void {
    if (!this.cannon || !this.world || box.cannonBody) return;
    const CANNON = this.cannon;
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.surfaceMat,
      shape: new CANNON.Box(
        new CANNON.Vec3(
          box.halfExtents.x,
          box.halfExtents.y,
          box.halfExtents.z,
        ),
      ),
    });
    body.position.set(box.worldCenter.x, box.worldCenter.y, box.worldCenter.z);
    body.quaternion.set(
      box.worldQuat.x,
      box.worldQuat.y,
      box.worldQuat.z,
      box.worldQuat.w,
    );
    this.world.addBody(body);
    this.bodyIdToSurface.set(body.id, box.surface);
    box.cannonBody = body;
  }

  private attachCannonPlaneBox(plane: ManagedPlaneCollider): void {
    if (!this.cannon || !this.world || plane.cannonBody) return;
    const CANNON = this.cannon;
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.surfaceMat,
      shape: new CANNON.Box(
        new CANNON.Vec3(
          Math.max(0.08, plane.halfW),
          0.025,
          Math.max(0.08, plane.halfD),
        ),
      ),
    });
    body.position.set(plane.pos.x, plane.pos.y, plane.pos.z);
    body.quaternion.set(plane.quat.x, plane.quat.y, plane.quat.z, plane.quat.w);
    this.world.addBody(body);
    this.bodyIdToSurface.set(body.id, 'floor');
    plane.cannonBody = body;
  }

  private attachCannonCartridgeBody(managed: ManagedCartridgeBody): void {
    if (!this.cannon || !this.world || managed.cannonBody) return;
    const CANNON = this.cannon;
    const body = new CANNON.Body({
      mass: managed.dynamic ? CARTRIDGE_MASS : 0,
      type: managed.dynamic ? CANNON.Body.DYNAMIC : CANNON.Body.KINEMATIC,
      material: this.plasticMat,
      shape: new CANNON.Box(
        new CANNON.Vec3(
          managed.halfExtents.x,
          managed.halfExtents.y,
          managed.halfExtents.z,
        ),
      ),
      linearDamping: 0.08,
      angularDamping: 0.14,
      allowSleep: true,
      sleepSpeedLimit: 0.07,
      sleepTimeLimit: 0.65,
    });
    body.collisionResponse = managed.dynamic || managed.collideable;
    body.position.set(managed.pos.x, managed.pos.y, managed.pos.z);
    body.quaternion.set(
      managed.quat.x,
      managed.quat.y,
      managed.quat.z,
      managed.quat.w,
    );
    if (managed.dynamic) {
      body.velocity.set(managed.linVel.x, managed.linVel.y, managed.linVel.z);
      body.angularVelocity.set(
        managed.angVel.x,
        managed.angVel.y,
        managed.angVel.z,
      );
      body.wakeUp();
    } else {
      body.sleep();
    }

    const listener = (event: CannonCollideEvent) => {
      if (!managed.dynamic) return;
      const now = performance.now();
      if (now - managed.lastImpactMs < IMPACT_COOLDOWN_MS) return;

      const impactSpeed = event.contact
        ? Math.abs(event.contact.getImpactVelocityAlongNormal())
        : Math.hypot(body.velocity.x, body.velocity.y, body.velocity.z);
      if (impactSpeed < MIN_IMPACT_SPEED) return;

      const otherBodyId = event.body?.id;
      const surface: ImpactSurfaceType =
        otherBodyId !== undefined
          ? (this.bodyIdToSurface.get(otherBodyId) ?? 'floor')
          : 'floor';

      const angularSpeed = Math.hypot(
        body.angularVelocity.x,
        body.angularVelocity.y,
        body.angularVelocity.z,
      );
      _impactWorldPos.set(body.position.x, body.position.y, body.position.z);

      managed.lastImpactMs = now;
      managed.onImpact({
        surface,
        speed: impactSpeed,
        angularSpeed,
        worldPosition: _impactWorldPos,
      });
    };
    body.addEventListener('collide', listener);
    this.world.addBody(body);
    this.bodyIdToSurface.set(body.id, 'cartridge');
    managed.cannonBody = body;
    managed.collideListener = listener;
  }

  /** Defines local-space static collider boxes attached to the Main Console Desk. */
  setDeskColliderSpecs(specs: LocalBoxColliderSpec[]): void {
    this.clearStaticBoxList(this.deskBoxes);
    for (const spec of specs) {
      const box: ManagedStaticBox = {
        spec: {
          offset: spec.offset.clone(),
          halfExtents: spec.halfExtents.clone(),
        },
        surface: 'desk',
        cannonBody: null,
        worldCenter: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        halfExtents: spec.halfExtents.clone(),
      };
      this.deskBoxes.push(box);
      this.attachCannonStaticBox(box);
    }
  }

  /** Defines local-space static collider boxes attached to the Standalone Bookshelf. */
  setBookshelfColliderSpecs(specs: LocalBoxColliderSpec[]): void {
    this.clearStaticBoxList(this.bookshelfBoxes);
    for (const spec of specs) {
      const box: ManagedStaticBox = {
        spec: {
          offset: spec.offset.clone(),
          halfExtents: spec.halfExtents.clone(),
        },
        surface: 'shelf',
        cannonBody: null,
        worldCenter: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        halfExtents: spec.halfExtents.clone(),
      };
      this.bookshelfBoxes.push(box);
      this.attachCannonStaticBox(box);
    }
  }

  /** Defines local-space static collider boxes attached to the left-side A/V Control Tower. */
  setAvTowerColliderSpecs(specs: LocalBoxColliderSpec[]): void {
    this.clearStaticBoxList(this.avTowerBoxes);
    for (const spec of specs) {
      const box: ManagedStaticBox = {
        spec: {
          offset: spec.offset.clone(),
          halfExtents: spec.halfExtents.clone(),
        },
        surface: 'tower',
        cannonBody: null,
        worldCenter: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        halfExtents: spec.halfExtents.clone(),
      };
      this.avTowerBoxes.push(box);
      this.attachCannonStaticBox(box);
    }
  }

  private clearStaticBoxList(list: ManagedStaticBox[]): void {
    for (const box of list) {
      if (box.cannonBody && this.world) {
        this.bodyIdToSurface.delete(box.cannonBody.id);
        this.world.removeBody(box.cannonBody);
      }
    }
    list.length = 0;
  }

  /** Syncs Main Desk + Console Housing colliders to the desk's current world matrix. */
  syncDeskTransform(deskRoot: THREE.Object3D): void {
    this.syncStaticBoxGroup(deskRoot, this.deskBoxes);
  }

  /** Syncs Bookshelf shelves + frame colliders to the bookshelf's current world matrix. */
  syncBookshelfTransform(bookshelfRoot: THREE.Object3D): void {
    this.syncStaticBoxGroup(bookshelfRoot, this.bookshelfBoxes);
  }

  /** Syncs A/V Control Tower enclosure colliders to the tower's current world matrix. */
  syncAvTowerTransform(avTowerRoot: THREE.Object3D): void {
    this.syncStaticBoxGroup(avTowerRoot, this.avTowerBoxes);
  }

  private syncStaticBoxGroup(
    root: THREE.Object3D,
    boxes: ManagedStaticBox[],
  ): void {
    if (boxes.length === 0) return;
    root.updateMatrixWorld(false);
    _matWorld.copy(root.matrixWorld);
    _matWorld.decompose(_worldPos, _worldQuat, _worldScale);

    for (const box of boxes) {
      _offsetWorld.copy(box.spec.offset).applyQuaternion(_worldQuat).add(_worldPos);
      box.worldCenter.copy(_offsetWorld);
      box.worldQuat.copy(_worldQuat);
      if (box.cannonBody) {
        box.cannonBody.position.set(
          _offsetWorld.x,
          _offsetWorld.y,
          _offsetWorld.z,
        );
        box.cannonBody.quaternion.set(
          _worldQuat.x,
          _worldQuat.y,
          _worldQuat.z,
          _worldQuat.w,
        );
      }
    }
  }

  /**
   * Syncs detected WebXR room planes (`DetectedPlane` meshes from XR Blocks plane
   * detection in Passthrough or Desktop Simulator) into static physics colliders
   * so thrown cartridges bounce off real tables, walls, and floors.
   */
  syncDetectedPlanes(planes: readonly THREE.Object3D[], dt: number): void {
    this.planeSyncAccum += dt;
    if (this.planeSyncAccum < 0.25) return;
    this.planeSyncAccum = 0;

    const seen = new Set<object>();

    for (const planeObj of planes) {
      seen.add(planeObj);
      const mesh = planeObj as THREE.Mesh;
      if (!mesh.geometry) continue;
      if (!mesh.geometry.boundingBox) {
        mesh.geometry.computeBoundingBox();
      }
      if (!mesh.geometry.boundingBox) continue;

      _bbox.copy(mesh.geometry.boundingBox);
      _bbox.getSize(_planeSize);
      _bbox.getCenter(_planeCenter);

      planeObj.updateMatrixWorld(false);
      planeObj.getWorldPosition(_worldPos);
      planeObj.getWorldQuaternion(_worldQuat);
      _offsetWorld.copy(_planeCenter).applyQuaternion(_worldQuat).add(_worldPos);

      const halfW = Math.max(0.1, _planeSize.x * 0.5);
      const halfD = Math.max(0.1, _planeSize.z * 0.5);

      let entry = this.xrPlaneColliders.get(planeObj);
      if (!entry) {
        entry = {
          key: planeObj,
          cannonBody: null,
          halfW,
          halfD,
          pos: _offsetWorld.clone(),
          quat: _worldQuat.clone(),
        };
        this.xrPlaneColliders.set(planeObj, entry);
        this.attachCannonPlaneBox(entry);
      } else {
        entry.pos.copy(_offsetWorld);
        entry.quat.copy(_worldQuat);
        if (entry.cannonBody) {
          entry.cannonBody.position.set(
            _offsetWorld.x,
            _offsetWorld.y,
            _offsetWorld.z,
          );
          entry.cannonBody.quaternion.set(
            _worldQuat.x,
            _worldQuat.y,
            _worldQuat.z,
            _worldQuat.w,
          );
        }
      }
    }

    // Remove colliders for planes that disappeared
    for (const [key, entry] of this.xrPlaneColliders.entries()) {
      if (!seen.has(key)) {
        if (entry.cannonBody && this.world) {
          this.bodyIdToSurface.delete(entry.cannonBody.id);
          this.world.removeBody(entry.cannonBody);
        }
        this.xrPlaneColliders.delete(key);
      }
    }
  }

  registerBody(
    id: string,
    halfExtents: THREE.Vector3,
    onImpact: (event: PhysicsImpactEvent) => void,
  ): CartridgePhysicsBodyHandle {
    const managed: ManagedCartridgeBody = {
      id,
      halfExtents: halfExtents.clone(),
      onImpact,
      dynamic: false,
      collideable: false,
      lastImpactMs: 0,
      cannonBody: null,
      collideListener: null,
      pos: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      linVel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
      sleeping: true,
    };

    this.dynamicBodies.set(id, managed);
    this.attachCannonCartridgeBody(managed);

    return {
      id,
      setKinematic: (worldPos, worldQuat, collideable = false) => {
        managed.dynamic = false;
        managed.collideable = collideable;
        managed.sleeping = true;
        managed.pos.copy(worldPos);
        managed.quat.copy(worldQuat);
        managed.linVel.set(0, 0, 0);
        managed.angVel.set(0, 0, 0);

        if (managed.cannonBody && this.cannon) {
          const b = managed.cannonBody;
          if (b.type !== this.cannon.Body.KINEMATIC) {
            b.type = this.cannon.Body.KINEMATIC;
            b.mass = 0;
            b.updateMassProperties();
          }
          b.collisionResponse = collideable;
          b.velocity.set(0, 0, 0);
          b.angularVelocity.set(0, 0, 0);
          b.position.set(worldPos.x, worldPos.y, worldPos.z);
          b.quaternion.set(worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w);
          b.sleep();
        }
      },
      launchDynamic: (worldPos, worldQuat, linearVelocity, angularVelocity) => {
        managed.dynamic = true;
        managed.collideable = true;
        managed.sleeping = false;
        managed.pos.copy(worldPos);
        managed.quat.copy(worldQuat);
        managed.linVel.copy(linearVelocity);
        if (managed.linVel.length() > MAX_LINEAR_SPEED) {
          managed.linVel.setLength(MAX_LINEAR_SPEED);
        }
        managed.angVel.copy(angularVelocity);
        if (managed.angVel.length() > MAX_ANGULAR_SPEED) {
          managed.angVel.setLength(MAX_ANGULAR_SPEED);
        }

        if (managed.cannonBody && this.cannon) {
          const b = managed.cannonBody;
          if (b.type !== this.cannon.Body.DYNAMIC) {
            b.type = this.cannon.Body.DYNAMIC;
            b.mass = CARTRIDGE_MASS;
            b.updateMassProperties();
          }
          b.collisionResponse = true;
          b.position.set(worldPos.x, worldPos.y, worldPos.z);
          b.quaternion.set(worldQuat.x, worldQuat.y, worldQuat.z, worldQuat.w);
          b.velocity.set(managed.linVel.x, managed.linVel.y, managed.linVel.z);
          b.angularVelocity.set(
            managed.angVel.x,
            managed.angVel.y,
            managed.angVel.z,
          );
          b.wakeUp();
        }
      },
      readWorldTransform: (posOut, quatOut) => {
        if (!managed.dynamic) return false;
        if (managed.cannonBody) {
          const b = managed.cannonBody;
          posOut.set(b.position.x, b.position.y, b.position.z);
          quatOut.set(
            b.quaternion.x,
            b.quaternion.y,
            b.quaternion.z,
            b.quaternion.w,
          );
          managed.pos.copy(posOut);
          managed.quat.copy(quatOut);
          return true;
        }
        posOut.copy(managed.pos);
        quatOut.copy(managed.quat);
        return true;
      },
      isDynamic: () => managed.dynamic,
      dispose: () => {
        if (managed.cannonBody && this.world) {
          if (managed.collideListener) {
            managed.cannonBody.removeEventListener(
              'collide',
              managed.collideListener,
            );
          }
          this.bodyIdToSurface.delete(managed.cannonBody.id);
          this.world.removeBody(managed.cannonBody);
          managed.cannonBody = null;
        }
        this.dynamicBodies.delete(id);
      },
    };
  }

  /**
   * Advances the physics world at a locked 90Hz fixed step (`1 / 90`, up to 3 substeps).
   * Skips work cleanly when zero cartridges are currently in dynamic flight/rest.
   */
  step(deltaTime: number): void {
    const dt = Math.min(Math.max(deltaTime, 0.001), 0.05);

    let hasDynamic = false;
    for (const m of this.dynamicBodies.values()) {
      if (m.dynamic) {
        hasDynamic = true;
        break;
      }
    }
    if (!hasDynamic) return;

    if (this.world) {
      this.world.step(FIXED_TIME_STEP, dt, MAX_SUB_STEPS);
      return;
    }

    // Seamless fallback rigid-body integrator before cannon-es loads / if offline
    this.stepFallback(dt);
  }

  private stepFallback(dt: number): void {
    const now = performance.now();

    for (const m of this.dynamicBodies.values()) {
      if (!m.dynamic || m.sleeping) continue;

      // Gravity + mild air drag
      m.linVel.y -= 9.81 * dt;
      m.linVel.multiplyScalar(1 - 0.06 * dt);
      m.angVel.multiplyScalar(1 - 0.14 * dt);

      m.pos.addScaledVector(m.linVel, dt);

      const angSpeed = m.angVel.length();
      if (angSpeed > 0.001) {
        _spinAxis.copy(m.angVel).divideScalar(angSpeed);
        _spinQuat.setFromAxisAngle(_spinAxis, angSpeed * dt);
        m.quat.premultiply(_spinQuat).normalize();
      }

      const radius = Math.min(m.halfExtents.x, m.halfExtents.y, m.halfExtents.z) * 1.1;

      // Floor collision (y = 0)
      if (m.pos.y - radius < 0) {
        const impact = Math.abs(m.linVel.y);
        m.pos.y = radius;
        if (m.linVel.y < 0) {
          m.linVel.y = -m.linVel.y * 0.34;
          m.linVel.x *= 0.72;
          m.linVel.z *= 0.72;
          m.angVel.multiplyScalar(0.65);
          if (impact >= MIN_IMPACT_SPEED && now - m.lastImpactMs >= IMPACT_COOLDOWN_MS) {
            m.lastImpactMs = now;
            m.onImpact({
              surface: 'floor',
              speed: impact,
              angularSpeed: m.angVel.length(),
              worldPosition: m.pos,
            });
          }
        }
      }

      // Oriented box collision against Main Desk, Bookshelf, & A/V Tower surfaces
      this.resolveFallbackStaticBoxes(m, this.deskBoxes, radius, now);
      this.resolveFallbackStaticBoxes(m, this.bookshelfBoxes, radius, now);
      this.resolveFallbackStaticBoxes(m, this.avTowerBoxes, radius, now);

      if (m.linVel.lengthSq() < 0.003 && m.angVel.lengthSq() < 0.01 && m.pos.y <= radius + 0.02) {
        m.sleeping = true;
      }
    }
  }

  private resolveFallbackStaticBoxes(
    m: ManagedCartridgeBody,
    boxes: ManagedStaticBox[],
    radius: number,
    now: number,
  ): void {
    for (const box of boxes) {
      _invQuat.copy(box.worldQuat).invert();
      _localPt.copy(m.pos).sub(box.worldCenter).applyQuaternion(_invQuat);

      const hx = box.halfExtents.x + radius;
      const hy = box.halfExtents.y + radius;
      const hz = box.halfExtents.z + radius;

      if (
        Math.abs(_localPt.x) < hx &&
        Math.abs(_localPt.y) < hy &&
        Math.abs(_localPt.z) < hz
      ) {
        const dx = hx - Math.abs(_localPt.x);
        const dy = hy - Math.abs(_localPt.y);
        const dz = hz - Math.abs(_localPt.z);

        const impact = m.linVel.length();
        if (dy <= dx && dy <= dz) {
          _localPt.y = _localPt.y >= 0 ? hy : -hy;
          m.linVel.y = -m.linVel.y * 0.34;
          m.linVel.x *= 0.75;
          m.linVel.z *= 0.75;
        } else if (dx <= dz) {
          _localPt.x = _localPt.x >= 0 ? hx : -hx;
          m.linVel.x = -m.linVel.x * 0.34;
        } else {
          _localPt.z = _localPt.z >= 0 ? hz : -hz;
          m.linVel.z = -m.linVel.z * 0.34;
        }

        _localPt.applyQuaternion(box.worldQuat).add(box.worldCenter);
        m.pos.copy(_localPt);
        m.angVel.multiplyScalar(0.68);
        if (impact >= MIN_IMPACT_SPEED && now - m.lastImpactMs >= IMPACT_COOLDOWN_MS) {
          m.lastImpactMs = now;
          m.onImpact({
            surface: box.surface,
            speed: impact,
            angularSpeed: m.angVel.length(),
            worldPosition: m.pos,
          });
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const managed of this.dynamicBodies.values()) {
      if (managed.cannonBody && this.world) {
        if (managed.collideListener) {
          managed.cannonBody.removeEventListener(
            'collide',
            managed.collideListener,
          );
        }
        this.world.removeBody(managed.cannonBody);
      }
    }
    this.dynamicBodies.clear();
    this.bodyIdToSurface.clear();
    this.clearStaticBoxList(this.deskBoxes);
    this.clearStaticBoxList(this.bookshelfBoxes);
    this.clearStaticBoxList(this.avTowerBoxes);
    for (const plane of this.xrPlaneColliders.values()) {
      if (plane.cannonBody && this.world) {
        this.world.removeBody(plane.cannonBody);
      }
    }
    this.xrPlaneColliders.clear();
    if (this.floorBody && this.world) {
      this.world.removeBody(this.floorBody);
      this.floorBody = null;
    }
    this.world = null;
    this.cannon = null;
  }
}
